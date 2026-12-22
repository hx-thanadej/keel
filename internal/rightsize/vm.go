package rightsize

import (
	"context"
	"fmt"
	"math"
	"math/big"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/catalog"
)

// InstanceType is one size in a provider's catalogue.
type InstanceType struct {
	Name        string
	Family      string
	CPU         float64
	MemoryGiB   float64
	HourlyPrice float64 // list price; used only as a ratio between sizes
}

// Catalog lists instance types available in a region.
type Catalog interface {
	Types(ctx context.Context, region string) ([]InstanceType, error)
}

// Inventory reports each instance's current type in one account.
type Inventory interface {
	InstanceTypes(ctx context.Context, region string, ids []string) (map[string]string, error)
}

// VMEngine recommends instance sizes for Tencent CVM, which has no native
// size recommender (#70, ADR-0013).
type VMEngine struct {
	// PreferFamily is the instance family general-purpose servers are sized into, e.g. SA9. Empty, or with nothing
	// that fits, a server stays in its own family.
	PreferFamily string
	Service      Service
	Catalog      Catalog
	Inventory    func(account string) Inventory
	Region       string
	Now          func() time.Time
	// Client evaluates only instances in client-owned accounts (ADR-0018),
	// read through the client's role. Otherwise those are skipped: Keel's
	// own roles do not reach a client's organisation.
	Client bool
}

const (
	hoursPerMonth    = 730
	listCurrency     = "USD" // what Tencent's international site quotes
	vmLookback       = 35
	vmProdHistory    = 32
	vmMemHeadroom    = 1.5 // a VM's peak memory fills at most two thirds of the size offered
	vmTargetCPU      = 0.7 // size so that p95 CPU lands at ≤70%
	vmMinPriceSaving = 0.2 // recommend only if the new type costs ≤80%
)

// VMResult counts what a run did.
type VMResult struct {
	Raised  int            `json:"raised"`
	Kept    int            `json:"kept"`
	Skipped map[string]int `json:"skipped"`
}

type vmUse struct {
	trafficKnown     bool
	id, account      string
	project, env     *string
	days             map[time.Time]bool
	cpuP95, memMax   float64
	memMeasured      bool
	monthlyEffective float64 // Tenant currency
}

// Run evaluates every Tenant.
func (e VMEngine) Run(ctx context.Context) (VMResult, error) {
	res := VMResult{Skipped: map[string]int{}}
	types, err := e.Catalog.Types(ctx, e.Region)
	if err != nil {
		return res, fmt.Errorf("instance catalogue: %w", err)
	}
	err = e.Service.Store.EachTenant(ctx, func(t string) error {
		recs, err := e.recommend(ctx, t, types, &res)
		if err != nil {
			return err
		}
		for _, r := range recs {
			kept, changed, err := e.Service.Upsert(ctx, t, r)
			if err != nil {
				return err
			}
			if err := e.replaceOlder(ctx, t, kept); err != nil {
				return err
			}
			if changed {
				res.Raised++
			} else {
				res.Kept++
			}
		}
		return nil
	})
	return res, err
}

// Recommend evaluates one Tenant's instances and returns its
// Recommendations without storing them.
func (e VMEngine) Recommend(ctx context.Context, tenant string) ([]Recommendation, error) {
	types, err := e.Catalog.Types(ctx, e.Region)
	if err != nil {
		return nil, fmt.Errorf("instance catalogue: %w", err)
	}
	return e.recommend(ctx, tenant, types, &VMResult{Skipped: map[string]int{}})
}

