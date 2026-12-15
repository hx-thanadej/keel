package rightsize_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/rightsize"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

// day is n days into the month the savings tests run in, on the far-off
// service clock, so an applied_at written from the database's now() falls
// outside every savings window.
func day(n int) time.Time { return storetest.Epoch.AddDate(0, 0, n) }

func at(t time.Time) func() time.Time { return func() time.Time { return t } }

// A VM costing 4 USD/day until it is resized on day 14, then 1 USD/day.
func savingsWorld(t *testing.T) (world, string) {
	w := k8sWorld(t)
	ctx := context.Background()
	var lines []cost.Line
	for d := day(0); d.Before(day(28)); d = d.AddDate(0, 0, 1) {
		amt := "4.00"
		if !d.Before(day(14)) {
			amt = "1.00"
		}
		lines = append(lines, cost.Line{SubAccountID: "prod-uin", BillingPeriodStart: day(0), ChargePeriodStart: d, ChargePeriodEnd: d.AddDate(0, 0, 1),
			ChargeCategory: "Usage", BilledCost: amt, BillingCurrency: "USD", ServiceName: "Cloud Virtual Machine", ResourceID: "ins-big", Tags: map[string]string{}, Vendor: map[string]string{}})
	}
	_, err := (&cost.Ingester{Store: w.s}).Load(ctx, cost.Load{Provider: "tencent", BillingAccountID: "payer-sav", BillingPeriod: day(0), Lines: lines})
	must(t, err)
	svc := rightsize.Service{Store: w.s, Now: at(day(0))}
	vm, _, err := svc.Upsert(ctx, w.tat, rightsize.Recommendation{Source: "engine:vm", Provider: "tencent", ResourceID: "ins-big", ResourceType: "vm", ProjectID: &w.project, EnvironmentID: &w.prod,
		Action: "resize", Recommended: map[string]any{"instance_type": "S5.MEDIUM4"}, MonthlySavings: "3150.00", Currency: "THB", Confidence: 0.9})
	must(t, err)
	svc.Now = at(day(14))
	must(t, svc.MarkApplied(ctx, w.tat, vm.ID, "resized", "", by))
	storetest.ClockedFindings(t, w.s, "rightsizing")
	return w, vm.ID
}

func TestSavingsMeasuredForResourcesWithTheirOwnCost(t *testing.T) {
	w, id := savingsWorld(t)
	ctx := context.Background()
	tr := rightsize.Tracker{Service: rightsize.Service{Store: w.s}, Now: at(day(28))}
	res, err := tr.Run(ctx)
	must(t, err)
	if res.Updated != 1 {
		t.Fatalf("result %+v", res)
	}
	r, err := tr.Service.Get(ctx, w.tat, id)
	must(t, err)
	// (4 − 1) USD/day × 30 × 35 THB/USD = 3150.00 measured.
	var realised, method string
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT realised_savings::text, realised_method FROM recommendations WHERE id = $1`, r.ID).Scan(&realised, &method)
	}))
	if realised != "3150.00" || method != "measured" {
		t.Fatalf("realised %s %s", realised, method)
	}
	sum, err := tr.Summary(ctx, w.tat, "")
	must(t, err)
	if sum.Applied != "3150.00" || sum.Realised != "3150.00" || sum.Currency != "THB" || len(sum.Items) != 1 {
		t.Fatalf("summary %+v", sum)
	}
}

func TestSavingsWaitForAWeekOfData(t *testing.T) {
	w, _ := savingsWorld(t)
	tr := rightsize.Tracker{Service: rightsize.Service{Store: w.s}, Now: at(day(18))}
	res, err := tr.Run(context.Background())
	must(t, err)
	if res.Updated != 0 || res.Waiting != 1 {
		t.Fatalf("4 days after apply: %+v", res)
	}
}

func TestEstimatedForKubernetesAndRegressionFlagged(t *testing.T) {
	w := k8sWorld(t)
	ctx := context.Background()
	svc := rightsize.Service{Store: w.s, Now: at(day(9))}
	k, _, err := svc.Upsert(ctx, w.tat, rightsize.Recommendation{Source: "engine:k8s", Provider: "k8s", ResourceID: "tke/ns/api/app", ResourceType: "k8s_workload", ProjectID: &w.project, EnvironmentID: &w.prod,
		Action: "resize_requests", Recommended: map[string]any{"cpu": "410m"}, MonthlySavings: "21516.00", Currency: "THB", Confidence: 0.9})
	must(t, err)
	must(t, svc.MarkApplied(ctx, w.tat, k.ID, "merged", "https://github.com/hx/x/pull/1", by))
	// A week later the engine says the workload is now under-provisioned.
	_, _, err = svc.Upsert(ctx, w.tat, rightsize.Recommendation{Source: "engine:k8s", Provider: "k8s", ResourceID: "tke/ns/api/app", ResourceType: "k8s_workload", ProjectID: &w.project, EnvironmentID: &w.prod,
		Action: "resize_requests", Recommended: map[string]any{"cpu": "600m"}, MonthlySavings: "-3000.00", Currency: "THB", Confidence: 0.9,
		Risk: map[string]any{"under_provisioned": true}, ObservedAt: day(16)})
	must(t, err)
	tr := rightsize.Tracker{Service: svc, Now: at(day(23))}
	_, err = tr.Run(ctx)
	must(t, err)
	var realised, method, regression string
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT realised_savings::text, realised_method, coalesce(regression, '') FROM recommendations WHERE id = $1`, k.ID).Scan(&realised, &method, &regression)
	}))
	if realised != "21516.00" || method != "estimated" || regression == "" {
		t.Fatalf("realised %s %s regression %q", realised, method, regression)
	}
}

