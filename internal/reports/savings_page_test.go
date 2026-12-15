package reports

import (
	"strings"
	"testing"
	"time"

	"github.com/hx-thanadej/keel/internal/rightsize"
)

func TestSavingsLinesNameTheirCurrencyAndTheTotalsSayWhatTheyLeaveOut(t *testing.T) {
	realised := "500.00"
	r := Report{TenantName: "TAT", Period: "2031-01", Savings: Savings{Currency: "USD", Realised: "100.00", Applied: "100.00", Unconverted: []string{"CNY"},
		Top: []rightsize.SavingsItem{{ResourceID: "tke/ns/b/app", Action: "resize_requests", Realised: &realised, Currency: "CNY", AppliedAt: time.Date(2031, 1, 10, 0, 0, 0, 0, time.UTC)}}}}
	var page strings.Builder
	if err := pageTmpl.Execute(&page, r); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"500.00 CNY", "not in the totals", "CNY"} {
		if !strings.Contains(page.String(), want) {
			t.Errorf("page lacks %q", want)
		}
	}
}
