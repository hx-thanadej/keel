package rightsize_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/rightsize"
	"github.com/hx-thanadej/keel/internal/utilisation"
)

type fakeWaste struct {
	items    []rightsize.WasteItem
	deleted  []string
	onDelete func()
}

func (f *fakeWaste) Scan(context.Context) ([]rightsize.WasteItem, error) { return f.items, nil }
func (f *fakeWaste) Delete(_ context.Context, it rightsize.WasteItem) (string, error) {
	f.deleted = append(f.deleted, it.ResourceID)
	if f.onDelete != nil {
		f.onDelete()
	}
	if it.ResourceType == "disk" {
		return "snap-" + it.ResourceID, nil
	}
	return "", nil
}

// wasteWorld: TAT with a dev env (account dev-uin) and prod env (prod-uin);
// each orphan costs 1 USD/day.
func wasteWorld(t *testing.T) (world, string) {
	w := k8sWorld(t)
	ctx := context.Background()
	var dev string
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO environments (tenant_id, project_id, name) VALUES ($1, $2, 'dev') RETURNING id`, w.tat, w.project).Scan(&dev); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO cloud_accounts (tenant_id, environment_id, provider, external_id, name) VALUES ($1, $2, 'tencent', 'dev-uin', 'dev')`, w.tat, dev)
		return err
	}))
	var lines []cost.Line
	for d := asOf.AddDate(0, 0, -30); d.Before(asOf); d = d.AddDate(0, 0, 1) {
		for _, x := range [][2]string{{"dev-uin", "disk-dev"}, {"dev-uin", "eip-dev"}, {"prod-uin", "disk-prod"}, {"dev-uin", "ins-idle"}} {
			lines = append(lines, cost.Line{SubAccountID: x[0], BillingPeriodStart: time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, time.UTC), ChargePeriodStart: d, ChargePeriodEnd: d.AddDate(0, 0, 1),
				ChargeCategory: "Usage", BilledCost: "1.00", BillingCurrency: "USD", ServiceName: "Cloud Block Storage", ResourceID: x[1], Tags: map[string]string{}, Vendor: map[string]string{}})
		}
	}
	byPeriod := map[time.Time][]cost.Line{}
	for _, l := range lines {
		byPeriod[l.BillingPeriodStart] = append(byPeriod[l.BillingPeriodStart], l)
	}
	for p, ls := range byPeriod {
		_, err := (&cost.Ingester{Store: w.s}).Load(ctx, cost.Load{Provider: "tencent", BillingAccountID: "payer-waste", BillingPeriod: p, Lines: ls})
		must(t, err)
	}
	return w, dev
}

func wasteEngine(w world, scanners map[string]*fakeWaste, now time.Time, cleanup bool) rightsize.WasteEngine {
	return rightsize.WasteEngine{Service: rightsize.Service{Store: w.s},
		Scanner: func(account string) (rightsize.WasteScanner, rightsize.Cleaner, error) {
			f := scanners[account]
			if f == nil {
				f = &fakeWaste{}
			}
			return f, f, nil
		},
		Now: func() time.Time { return now }, GraceDays: 7, CleanupEnabled: cleanup}
}

func TestWasteDetectionPricesAtActualCost(t *testing.T) {
	w, _ := wasteWorld(t)
	dev := &fakeWaste{items: []rightsize.WasteItem{{ResourceID: "disk-dev", ResourceType: "disk", Kind: "unattached_disk"}, {ResourceID: "eip-dev", ResourceType: "eip", Kind: "unbound_eip"}}}
	e := wasteEngine(w, map[string]*fakeWaste{"dev-uin": dev}, asOf, false)
	res, err := e.Run(context.Background())
	must(t, err)
	if res.Raised != 2 {
		t.Fatalf("result %+v", res)
	}
	recs, _ := e.Service.List(context.Background(), w.tat, rightsize.Filter{State: "open"})
	for _, r := range recs {
		if r.Action != "delete" || r.MonthlySavings != "1050.00" || r.Source != "engine:waste" { // 30 USD/month × 35
			t.Fatalf("rec %+v", r)
		}
	}
}