// currencyWorld: TAT reports in cur; the ECB rates make 1 USD = 35 THB.
// There is no CNY rate, so a CNY recommendation cannot be converted.
func currencyWorld(t *testing.T, cur string) world {
	t.Helper()
	w := setup(t)
	ctx := context.Background()
	must(t, w.s.InTenant(ctx, w.home, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO fx_rates (tenant_id, day, currency, per_eur) VALUES ($1, '2026-01-01', 'USD', 1.10), ($1, '2026-01-01', 'THB', 38.50)`, w.home)
		return err
	}))
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE tenants SET currency = $2 WHERE id = $1`, w.tat, cur)
		return err
	}))
	return w
}

// recommend files advice for resource in currency and takes it to state
// (open, accepted or applied). Applied advice has its realised figure
// settled by the tracker, which keeps the recommended figure for a workload
// with no cost line of its own.
func recommend(t *testing.T, w world, resource, currency, savings, state string) string {
	t.Helper()
	ctx := context.Background()
	svc := rightsize.Service{Store: w.s, Now: at(day(9))}
	r, _, err := svc.Upsert(ctx, w.tat, rightsize.Recommendation{Source: "engine:k8s", Provider: "k8s", ResourceID: resource, ResourceType: "k8s_workload", ProjectID: &w.project, EnvironmentID: &w.prod,
		Action: "resize_requests", Recommended: map[string]any{"cpu": "410m"}, MonthlySavings: savings, Currency: currency, Confidence: 0.9})
	must(t, err)
	switch state {
	case "accepted":
		_, err = svc.Accept(ctx, w.tat, r.ID, by)
	case "applied":
		err = svc.MarkApplied(ctx, w.tat, r.ID, "merged", "https://github.com/hx/x/pull/1", by)
	}
	must(t, err)
	return r.ID
}

func summary(t *testing.T, w world) rightsize.Summary {
	t.Helper()
	ctx := context.Background()
	tr := rightsize.Tracker{Service: rightsize.Service{Store: w.s, Now: at(day(9))}, Now: at(day(23))}
	_, err := tr.Run(ctx)
	must(t, err)
	sum, err := tr.Summary(ctx, w.tat, "")
	must(t, err)
	return sum
}

