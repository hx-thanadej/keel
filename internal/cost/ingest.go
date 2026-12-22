package cost

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/activity"
	"github.com/hx-thanadej/keel/internal/store"
)

// ErrPeriodFinal means the billing period already has a final load.
var ErrPeriodFinal = errors.New("billing period is final; no further loads accepted")

// Load is one ingest of a provider billing account's period.
type Load struct {
	Provider         string
	BillingAccountID string
	BillingPeriod    time.Time // first day of the month, UTC
	Source           string
	Final            bool
	Lines            []Line
	// Tenant is set for a client payer (ADR-0018): only lines of that
	// Tenant's client-owned Cloud Accounts are kept, and every fact lands in
	// that Tenant. Empty for Keel's own payers, whose lines never attribute
	// to a client-owned account.
	Tenant string
	// Assumptions the source's mapping made, recorded on the load's Activity.
	Assumptions []string
}

// LoadResult summarises a load.
type LoadResult struct {
	LoadID      string
	Lines       int
	Allocated   int
	Unallocated int
	Dropped     int // lines of accounts outside the client payer's Tenant
}

// Ingester writes loads. It runs as Keel itself, not as a user.
type Ingester struct {
	Store *store.Store
}

type owner struct {
	tenant, account, env, project *string
	client, proven                bool
}

var actor = activity.Actor{Type: activity.ActorKeel, UID: "keel:cost-ingest"}

