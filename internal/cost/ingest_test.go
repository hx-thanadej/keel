package cost_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

type world struct {
	s                       *store.Store
	home, tat               string
	project, devEnv, prdEnv string
}

func setup(t *testing.T) world {
	t.Helper()
	ctx := context.Background()
	s := storetest.New(t)
	w := world{s: s}
	w.home, _ = s.CreateTenant(ctx, "harmonyx", "HarmonyX", true)
	w.tat, _ = s.CreateTenant(ctx, "tat", "TAT", false)
	var team string
	must(t, s.InTenant(ctx, w.home, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO teams (tenant_id, slug, name) VALUES ($1, 'crm', 'CRM') RETURNING id`, w.home).Scan(&team)
	}))
	must(t, s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO projects (tenant_id, team_id, slug, name) VALUES ($1, $2, 'tat-crm', 'TAT CRM') RETURNING id`, w.tat, team).Scan(&w.project); err != nil {
			return err
		}
		for env, dst := range map[string]*string{"dev": &w.devEnv, "prod": &w.prdEnv} {
			if err := tx.QueryRow(ctx, `INSERT INTO environments (tenant_id, project_id, name) VALUES ($1, $2, $3) RETURNING id`, w.tat, w.project, env).Scan(dst); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO cloud_accounts (tenant_id, environment_id, provider, external_id, name) VALUES ($1, $2, 'tencent', '200046202634', 'tat-crm-dev')`, w.tat, w.devEnv); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO cloud_accounts (tenant_id, environment_id, provider, external_id, name) VALUES ($1, $2, 'tencent', '200048351622', 'tat-crm-prod')`, w.tat, w.prdEnv)
		return err
	}))
	return w
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func fixture(t *testing.T) []byte {
	raw, err := os.ReadFile("testdata/tencent-focus-2026-09.csv")
	must(t, err)
	return raw
}

func ingest(t *testing.T, w world, final bool) cost.LoadResult {
	t.Helper()
	lines, err := cost.ParseFOCUS(fixture(t))
	must(t, err)
	res, err := (&cost.Ingester{Store: w.s}).Load(context.Background(), cost.Load{
		Provider: "tencent", BillingAccountID: "200045645249", BillingPeriod: time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC),
		Source: "cos://bills/tencent-focus-2026-09.csv", Final: final, Lines: lines,
	})
	must(t, err)
	return res
}

func sum(t *testing.T, w world, tenant, where string, args ...any) string {
	t.Helper()
	var v string
	must(t, w.s.InTenant(context.Background(), tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT coalesce(sum(billed_cost), 0)::text FROM cost_facts WHERE current AND `+where, args...).Scan(&v)
	}))
	return v
}

func TestLoadAllocatesByCloudAccount(t *testing.T) {
	w := setup(t)
	res := ingest(t, w, false)
	// 9 source lines + 30 daily amortization rows for the prepaid MySQL purchase.
	if res.Lines != 39 || res.Allocated != 37 || res.Unallocated != 2 {
		t.Fatalf("result %+v", res)
	}
	if got := sum(t, w, w.tat, "environment_id = $1", w.devEnv); got != "2.40" {
		t.Errorf("dev billed = %s, want 2.40", got)
	}
	if got := sum(t, w, w.tat, "environment_id = $1", w.prdEnv); got != "40.40" {
		t.Errorf("prod billed = %s, want 40.40", got)
	}
	if got := sum(t, w, w.tat, "project_id = $1", w.project); got != "42.80" {
		t.Errorf("project billed = %s, want 42.80", got)
	}
	// Effective cost spreads the prepaid purchase across September but the month totals agree.
	var effective, day1 string
	must(t, w.s.InTenant(context.Background(), w.tat, func(tx pgx.Tx) error {
		if err := tx.QueryRow(context.Background(), `SELECT sum(effective_cost)::text FROM cost_facts WHERE current`).Scan(&effective); err != nil {
			return err
		}
		return tx.QueryRow(context.Background(), `SELECT sum(effective_cost)::text FROM cost_facts WHERE current AND environment_id = $1 AND charge_period_start = '2026-09-01T00:00:00Z'`, w.prdEnv).Scan(&day1)
	}))
	if effective != "42.800000" {
		t.Errorf("effective month total = %s, want 42.80", effective)
	}
	if day1 != "6.200000" { // 4.80 + 0.40 + 30/30
		t.Errorf("prod day-1 effective = %s, want 6.20", day1)
	}
	// Unknown member account lands in the home Tenant, unallocated.
	if got := sum(t, w, w.home, "allocation_method = 'unallocated'"); got != "4.00" {
		t.Errorf("unallocated = %s, want 4.00", got)
	}
	// Tenants see only their own facts.
	if got := sum(t, w, w.tat, "sub_account_id = '200099999999'"); got != "0" {
		t.Errorf("TAT sees unallocated home rows: %s", got)
	}
}

func TestReloadSupersedesAndFinalFreezes(t *testing.T) {
	w := setup(t)
	ingest(t, w, false)
	ingest(t, w, false)
	if got := sum(t, w, w.tat, "true"); got != "42.80" {
		t.Fatalf("after reload billed = %s, want 42.80 (not doubled)", got)
	}
	var history int
	must(t, w.s.InTenant(context.Background(), w.tat, func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT count(*) FROM cost_facts WHERE NOT current`).Scan(&history)
	}))
	if history != 37 {
		t.Errorf("superseded rows kept = %d, want 37 (history is retained)", history)
	}
	ingest(t, w, true)
	lines, _ := cost.ParseFOCUS(fixture(t))
	_, err := (&cost.Ingester{Store: w.s}).Load(context.Background(), cost.Load{
		Provider: "tencent", BillingAccountID: "200045645249", BillingPeriod: time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC), Lines: lines,
	})
	if !errors.Is(err, cost.ErrPeriodFinal) {
		t.Fatalf("load after final: err = %v, want ErrPeriodFinal", err)
	}
}