func item(t *testing.T, sum rightsize.Summary, id string) rightsize.SavingsItem {
	t.Helper()
	for _, i := range sum.Items {
		if i.ID == id {
			return i
		}
	}
	t.Fatalf("no item %s in %+v", id, sum.Items)
	return rightsize.SavingsItem{}
}

func TestSavingsInATenantCurrencyConvertsAThaiBahtRecommendation(t *testing.T) {
	w := currencyWorld(t, "USD")
	recommend(t, w, "tke/ns/a/app", "THB", "3850.00", "open")
	recommend(t, w, "tke/ns/b/app", "USD", "100.00", "open")
	recommend(t, w, "tke/ns/c/app", "THB", "385.00", "accepted")
	baht := recommend(t, w, "tke/ns/d/app", "THB", "9850.00", "applied")
	dollars := recommend(t, w, "tke/ns/e/app", "USD", "40.00", "applied")
	sum := summary(t, w)
	// 9,850 THB at 35 THB per USD is 281.43 USD; it is never reported as 9,850 USD.
	if sum.Currency != "USD" || sum.Open != "210.00" || sum.Accepted != "11.00" || sum.Applied != "321.43" || sum.Realised != "321.43" || len(sum.Unconverted) != 0 {
		t.Fatalf("totals %+v", sum)
	}
	i := item(t, sum, baht)
	if i.Currency != "USD" || i.Recommended != "281.43" || i.Realised == nil || *i.Realised != "281.43" || i.ConvertedFrom == nil || *i.ConvertedFrom != "THB" {
		t.Fatalf("baht item %+v", i)
	}
	i = item(t, sum, dollars)
	if i.Currency != "USD" || i.Recommended != "40.00" || i.ConvertedFrom != nil {
		t.Fatalf("dollar item %+v", i)
	}
}

func TestSavingsInABahtTenantConvertsADollarRecommendation(t *testing.T) {
	w := currencyWorld(t, "THB")
	dollars := recommend(t, w, "tke/ns/a/app", "USD", "100.00", "applied")
	baht := recommend(t, w, "tke/ns/b/app", "THB", "3150.00", "applied")
	sum := summary(t, w)
	if sum.Currency != "THB" || sum.Applied != "6650.00" || sum.Realised != "6650.00" {
		t.Fatalf("totals %+v", sum)
	}
	i := item(t, sum, dollars)
	if i.Currency != "THB" || i.Recommended != "3500.00" || i.Realised == nil || *i.Realised != "3500.00" || i.ConvertedFrom == nil || *i.ConvertedFrom != "USD" {
		t.Fatalf("dollar item %+v", i)
	}
	i = item(t, sum, baht)
	if i.Currency != "THB" || i.Recommended != "3150.00" || i.ConvertedFrom != nil {
		t.Fatalf("baht item %+v", i)
	}
}

func TestSavingsWithoutARateStayInTheirOwnCurrencyAndLeaveTheTotals(t *testing.T) {
	w := currencyWorld(t, "USD")
	recommend(t, w, "tke/ns/a/app", "CNY", "700.00", "open")
	yuan := recommend(t, w, "tke/ns/b/app", "CNY", "500.00", "applied")
	baht := recommend(t, w, "tke/ns/c/app", "THB", "3500.00", "applied")
	sum := summary(t, w)
	// Only the convertible advice is totalled; the CNY advice is named, not guessed at.
	if sum.Currency != "USD" || sum.Open != "0.00" || sum.Applied != "100.00" || sum.Realised != "100.00" || len(sum.Unconverted) != 1 || sum.Unconverted[0] != "CNY" {
		t.Fatalf("totals %+v", sum)
	}
	i := item(t, sum, yuan)
	if i.Currency != "CNY" || i.Recommended != "500.00" || i.Realised == nil || *i.Realised != "500.00" || i.ConvertedFrom != nil {
		t.Fatalf("yuan item %+v", i)
	}
	if i := item(t, sum, baht); i.Currency != "USD" || i.Recommended != "100.00" {
		t.Fatalf("baht item %+v", i)
	}
}
