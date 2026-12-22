package cost_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/hx-thanadej/keel/internal/cost"
)

var sept = time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)

func TestCostExplorerRowsBecomeOneLinePerDayProductAndAccount(t *testing.T) {
	rows := []cost.CostExplorerRow{
		{Owner: "200046202787", Product: "Cloud Virtual Machine(CVM)", Code: "p_cvm", Day: "2026-09-02", Cost: "13.75095936"},
		{Owner: "200046202787", Product: "cloud log service", Code: "p_cls", Day: "2026-09-02", Cost: "5.12621798"},
		{Owner: "200048351622", Product: "Cloud Virtual Machine(CVM)", Code: "p_cvm", Day: "2026-09-01", Cost: "9.5"},
		{Owner: "200048351622", Product: "Cloud Virtual Machine(CVM)", Code: "p_cvm", Day: "2026-09-02", Cost: "0"}, // left out
	}
	got, err := cost.TencentCostExplorerLines("200045645249", sept, rows, "USD")
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Lines) != 3 {
		t.Fatalf("%d lines, want 3 (the zero row is left out): %+v", len(got.Lines), got.Lines)
	}
	l := got.Lines[0] // sorted by account, then product
	if l.BillingAccountID != "200045645249" || l.SubAccountID != "200046202787" || l.ServiceName != "Cloud Virtual Machine" && l.ServiceName != "cloud log service" {
		t.Fatalf("first line %+v", l)
	}
	byService := map[string]cost.Line{}
	for _, ln := range got.Lines {
		if ln.SubAccountID == "200046202787" {
			byService[ln.ServiceName] = ln
		}
	}
	cvm := byService["Cloud Virtual Machine"]
	if cvm.BilledCost != "13.75095936" || cvm.BillingCurrency != "USD" || cvm.ChargeCategory != "Usage" || cvm.ListCost != "" {
		t.Fatalf("cvm line %+v", cvm)
	}
	// The day is Tencent's calendar day and stays that date: Keel groups by UTC day and month, so a Beijing
	// midnight (16:00 the day before in UTC) would move the first of each month into the month before.
	if cvm.ChargePeriodStart.Format(time.RFC3339) != "2026-09-02T00:00:00Z" || cvm.ChargePeriodEnd.Sub(cvm.ChargePeriodStart) != 24*time.Hour {
		t.Fatalf("charge period %v to %v", cvm.ChargePeriodStart, cvm.ChargePeriodEnd)
	}
	if !cvm.BillingPeriodStart.Equal(sept) || !cvm.BillingPeriodEnd.Equal(time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("billing period %v to %v", cvm.BillingPeriodStart, cvm.BillingPeriodEnd)
	}
	if cvm.Vendor["x_Source"] != "cost_explorer" || cvm.Vendor["x_ProductCode"] != "p_cvm" {
		t.Fatalf("vendor %v", cvm.Vendor)
	}
	if len(got.Assumptions) == 0 || !strings.Contains(strings.Join(got.Assumptions, " "), "UTC+8 calendar day") {
		t.Fatalf("assumptions %v", got.Assumptions)
	}
}

func TestCostExplorerNeedsAKnownCurrency(t *testing.T) {
	rows := []cost.CostExplorerRow{{Owner: "1", Product: "p", Code: "p_x", Day: "2026-09-02", Cost: "1"}}
	for _, cur := range []string{"", "usd", "XXX", "US"} {
		if _, err := cost.TencentCostExplorerLines("2", sept, rows, cur); !errors.Is(err, cost.ErrBillCurrency) {
			t.Errorf("currency %q: got %v, want ErrBillCurrency", cur, err)
		}
	}
}

func TestCostExplorerRefusesRowsItCannotRead(t *testing.T) {
	for name, row := range map[string]cost.CostExplorerRow{
		"a cost that is not a decimal": {Owner: "1", Product: "p", Code: "c", Day: "2026-09-02", Cost: "1e-7"},
		"a day that is not a date":     {Owner: "1", Product: "p", Code: "c", Day: "September", Cost: "1"},
	} {
		if _, err := cost.TencentCostExplorerLines("2", sept, []cost.CostExplorerRow{row}, "USD"); err == nil {
			t.Errorf("%s: no error", name)
		}
	}
}

func TestCostExplorerWithNothingIsAnEmptyMonth(t *testing.T) {
	got, err := cost.TencentCostExplorerLines("2", sept, nil, "USD")
	if err != nil || len(got.Lines) != 0 {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestCostExplorerFirstOfTheMonthStaysInItsMonth(t *testing.T) {
	got, err := cost.TencentCostExplorerLines("2", sept, []cost.CostExplorerRow{{Owner: "1", Product: "p", Code: "c", Day: "2026-09-01", Cost: "1"}}, "USD")
	if err != nil {
		t.Fatal(err)
	}
	if l := got.Lines[0]; l.ChargePeriodStart.UTC().Before(sept) {
		t.Fatalf("1 September is stored at %v, before September", l.ChargePeriodStart.UTC())
	}
}