func TestIdleVMFromUtilisation(t *testing.T) {
	w, devEnv := wasteWorld(t)
	var sums []utilisation.Summary
	for i := 1; i <= 15; i++ {
		sums = append(sums, idleDay("ins-idle", "", asOf.AddDate(0, 0, -i), 0.02)...)
	}
	must(t, (utilisation.Store{Store: w.s}).Save(context.Background(), w.tat, &w.project, &devEnv, sums))
	e := wasteEngine(w, nil, asOf, false)
	_, err := e.Run(context.Background())
	must(t, err)
	recs, _ := e.Service.List(context.Background(), w.tat, rightsize.Filter{State: "open"})
	if len(recs) != 1 || recs[0].ResourceID != "ins-idle" || recs[0].Action != "stop" {
		t.Fatalf("idle vm recs %+v", recs)
	}
}

func TestCleanupIsGated(t *testing.T) {
	w, devEnv := wasteWorld(t)
	ctx := context.Background()
	dev := &fakeWaste{items: []rightsize.WasteItem{{ResourceID: "disk-dev", ResourceType: "disk", Kind: "unattached_disk"}, {ResourceID: "eip-dev", ResourceType: "eip", Kind: "unbound_eip"}}}
	prod := &fakeWaste{items: []rightsize.WasteItem{{ResourceID: "disk-prod", ResourceType: "disk", Kind: "unattached_disk"}}}
	scanners := map[string]*fakeWaste{"dev-uin": dev, "prod-uin": prod}
	// Day 0: raised.
	_, err := wasteEngine(w, scanners, asOf, true).Run(ctx)
	must(t, err)

	later := asOf.AddDate(0, 0, 8)
	// Grace passed but the Environment hasn't opted in: nothing deleted.
	_, err = wasteEngine(w, scanners, later, true).Run(ctx)
	must(t, err)
	if len(dev.deleted)+len(prod.deleted) != 0 {
		t.Fatal("deleted without environment opt-in")
	}
	// Opt in dev and prod; global switch off: nothing deleted.
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE environments SET waste_cleanup = true`)
		return err
	}))
	_, err = wasteEngine(w, scanners, later, false).Run(ctx)
	must(t, err)
	if len(dev.deleted)+len(prod.deleted) != 0 {
		t.Fatal("deleted with the global switch off")
	}
	// Dismiss the EIP: it must survive.
	recs, _ := (rightsize.Service{Store: w.s}).List(ctx, w.tat, rightsize.Filter{State: "open"})
	for _, r := range recs {
		if r.ResourceID == "eip-dev" {
			_, err := (rightsize.Service{Store: w.s}).Dismiss(ctx, w.tat, r.ID, "reserved for the launch", by)
			must(t, err)
		}
	}
	// Before grace: nothing.
	_, err = wasteEngine(w, scanners, asOf.AddDate(0, 0, 3), true).Run(ctx)
	must(t, err)
	if len(dev.deleted) != 0 {
		t.Fatal("deleted before the grace period")
	}
	// Everything satisfied: only the dev disk goes; prod never; dismissed EIP stays.
	res, err := wasteEngine(w, scanners, later, true).Run(ctx)
	must(t, err)
	if len(dev.deleted) != 1 || dev.deleted[0] != "disk-dev" || len(prod.deleted) != 0 || res.Deleted != 1 {
		t.Fatalf("deleted dev %v prod %v res %+v", dev.deleted, prod.deleted, res)
	}
	var state, reason string
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT state, coalesce(decision_reason, '') FROM recommendations WHERE resource_id = 'disk-dev' AND state = 'applied'`).Scan(&state, &reason)
	}))
	if state != "applied" || reason != "deleted by Keel after 7 days; snapshot snap-disk-dev" {
		t.Fatalf("state %s reason %q", state, reason)
	}
	_ = devEnv
}

