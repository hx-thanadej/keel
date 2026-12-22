package cost_test

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/cost"
)

// Twelve products of a third of a cent each: the total is summed before rounding, and the two smallest become Other.
func TestSeriesTotalsAreSummedBeforeRoundingAndFoldTheTail(t *testing.T) {
	w := setup(t)
	ctx := context.Background()
	start := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	var rows []cost.CostExplorerRow
	for i := range 12 {
		rows = append(rows, cost.CostExplorerRow{Owner: "200046202634", Product: fmt.Sprintf("p%02d", i), Code: "c", Day: "2026-09-02", Cost: "0.333"})
	}
	month, err := cost.TencentCostExplorerLines("200045645249", start, rows, "USD")
	must(t, err)
	_, err = (&cost.Ingester{Store: w.s}).Load(ctx, cost.Load{Provider: "tencent", BillingAccountID: "200045645249", BillingPeriod: start, Source: "t", Lines: month.Lines})
	must(t, err)

	got, err := cost.Queries{Store: w.s}.Series(ctx, w.tat, cost.DailyFilter{From: start, To: start.AddDate(0, 0, 3)}, false, "service")
	must(t, err)
	if got.Total != "4.00" { // 12 × 0.333 = 3.996; the cells would add up to 3.96
		t.Errorf("total %s", got.Total)
	}
	if len(got.Items) != 11 || !got.Items[10].Other || got.Items[10].Total != "0.67" {
		t.Errorf("items %+v", got.Items)
	}
	if fmt.Sprint(got.Totals) != "[0.00 4.00 0.00]" {
		t.Errorf("per day %v", got.Totals)
	}
}

// A THB Tenant with no exchange rate yet: the spend cannot be converted, and the answer must say so.
func TestSeriesAndBreakdownSayWhenSpendHasNoExchangeRate(t *testing.T) {
	w := setup(t)
	ctx := context.Background()
	start := time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)
	month, err := cost.TencentCostExplorerLines("200045645249", start, []cost.CostExplorerRow{{Owner: "200046202634", Product: "CVM", Code: "c", Day: "2026-09-02", Cost: "5"}}, "USD")
	must(t, err)
	_, err = (&cost.Ingester{Store: w.s}).Load(ctx, cost.Load{Provider: "tencent", BillingAccountID: "200045645249", BillingPeriod: start, Source: "t", Lines: month.Lines})
	must(t, err)
	q, f := cost.Queries{Store: w.s}, cost.DailyFilter{From: start, To: start.AddDate(0, 0, 3)}

	s, err := q.Series(ctx, w.tat, f, false, "service")
	must(t, err)
	if s.MissingFX {
		t.Error("USD spend for a USD Tenant needs no rate")
	}
	must(t, w.s.InTenant(ctx, w.tat, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE tenants SET currency = 'THB' WHERE id = $1`, w.tat)
		return err
	}))
	s, err = q.Series(ctx, w.tat, f, false, "service")
	must(t, err)
	if !s.MissingFX {
		t.Errorf("series: missing_fx false, total %s", s.Total)
	}
	rows, err := q.Breakdown(ctx, w.tat, f, "service", 10)
	must(t, err)
	if len(rows) != 1 || !rows[0].MissingFX {
		t.Errorf("breakdown: %+v", rows)
	}
}
