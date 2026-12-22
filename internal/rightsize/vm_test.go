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

type fakeCatalog struct{}

func (fakeCatalog) Types(context.Context, string) ([]rightsize.InstanceType, error) {
	return []rightsize.InstanceType{
		{Name: "S5.MEDIUM2", Family: "S5", CPU: 2, MemoryGiB: 2, HourlyPrice: 0.04},
		{Name: "S5.MEDIUM4", Family: "S5", CPU: 2, MemoryGiB: 4, HourlyPrice: 0.05},
		{Name: "S5.LARGE8", Family: "S5", CPU: 4, MemoryGiB: 8, HourlyPrice: 0.10},
		{Name: "S5.2XLARGE16", Family: "S5", CPU: 8, MemoryGiB: 16, HourlyPrice: 0.20},
		{Name: "SA3.MEDIUM4", Family: "SA3", CPU: 2, MemoryGiB: 4, HourlyPrice: 0.045}, // cheaper family
	}, nil
}

type fakeInventory map[string]string

func (f fakeInventory) InstanceTypes(context.Context, string, []string) (map[string]string, error) {
	return f, nil
}

func vmWorld(t *testing.T, days int, envName string, cpuP95, memMax float64, withMem bool) world {
	w := k8sWorld(t)
	ctx := context.Background()
	env := w.prod
	if envName != "prod" {
		must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, `INSERT INTO environments (tenant_id, project_id, name) VALUES ($1, $2, $3) RETURNING id`, w.tat, w.project, envName).Scan(&env)
		}))
		w.prod = env
	}
	// The instance costs 60 USD/month effective (2 USD/day) after discounts.
	var lines []cost.Line
	for d := asOf.AddDate(0, 0, -30); d.Before(asOf); d = d.AddDate(0, 0, 1) {
		lines = append(lines, cost.Line{SubAccountID: "prod-uin", BillingPeriodStart: time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, time.UTC), ChargePeriodStart: d, ChargePeriodEnd: d.AddDate(0, 0, 1),
			ChargeCategory: "Usage", BilledCost: "2.00", BillingCurrency: "USD", ServiceName: "Cloud Virtual Machine", ResourceID: "ins-app1", Tags: map[string]string{}, Vendor: map[string]string{}})
	}
	byPeriod := map[time.Time][]cost.Line{}
	for _, l := range lines {
		byPeriod[l.BillingPeriodStart] = append(byPeriod[l.BillingPeriodStart], l)
	}
	for p, ls := range byPeriod {
		_, err := (&cost.Ingester{Store: w.s}).Load(ctx, cost.Load{Provider: "tencent", BillingAccountID: "payer-vm", BillingPeriod: p, Lines: ls})
		must(t, err)
	}
	var sums []utilisation.Summary
	for i := 1; i <= days; i++ {
		d := asOf.AddDate(0, 0, -i)
		sums = append(sums, utilisation.Summary{Provider: "tencent", ResourceID: "ins-app1", ResourceType: "vm", Metric: "cpu_pct", Day: d, P95: cpuP95, Max: cpuP95 + 5, Samples: 1440})
		if withMem {
			sums = append(sums, utilisation.Summary{Provider: "tencent", ResourceID: "ins-app1", ResourceType: "vm", Metric: "memory_pct", Day: d, P95: memMax - 2, Max: memMax, Samples: 1440})
		}
	}
	must(t, (utilisation.Store{Store: w.s}).Save(ctx, w.tat, &w.project, &env, sums))
	return w
}

func vmEngine(w world) rightsize.VMEngine {
	return rightsize.VMEngine{Service: rightsize.Service{Store: w.s}, Catalog: fakeCatalog{}, Inventory: func(string) rightsize.Inventory { return fakeInventory{"ins-app1": "S5.2XLARGE16"} },
		Region: "ap-bangkok", Now: func() time.Time { return asOf }}
}