func TestDailyCostAndUnallocatedKPI(t *testing.T) {
	w := setup(t)
	ingest(t, w, false)
	q := cost.Queries{Store: w.s}
	from, to := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)
	rows, err := q.Daily(context.Background(), w.tat, cost.DailyFilter{From: from, To: to})
	must(t, err)
	// day 1: dev 1.20, prod 4.80+0.40+30.00 ; day 2: dev 1.20, prod 5.20
	got := map[string]string{}
	for _, r := range rows {
		got[r.Day.Format("02")+"/"+r.EnvironmentName] = r.Billed
	}
	want := map[string]string{"01/dev": "1.20", "01/prod": "35.20", "02/dev": "1.20", "02/prod": "5.20"}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %q, want %q (all %v)", k, got[k], v, got)
		}
	}
	kpi, err := q.Unallocated(context.Background(), w.home, from, to)
	must(t, err)
	if kpi.Unallocated != "4.00" || kpi.Total != "46.80" || kpi.Percent < 8.5 || kpi.Percent > 8.6 {
		t.Errorf("kpi %+v", kpi)
	}
}

// A load that stops half way (here: a row the database refuses) must leave the month as it was and open to a retry,
// even when it was to be the final one.
func TestFailedLoadLeavesNoTraceInTotalsAndCanBeRetried(t *testing.T) {
	w := setup(t)
	ctx := context.Background()
	in := &cost.Ingester{Store: w.s}
	line := cost.Line{BillingAccountID: "payer", SubAccountID: "200046202634", ServiceName: "CVM", ChargeCategory: "Usage", BilledCost: "10", BillingCurrency: "USD",
		ChargePeriodStart: time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC), ChargePeriodEnd: time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC)}
	bad := line
	bad.ListCost = "not a number"
	load := cost.Load{Provider: "tencent", BillingAccountID: "payer", BillingPeriod: line.ChargePeriodStart, Source: "test", Final: true, Lines: []cost.Line{bad}}
	if _, err := in.Load(ctx, load); err == nil {
		t.Fatal("the bad load succeeded")
	}
	load.Lines = []cost.Line{line}
	if _, err := in.Load(ctx, load); err != nil {
		t.Fatalf("retry after a failed load: %v", err)
	}
	k, err := cost.Queries{Store: w.s}.Unallocated(ctx, w.home, line.ChargePeriodStart, line.ChargePeriodEnd)
	must(t, err)
	if k.Total != "10.00" {
		t.Fatalf("total = %s, want 10.00 (the failed load must not count)", k.Total)
	}
}

// Two server copies, or an upload during the hourly pull, load the same month at once. The second must wait for the
// first to finish: interleaved, each could retire the other or leave the month half one and half the other.
func TestSecondLoadOfAMonthWaitsForTheFirst(t *testing.T) {
	w := setup(t)
	ctx := context.Background()
	in := &cost.Ingester{Store: w.s}
	start := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	line := cost.Line{BillingAccountID: "payer", SubAccountID: "200046202634", ServiceName: "CVM", ChargeCategory: "Usage", BilledCost: "10", BillingCurrency: "USD",
		ChargePeriodStart: start, ChargePeriodEnd: start.AddDate(0, 0, 1)}

	// Freeze the cost rows, so the first load stops half way.
	freeze := storetest.Superuser(t, w.s)
	tx, err := freeze.Begin(ctx)
	must(t, err)
	_, err = tx.Exec(ctx, `LOCK TABLE cost_facts IN EXCLUSIVE MODE`)
	must(t, err)
	errs := make(chan error, 2)
	for range cap(errs) {
		go func() {
			_, err := in.Load(ctx, cost.Load{Provider: "tencent", BillingAccountID: "payer", BillingPeriod: start, Source: "test", Lines: []cost.Line{line}})
			errs <- err
		}()
	}
	time.Sleep(time.Second)
	var started int
	must(t, storetest.Superuser(t, w.s).QueryRow(ctx, `SELECT count(*) FROM cost_loads`).Scan(&started))
	must(t, tx.Rollback(ctx))
	for range cap(errs) {
		must(t, <-errs)
	}
	if started != 1 {
		t.Fatalf("%d loads of the month were under way at once, want 1", started)
	}
	k, err := cost.Queries{Store: w.s}.Unallocated(ctx, w.home, start, start.AddDate(0, 1, 0))
	must(t, err)
	if k.Total != "10.00" {
		t.Fatalf("total %s, want 10.00 from one live load", k.Total)
	}
}