func (e VMEngine) recommend(ctx context.Context, tenant string, types []InstanceType, res *VMResult) ([]Recommendation, error) {
	now := time.Now
	if e.Now != nil {
		now = e.Now
	}
	n := now().UTC()
	asOf := time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, time.UTC)
	from := asOf.AddDate(0, 0, -vmLookback)
	uses := map[string]*vmUse{}
	var currency string
	prod := map[string]bool{}
	err := e.Service.Store.InTenant(ctx, tenant, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT currency FROM tenants WHERE id = $1`, tenant).Scan(&currency); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id::text FROM environments WHERE name IN ('prod', 'production', 'prd')`)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, id := range ids {
			prod[id] = true
		}
		rows, err = tx.Query(ctx, `SELECT resource_id, metric, day, p95, max, project_id::text, environment_id::text, coalesce(labels->>'account', '') FROM utilisation_daily
			WHERE provider = 'tencent' AND resource_type = 'vm' AND day >= $1 AND day < $2`, from, asOf)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id, metric, ran string
			var day time.Time
			var p95, mx float64
			var project, env *string
			if err := rows.Scan(&id, &metric, &day, &p95, &mx, &project, &env, &ran); err != nil {
				rows.Close()
				return err
			}
			u := uses[id]
			if u == nil {
				u = &vmUse{id: id, days: map[time.Time]bool{}}
				uses[id] = u
			}
			u.project, u.env = project, env
			if ran != "" {
				u.account = ran
			}
			switch metric {
			case "cpu_pct":
				u.days[day] = true
				u.cpuP95 = math.Max(u.cpuP95, p95)
			case "lan_in_mbps", "lan_out_mbps", "wan_in_mbps", "wan_out_mbps":
				u.trafficKnown = true
			case "memory_pct":
				u.memMeasured = true
				u.memMax = math.Max(u.memMax, mx)
			}
		}
		rows.Close()
		// Each instance's effective monthly cost and account, from cost facts.
		for id, u := range uses {
			var daily *float64
			var account *string
			if err := tx.QueryRow(ctx, `SELECT sum(fx_convert(coalesce(effective_cost, billed_cost), billing_currency, $4, (charge_period_start AT TIME ZONE 'UTC')::date))::float8
					/ greatest(1, count(DISTINCT (charge_period_start AT TIME ZONE 'UTC')::date)), max(sub_account_id)
				FROM cost_facts WHERE current AND resource_id = $1 AND charge_period_start >= $2 AND charge_period_start < $3`,
				id, asOf.AddDate(0, 0, -30), asOf, currency).Scan(&daily, &account); err != nil {
				return err
			}
			if daily != nil {
				u.monthlyEffective = *daily * 30
			}
			if account != nil && u.account == "" {
				u.account = *account
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	accounts := []string{}
	for _, u := range uses {
		accounts = append(accounts, u.account)
	}
	clients, err := catalog.ClientOwned(ctx, e.Service.Store, "tencent", accounts)
	if err != nil {
		return nil, err
	}
	for id, u := range uses {
		if clients[u.account] != e.Client {
			res.Skipped["other_ownership"]++
			delete(uses, id)
		}
	}

	byAcct := map[string][]string{}
	for id, u := range uses {
		byAcct[u.account] = append(byAcct[u.account], id)
	}
	current := map[string]string{}
	for acct, ids := range byAcct {
		if acct == "" || e.Inventory == nil {
			continue
		}
		got, err := e.Inventory(acct).InstanceTypes(ctx, e.Region, ids)
		if err != nil {
			return nil, fmt.Errorf("inventory %s: %w", acct, err)
		}
		for k, v := range got {
			current[k] = v
		}
	}
	byName := map[string]InstanceType{}
	for _, t := range types {
		byName[t.Name] = t
	}

	var recs []Recommendation
	for id, u := range uses {
		days := len(u.days)
		cur, ok := byName[current[id]]
		switch {
		case !ok:
			res.Skipped["unknown_type"]++
			continue
		case days < minHistory:
			res.Skipped["insufficient_history"]++
			continue
		// A server doing almost nothing, known to move data, is safe to shrink sooner: it is in use, and far too big.
		case u.env != nil && prod[*u.env] && days < vmProdHistory && !(u.trafficKnown && u.cpuP95 < idleCPUPct):
			res.Skipped["low_confidence_prod"]++
			continue
		}
		needCPU := cur.CPU * u.cpuP95 / 100 / vmTargetCPU
		needMem := cur.MemoryGiB // unmeasured memory: never shrink it
		if u.memMeasured {
			needMem = cur.MemoryGiB * u.memMax / 100 * vmMemHeadroom
		}
		fitting := func(family string) []InstanceType {
			var fits []InstanceType
			for _, t := range types {
				if t.Family == family && t.CPU >= needCPU && t.MemoryGiB >= needMem && t.HourlyPrice > 0 {
					fits = append(fits, t)
				}
			}
			return fits
		}
		// Its own family unless a preferred one is named: another family is other hardware.
		var fits []InstanceType
		if e.PreferFamily != "" && generalPurpose(cur.Family) {
			fits = fitting(e.PreferFamily)
		}
		if len(fits) == 0 {
			fits = fitting(cur.Family)
		}
		sort.Slice(fits, func(i, j int) bool { return fits[i].HourlyPrice < fits[j].HourlyPrice })
		if len(fits) == 0 || fits[0].HourlyPrice > cur.HourlyPrice*(1-vmMinPriceSaving) {
			res.Skipped["no_change"]++
			continue
		}
		best := fits[0]
		action := "resize"
		if best.Family != cur.Family {
			action = "change_family"
		}
		// Priced from what the bill says the server costs; a bill that names no server leaves the list price.
		cost, basis, paidIn := u.monthlyEffective, "effective", currency
		method := "cheapest type of the preferred or current family covering p95 CPU at 70% and max memory × 1.5; savings = effective cost × price ratio"
		if cost <= 0 {
			cost, basis, paidIn = cur.HourlyPrice*hoursPerMonth, "list", listCurrency
			method = "cheapest type of the preferred or current family covering p95 CPU at 70% and max memory × 1.5; savings = pay-as-you-go list price difference, as the bill does not name this server: discounts are not counted"
		}
		saving := cost * (1 - best.HourlyPrice/cur.HourlyPrice)
		span := float64(vmLookback)
		evidence := map[string]any{"lookback_days": days, "cpu_p95_max_pct": u.cpuP95, "needed_vcpu": math.Round(needCPU*100) / 100,
			"needed_memory_gib": math.Round(needMem*100) / 100, "memory_measured": u.memMeasured, "target_cpu_pct": vmTargetCPU * 100,
			"current_monthly_" + basis: fmt.Sprintf("%.2f", cost), "method": method}
		if u.memMeasured {
			evidence["memory_max_pct"] = u.memMax
		}
		r := Recommendation{Source: "engine:vm", Provider: "tencent", AccountID: u.account, Region: e.Region, ResourceID: id, ResourceType: "vm",
			ProjectID: u.project, EnvironmentID: u.env, Action: action,
			Current:     map[string]any{"instance_type": cur.Name, "vcpu": cur.CPU, "memory_gib": cur.MemoryGiB},
			Recommended: map[string]any{"instance_type": best.Name, "vcpu": best.CPU, "memory_gib": best.MemoryGiB},
			Evidence:    evidence, MonthlySavings: new(big.Rat).SetFloat64(saving).FloatString(2), Currency: paidIn, SavingsBasis: basis,
			Confidence: math.Round(math.Min(1, float64(days)/span)*100) / 100,
			Risk:       map[string]any{"performance": "medium", "restart": true, "reversible": true, "migration_effort": map[bool]string{true: "medium", false: "low"}[action == "change_family"]}}
		recs = append(recs, r)
	}
	return recs, nil
}

// replaceOlder withdraws the engine's other open advice for the same server: one piece of advice per server. Another
// action is another fingerprint, so Upsert alone would leave both open.
func (e VMEngine) replaceOlder(ctx context.Context, tenant string, by Recommendation) error {
	if by.State != "open" {
		return nil
	}
	now := time.Now
	if e.Now != nil {
		now = e.Now
	}
	return e.Service.Store.InTenant(ctx, tenant, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE recommendations SET state = 'superseded', updated_at = now()
			WHERE source = 'engine:vm' AND resource_id = $1 AND state = 'open' AND id <> $2 RETURNING coalesce(finding_id::text, '')`, by.ResourceID, by.ID)
		if err != nil {
			return err
		}
		findings, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, id := range findings {
			if err := resolveFinding(ctx, tx, id, "superseded by newer advice", now()); err != nil {
				return err
			}
		}
		return nil
	})
}

// generalPurpose reports whether a family is one whose servers can move to another: standard Intel and AMD ones, and
// the basic BF family. Compute, memory, disk, GPU and ARM (SR) families were chosen for their hardware.
func generalPurpose(family string) bool {
	return strings.HasPrefix(family, "BF") || strings.HasPrefix(family, "S") && !strings.HasPrefix(family, "SR")
}