func TestCleanupStopsWhenAccountTurnsClientOwnedMidLoop(t *testing.T) {
	w, _ := wasteWorld(t)
	ctx := context.Background()
	dev := &fakeWaste{items: []rightsize.WasteItem{{ResourceID: "disk-dev", ResourceType: "disk", Kind: "unattached_disk"}, {ResourceID: "eip-dev", ResourceType: "eip", Kind: "unbound_eip"}}}
	scanners := map[string]*fakeWaste{"dev-uin": dev}
	_, err := wasteEngine(w, scanners, asOf, true).Run(ctx)
	must(t, err)
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE environments SET waste_cleanup = true`)
		return err
	}))
	dev.onDelete = func() {
		must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE cloud_accounts SET ownership = 'client', read_only_role = '{"role_arn": "qcs::cam::uin/100001:roleName/keel-readonly"}' WHERE external_id = 'dev-uin'`)
			return err
		}))
	}
	res, err := wasteEngine(w, scanners, asOf.AddDate(0, 0, 8), true).Run(ctx)
	must(t, err)
	if len(dev.deleted) != 1 || res.Deleted != 1 {
		t.Fatalf("deleted %v res %+v, want exactly one delete before the refusal", dev.deleted, res)
	}
	var refusals int
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM activities WHERE type = 'keel.cloud_account.change_refused'`).Scan(&refusals)
	}))
	if refusals != 1 {
		t.Fatalf("refusals %d, want 1", refusals)
	}
}

// An idle server the bill does not name is still worth something: its list price, from the account it was measured in.
func TestIdleVMTheBillDoesNotNameIsPricedAtListPrice(t *testing.T) {
	w, devEnv := wasteWorld(t)
	var sums []utilisation.Summary
	for i := 1; i <= 15; i++ {
		sums = append(sums, idleDay("ins-unbilled", "other-uin", asOf.AddDate(0, 0, -i), 0.02)...)
	}
	must(t, (utilisation.Store{Store: w.s}).Save(context.Background(), w.tat, &w.project, &devEnv, sums))
	e := wasteEngine(w, nil, asOf, false)
	e.ListPrice = func(_ context.Context, account, instance string) (float64, error) {
		if account != "other-uin" || instance != "ins-unbilled" {
			t.Errorf("priced %s in %s", instance, account)
		}
		return 36.5, nil
	}
	_, err := e.Run(context.Background())
	must(t, err)
	recs, err := e.Service.List(context.Background(), w.tat, rightsize.Filter{State: "open"})
	must(t, err)
	if len(recs) != 1 || recs[0].MonthlySavings != "36.50" || recs[0].Currency != "USD" || recs[0].SavingsBasis != "list" || recs[0].AccountID != "other-uin" {
		t.Fatalf("recs %+v", recs)
	}
}

// idleDay is one day of a server with no CPU load, whose traffic never passed peakMbps.
func idleDay(id, account string, day time.Time, peakMbps float64) []utilisation.Summary {
	base := utilisation.Summary{Provider: "tencent", ResourceID: id, ResourceType: "vm", Day: day, Samples: 1440, Account: account}
	cpu, in, out := base, base, base
	cpu.Metric, cpu.P95, cpu.Max = "cpu_pct", 0.8, 1.5
	in.Metric, in.Max = "lan_in_mbps", peakMbps
	out.Metric, out.Max = "lan_out_mbps", peakMbps
	return []utilisation.Summary{cpu, in, out}
}

// A quiet server that moves data is in use: it is not told to stop, and advice already given is taken back.
func TestServerWithTrafficIsNotIdle(t *testing.T) {
	w, devEnv := wasteWorld(t)
	ctx := context.Background()
	save := func(peak float64) {
		var sums []utilisation.Summary
		for i := 1; i <= 15; i++ {
			sums = append(sums, idleDay("ins-idle", "", asOf.AddDate(0, 0, -i), peak)...)
		}
		must(t, (utilisation.Store{Store: w.s}).Save(ctx, w.tat, &w.project, &devEnv, sums))
	}
	e := wasteEngine(w, nil, asOf, false)
	open := func() []rightsize.Recommendation {
		_, err := e.Run(ctx)
		must(t, err)
		recs, err := e.Service.List(ctx, w.tat, rightsize.Filter{State: "open"})
		must(t, err)
		return recs
	}
	save(0.02)
	if recs := open(); len(recs) != 1 {
		t.Fatalf("silent server: %+v", recs)
	}
	save(1.2) // one burst of real data
	if recs := open(); len(recs) != 0 {
		t.Fatalf("server with traffic still advised to stop: %+v", recs)
	}
}

// Without traffic figures Keel cannot know a server is unused, so it does not say so.
func TestNoTrafficFiguresMeansNoIdleAdvice(t *testing.T) {
	w, devEnv := wasteWorld(t)
	var sums []utilisation.Summary
	for i := 1; i <= 15; i++ {
		sums = append(sums, idleDay("ins-idle", "", asOf.AddDate(0, 0, -i), 0)[0])
	}
	must(t, (utilisation.Store{Store: w.s}).Save(context.Background(), w.tat, &w.project, &devEnv, sums))
	e := wasteEngine(w, nil, asOf, false)
	res, err := e.Run(context.Background())
	must(t, err)
	if res.Raised != 0 {
		t.Fatalf("raised %+v", res)
	}
}