func TestVMEngineDownsizes(t *testing.T) {
	// 8 vCPU / 16 GiB at 10% CPU p95 (0.8 cores) and 20% memory (3.2 GiB).
	w := vmWorld(t, 35, "prod", 10, 20, true)
	e := vmEngine(w)
	res, err := e.Run(context.Background())
	must(t, err)
	if res.Raised != 1 {
		t.Fatalf("result %+v", res)
	}
	recs, _ := e.Service.List(context.Background(), w.tat, rightsize.Filter{State: "open"})
	r := recs[0]
	// Needs 0.8/0.7 = 1.14 cores, and 3.2 GiB peak × 1.5 = 4.8 GiB so the peak fills at most two thirds. It stays in the
	// S5 family although SA3 is cheaper: a change of family is a change of hardware.
	if r.Recommended["instance_type"] != "S5.LARGE8" || r.Current["instance_type"] != "S5.2XLARGE16" || r.Action != "resize" {
		t.Fatalf("rec current %v recommended %v action %s", r.Current, r.Recommended, r.Action)
	}
	// Effective 60 USD/month = 2100 THB × (1 − 0.10/0.20) = 1050.00 THB.
	if r.MonthlySavings != "1050.00" || r.Currency != "THB" {
		t.Fatalf("savings %s %s", r.MonthlySavings, r.Currency)
	}
	if r.Risk["restart"] != true {
		t.Errorf("risk %v", r.Risk)
	}
}

func TestVMEngineWithoutMemoryDataKeepsMemory(t *testing.T) {
	w := vmWorld(t, 35, "prod", 10, 0, false)
	e := vmEngine(w)
	_, err := e.Run(context.Background())
	must(t, err)
	recs, _ := e.Service.List(context.Background(), w.tat, rightsize.Filter{State: "open"})
	if len(recs) != 1 || recs[0].Recommended["instance_type"] != "S5.2XLARGE16" && recs[0].Recommended["memory_gib"] != float64(16) {
		// With memory unmeasured, only types with ≥16 GiB qualify: none is cheaper than S5.2XLARGE16 → no recommendation.
		if len(recs) != 0 {
			t.Fatalf("recs %+v", recs)
		}
	}
	if len(recs) != 0 {
		t.Fatalf("must not shrink memory blindly: %+v", recs[0].Recommended)
	}
}

func TestVMEngineProdNeeds32Days(t *testing.T) {
	w := vmWorld(t, 20, "prod", 10, 20, true)
	res, err := vmEngine(w).Run(context.Background())
	must(t, err)
	if res.Raised != 0 || res.Skipped["low_confidence_prod"] != 1 {
		t.Fatalf("prod 20 days %+v", res)
	}
	w2 := vmWorld(t, 20, "dev", 10, 20, true)
	res, err = vmEngine(w2).Run(context.Background())
	must(t, err)
	if res.Raised != 1 {
		t.Fatalf("dev 20 days %+v", res)
	}
}

// A production server that does almost nothing but has traffic is in use: it is offered a smaller size at 14 days,
// without waiting the 32 a busier one needs.
func TestVMEngineDownsizesAQuietProdServerEarlyWhenItsTrafficIsKnown(t *testing.T) {
	for _, traffic := range []bool{true, false} {
		w := vmWorld(t, 14, "prod", 0.9, 20, true)
		if traffic {
			var sums []utilisation.Summary
			for i := 1; i <= 14; i++ {
				sums = append(sums, utilisation.Summary{Provider: "tencent", ResourceID: "ins-app1", ResourceType: "vm", Metric: "lan_out_mbps", Day: asOf.AddDate(0, 0, -i), Max: 1.2, Samples: 1440})
			}
			must(t, (utilisation.Store{Store: w.s}).Save(context.Background(), w.tat, &w.project, &w.prod, sums))
		}
		res, err := vmEngine(w).Run(context.Background())
		must(t, err)
		if want := map[bool]int{true: 1, false: 0}[traffic]; res.Raised != want {
			t.Errorf("traffic %v: %+v, want %d raised", traffic, res, want)
		}
	}
}

func TestVMEngineBusyInstanceUntouched(t *testing.T) {
	w := vmWorld(t, 35, "prod", 75, 80, true)
	res, err := vmEngine(w).Run(context.Background())
	must(t, err)
	if res.Raised != 0 || res.Skipped["no_change"] != 1 {
		t.Fatalf("busy %+v", res)
	}
}