// Load attributes lines to Tenants by Cloud Account and makes them current,
// superseding earlier loads of the same period.
func (in *Ingester) Load(ctx context.Context, l Load) (LoadResult, error) {
	period := time.Date(l.BillingPeriod.Year(), l.BillingPeriod.Month(), 1, 0, 0, 0, 0, time.UTC)
	l.Lines = Normalize(l.Provider, l.Lines)
	pool := in.Store.AppPool()
	var home *string
	if err := pool.QueryRow(ctx, `SELECT home_tenant_id()::text`).Scan(&home); err != nil || home == nil {
		return LoadResult{}, errors.New("cost ingest needs a home tenant")
	}
	// One load of a month at a time, across replicas and uploads: its steps are separate transactions.
	release, err := in.Store.Lock(ctx, "keel.cost."+l.Provider+"."+l.BillingAccountID+"."+period.Format("2006-01"))
	if err != nil {
		return LoadResult{}, err
	}
	defer release()

	// Who owns each sub account?
	subs := map[string]bool{}
	for _, ln := range l.Lines {
		subs[ln.SubAccountID] = true
	}
	ids := make([]string, 0, len(subs))
	for s := range subs {
		ids = append(ids, s)
	}
	owners := map[string]owner{}
	clientOnOurs := map[string]bool{}
	rows, err := pool.Query(ctx, `SELECT external_id, tenant_id::text, cloud_account_id::text, environment_id::text, project_id::text, ownership = 'client', proven FROM account_owners($1, $2)`, l.Provider, ids)
	if err != nil {
		return LoadResult{}, err
	}
	for rows.Next() {
		var ext string
		var o owner
		if err := rows.Scan(&ext, &o.tenant, &o.account, &o.env, &o.project, &o.client, &o.proven); err != nil {
			rows.Close()
			return LoadResult{}, err
		}
		// Keel's payers attribute only platform-owned accounts; a client
		// payer only its own Tenant's client-owned ones, once that Tenant has
		// proved a payer (#261).
		switch {
		case (l.Tenant == "" && !o.client) || (o.client && *o.tenant == l.Tenant && o.proven):
			owners[ext] = o
		case l.Tenant == "":
			clientOnOurs[ext] = true
		}
	}
	rows.Close()

	// Allocate every line (account → keel-scope tag → rule → platform/unallocated).
	al, err := in.allocator(ctx, l.Provider, *home)
	if err != nil {
		return LoadResult{}, err
	}
	var facts []fact
	dropped := new(big.Rat)
	var res LoadResult
	for _, ln := range l.Lines {
		o, known := owners[ln.SubAccountID]
		if clientOnOurs[ln.SubAccountID] {
			// A client-owned account on Keel's payer (ADR-0018 says it should
			// not be there). Keel pays it, so it stays visible as home
			// unallocated; its client-controlled tags and any rule are ignored.
			facts = append(facts, fact{line: ln, tenant: *home, method: "unallocated"})
			continue
		}
		if l.Tenant == "" {
			facts = append(facts, al.allocate(ln, owners)...)
			continue
		}
		if !known {
			amt, _ := new(big.Rat).SetString(ln.BilledCost)
			dropped.Add(dropped, amt)
			res.Dropped++
			continue
		}
		// Tags and rules may split a line only within the payer's Tenant.
		for _, f := range al.allocate(ln, owners) {
			if f.tenant != l.Tenant {
				f.tenant, f.owner, f.method = l.Tenant, o, "account"
			}
			facts = append(facts, f)
		}
	}
	byTenant := map[string][]int{}
	total, unalloc := new(big.Rat), new(big.Rat)
	res.Lines = len(facts) // includes derived amortization rows and split shares
	currency := ""
	for i, f := range facts {
		amt, _ := new(big.Rat).SetString(f.line.BilledCost)
		total.Add(total, amt)
		currency = f.line.BillingCurrency
		byTenant[f.tenant] = append(byTenant[f.tenant], i)
		if f.method == "unallocated" {
			unalloc.Add(unalloc, amt)
			res.Unallocated++
		} else {
			res.Allocated++
		}
	}
	touched := make([]string, 0, len(byTenant))
	for t := range byTenant {
		touched = append(touched, t)
	}
	slices.Sort(touched)

	// 1. Register the load (home Tenant), refusing if the period is final. It is registered as superseded and not
	// final, and becomes the live load only in step 4: one that stops half way counts in no total and blocks no retry.
	var previous []string
	err = in.Store.InTenant(ctx, *home, func(tx pgx.Tx) error {
		var final bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM cost_loads WHERE provider = $1 AND billing_account_id = $2 AND billing_period = $3 AND is_final)`,
			l.Provider, l.BillingAccountID, period).Scan(&final); err != nil {
			return err
		}
		if final {
			return ErrPeriodFinal
		}
		prevRows, err := tx.Query(ctx, `SELECT DISTINCT unnest(touched_tenants)::text FROM cost_loads WHERE provider = $1 AND billing_account_id = $2 AND billing_period = $3`,
			l.Provider, l.BillingAccountID, period) // every load, so a half-written one's rows are switched off too
		if err != nil {
			return err
		}
		previous, err = pgx.CollectRows(prevRows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `INSERT INTO cost_loads (tenant_id, provider, billing_account_id, billing_period, source, superseded_at, line_count, total_billed, unallocated_billed, currency, touched_tenants, dropped_lines, dropped_billed)
			VALUES ($1, $2, $3, $4, $5, now(), $6, $7::numeric, $8::numeric, $9, $10::uuid[], $11, $12::numeric) RETURNING id::text`,
			*home, l.Provider, l.BillingAccountID, period, l.Source, len(l.Lines), total.FloatString(6), unalloc.FloatString(6), currency, touched,
			res.Dropped, dropped.FloatString(6)).Scan(&res.LoadID)
	})
	if err != nil {
		return LoadResult{}, err
	}

	// 2. Write facts per Tenant, not yet current.
	for tenant, idx := range byTenant {
		err := in.Store.InTenant(ctx, tenant, func(tx pgx.Tx) error {
			b := &pgx.Batch{}
			for _, i := range idx {
				f := facts[i]
				ln, method, o := f.line, f.method, f.owner
				tags, _ := json.Marshal(ln.Tags)
				vendor, _ := json.Marshal(ln.Vendor)
				b.Queue(`INSERT INTO cost_facts (load_id, tenant_id, provider, billing_account_id, sub_account_id, cloud_account_id, project_id, environment_id,
					allocation_method, billing_period, charge_period_start, charge_period_end, charge_category, charge_class, charge_frequency,
					service_category, service_name, service_subcategory, sku_id, region_id, availability_zone, resource_id, resource_name, resource_type,
					pricing_quantity, pricing_unit, consumed_quantity, consumed_unit, list_cost, billed_cost, effective_cost, contracted_cost, billing_currency,
					commitment_discount_id, commitment_discount_type, commitment_discount_status, tags, vendor, effective_cost_method)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,
					        nullif($25,'')::numeric,$26,nullif($27,'')::numeric,$28,nullif($29,'')::numeric,$30::numeric,nullif($31,'')::numeric,nullif($32,'')::numeric,$33,
					        $34,$35,$36,$37,$38,coalesce(nullif($39,''),'source'))`,
					res.LoadID, tenant, l.Provider, l.BillingAccountID, ln.SubAccountID, o.account, o.project, o.env,
					method, period, ln.ChargePeriodStart, ln.ChargePeriodEnd, ln.ChargeCategory, ln.ChargeClass, ln.ChargeFrequency,
					ln.ServiceCategory, ln.ServiceName, ln.ServiceSubcat, ln.SkuID, ln.RegionID, ln.AvailabilityZone, ln.ResourceID, ln.ResourceName, ln.ResourceType,
					ln.PricingQuantity, ln.PricingUnit, ln.ConsumedQuantity, ln.ConsumedUnit, ln.ListCost, ln.BilledCost, ln.EffectiveCost, ln.ContractedCost, ln.BillingCurrency,
					ln.CommitmentDiscountID, ln.CommitmentDiscountType, ln.CommitmentDiscountStatus, tags, vendor, ln.EffectiveCostMethod)
			}
			return tx.SendBatch(ctx, b).Close()
		})
		if err != nil {
			return LoadResult{}, fmt.Errorf("write facts for tenant %s: %w", tenant, err)
		}
	}

	// 3. Flip: this load current, earlier ones not, Tenant by Tenant.
	for _, tenant := range union(previous, touched) {
		err := in.Store.InTenant(ctx, tenant, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE cost_facts SET current = (load_id = $4)
				WHERE provider = $1 AND billing_account_id = $2 AND billing_period = $3 AND (current OR load_id = $4)`,
				l.Provider, l.BillingAccountID, period, res.LoadID)
			if err != nil {
				return err
			}
			_, err = activity.Record(ctx, tx, activity.Activity{
				TenantID: tenant, Source: "keel/cost", Type: activity.CostLoaded, Subject: "cost_load/" + res.LoadID,
				Operation: "LoadCosts", Kind: activity.Create, Actor: actor, Outcome: activity.Success,
				StatusDetail: loadDetail(l, period),
			})
			return err
		})
		if err != nil {
			return LoadResult{}, fmt.Errorf("activate load for tenant %s: %w", tenant, err)
		}
	}
	// 4. Make it the live load, in one step with retiring the others.
	err = in.Store.InTenant(ctx, *home, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE cost_loads SET superseded_at = now()
			WHERE provider = $1 AND billing_account_id = $2 AND billing_period = $3 AND superseded_at IS NULL AND id <> $4`,
			l.Provider, l.BillingAccountID, period, res.LoadID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE cost_loads SET superseded_at = NULL, is_final = $2 WHERE id = $1`, res.LoadID, l.Final)
		return err
	})
	return res, err
}

func union(a, b []string) []string {
	out := slices.Clone(a)
	for _, x := range b {
		if !slices.Contains(out, x) {
			out = append(out, x)
		}
	}
	return out
}

func loadDetail(l Load, period time.Time) string {
	d := fmt.Sprintf("%s %s %s final=%v", l.Provider, l.BillingAccountID, period.Format("2006-01"), l.Final)
	if len(l.Assumptions) > 0 {
		d += "; assumptions: " + strings.Join(l.Assumptions, "; ")
	}
	return d
}