// With a bill that names no resources there is no cost per server: advice is priced from the catalogue, and says so.
func TestVMEngineUsesListPricesWhenTheBillNamesNoServer(t *testing.T) {
	w := k8sWorld(t)
	ctx := context.Background()
	var sums []utilisation.Summary
	for i := 1; i <= 35; i++ {
		d := asOf.AddDate(0, 0, -i)
		sums = append(sums, utilisation.Summary{Provider: "tencent", ResourceID: "ins-app1", ResourceType: "vm", Metric: "cpu_pct", Day: d, P95: 10, Max: 15, Samples: 1440, Account: "prod-uin"},
			utilisation.Summary{Provider: "tencent", ResourceID: "ins-app1", ResourceType: "vm", Metric: "memory_pct", Day: d, P95: 18, Max: 20, Samples: 1440, Account: "prod-uin"})
	}
	must(t, (utilisation.Store{Store: w.s}).Save(ctx, w.tat, &w.project, &w.prod, sums))
	e := vmEngine(w)
	res, err := e.Run(ctx)
	must(t, err)
	recs, err := e.Service.List(ctx, w.tat, rightsize.Filter{State: "open"})
	must(t, err)
	if len(recs) != 1 {
		t.Fatalf("result %+v, %d recommendations", res, len(recs))
	}
	// (0.20 − 0.10) USD an hour × 730 hours.
	if r := recs[0]; r.MonthlySavings != "73.00" || r.Currency != "USD" || r.SavingsBasis != "list" || r.AccountID != "prod-uin" {
		t.Fatalf("saving %s %s basis %s account %s", r.MonthlySavings, r.Currency, r.SavingsBasis, r.AccountID)
	}
	var title string
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT title FROM findings WHERE kind = 'rightsizing'`).Scan(&title)
	}))
	if title != "Resize ins-app1: save about 73.00 USD/month at list price" {
		t.Errorf("title %q", title)
	}
}

// Advice the engine no longer gives must not stay open beside what replaced it.
func TestVMEngineNewAdviceReplacesItsOldAdvice(t *testing.T) {
	w := vmWorld(t, 35, "prod", 10, 20, true)
	ctx := context.Background()
	e := vmEngine(w)
	_, _, err := e.Service.Upsert(ctx, w.tat, rightsize.Recommendation{Source: "engine:vm", Provider: "tencent", AccountID: "prod-uin", ResourceID: "ins-app1", ResourceType: "vm",
		ProjectID: &w.project, EnvironmentID: &w.prod, Action: "change_family", Recommended: map[string]any{"instance_type": "SA3.MEDIUM4"}, MonthlySavings: "1627.50", Currency: "THB", Confidence: 1})
	must(t, err)
	_, err = e.Run(ctx)
	must(t, err)
	recs, err := e.Service.List(ctx, w.tat, rightsize.Filter{State: "open"})
	must(t, err)
	if len(recs) != 1 || recs[0].Action != "resize" {
		t.Fatalf("open advice %+v", recs)
	}
}

// An organisation may name the family it sizes down to. A specialised server keeps its own: the preferred family
// would take away the hardware it was chosen for.
func TestVMEngineSizesDownToThePreferredFamily(t *testing.T) {
	for _, c := range []struct{ current, preferred, want string }{
		{"S5.2XLARGE16", "SA3", "SA3.LARGE8"},
		{"S5.2XLARGE16", "NONE", "S5.LARGE8"}, // the preferred family has nothing that fits
		{"GN7.2XLARGE32", "SA3", ""},
	} {
		w := vmWorld(t, 35, "prod", 10, 20, true)
		e := vmEngine(w)
		e.PreferFamily = c.preferred
		e.Catalog = familyCatalog{}
		e.Inventory = func(string) rightsize.Inventory { return fakeInventory{"ins-app1": c.current} }
		_, err := e.Run(context.Background())
		must(t, err)
		recs, err := e.Service.List(context.Background(), w.tat, rightsize.Filter{State: "open"})
		must(t, err)
		got := ""
		if len(recs) == 1 {
			got, _ = recs[0].Recommended["instance_type"].(string)
		}
		if got != c.want {
			t.Errorf("%s preferring %s: %q, want %q", c.current, c.preferred, got, c.want)
		}
	}
}

type familyCatalog struct{}

func (familyCatalog) Types(context.Context, string) ([]rightsize.InstanceType, error) {
	return []rightsize.InstanceType{
		{Name: "S5.2XLARGE16", Family: "S5", CPU: 8, MemoryGiB: 16, HourlyPrice: 0.20},
		{Name: "S5.LARGE8", Family: "S5", CPU: 4, MemoryGiB: 8, HourlyPrice: 0.10},
		{Name: "SA3.LARGE8", Family: "SA3", CPU: 4, MemoryGiB: 8, HourlyPrice: 0.09},
		{Name: "GN7.2XLARGE32", Family: "GN7", CPU: 8, MemoryGiB: 32, HourlyPrice: 0.90},
	}, nil
}
