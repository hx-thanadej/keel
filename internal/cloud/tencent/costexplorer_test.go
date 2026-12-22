package tencent_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"

	"github.com/hx-thanadej/keel/internal/cloud/tencent"
)

type readOnlyCreds struct{}

func (readOnlyCreds) GetCredential() (common.CredentialIface, error) {
	return tencent.StoredCredential("test-id", "test-key"), nil
}

type ceCall struct {
	Action, Dimension, Period, Start, End, Business, Sub, Region string
	Page                                                         int
}

// fakeCostExplorer is a stand-in for the partner service's DescribeCustomerOwnCostExplorerSummary. Like the real one
// it filters by product, subproduct and region, but ignores a filter by using account. It calls a subproduct
// "Product" and a product "Business". Account A ran a VM in Bangkok (23) and logs in Singapore (9); B a VM in Bangkok.
type fakeCostExplorer struct {
	mu    sync.Mutex
	calls []ceCall
	// dropDay hides one day of A's CVM from the by-product calls, so they no longer add up to A's total.
	dropDay bool
	// ignoreProductFilter answers a product's subproducts with every subproduct, as if the filter were dropped.
	ignoreProductFilter bool
	failure             string
}

type ceItem struct{ Period, Cost string }
type ceRow struct {
	Name, Code, SumCost string
	ItemDetail          []ceItem
}

func (f *fakeCostExplorer) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	var in struct {
		Dimension, PeriodType, StartTime, EndTime string
		Page                                      int
		Filter                                    struct{ BusinessIn, ProductIn, RegionIn []string }
	}
	_ = json.Unmarshal(body, &in)
	c := ceCall{Action: r.Header.Get("X-TC-Action"), Dimension: in.Dimension, Period: in.PeriodType, Start: in.StartTime, End: in.EndTime, Page: in.Page}
	one := func(v []string) string {
		if len(v) == 1 {
			return v[0]
		}
		return ""
	}
	c.Business, c.Sub, c.Region = one(in.Filter.BusinessIn), one(in.Filter.ProductIn), one(in.Filter.RegionIn)
	f.mu.Lock()
	f.calls = append(f.calls, c)
	f.mu.Unlock()
	reply := func(rows []ceRow) {
		_ = json.NewEncoder(w).Encode(map[string]any{"Response": map[string]any{"Detail": rows, "RequestId": "r"}})
	}
	if f.failure != "" {
		_ = json.NewEncoder(w).Encode(map[string]any{"Response": map[string]any{"Error": map[string]any{"Code": f.failure, "Message": "refused"}, "RequestId": "r"}})
		return
	}
	cvmA := []ceItem{{"2026-09-01", "1.5"}, {"2026-09-02", "2.5"}}
	if f.dropDay {
		cvmA = cvmA[:1]
	}
	vm := ceRow{Name: "Standard CVM", Code: "sp_cvm", SumCost: "7"}
	logs := ceRow{Name: "Log storage", Code: "sp_cls", SumCost: "0.5"}
	switch {
	case in.Dimension == "OwnerUin" && in.PeriodType == "month":
		reply([]ceRow{{Name: "A (200046202787)", Code: "200046202787", SumCost: "4.5"}, {Name: "B (200048351622)", Code: "200048351622", SumCost: "3"}})
	case in.Dimension == "Business":
		reply([]ceRow{{Name: "Cloud Virtual Machine(CVM)", Code: "p_cvm", SumCost: "7"}, {Name: "cloud log service", Code: "p_cls", SumCost: "0.5"}})
	case in.Dimension == "Region":
		reply([]ceRow{{Name: "Asia Pacific (Bangkok)", Code: "23", SumCost: "7"}, {Name: "Southeast Asia (Singapore)", Code: "9", SumCost: "0.5"}})
	case in.Dimension == "Product" && f.ignoreProductFilter:
		reply([]ceRow{vm, logs})
	case in.Dimension == "Product" && (c.Business == "p_cvm" || c.Region == "23"):
		reply([]ceRow{vm})
	case in.Dimension == "Product" && (c.Business == "p_cls" || c.Region == "9"):
		reply([]ceRow{logs})
	case in.Dimension == "OwnerUin" && c.Sub == "sp_cvm" && c.Region == "23":
		reply([]ceRow{{Name: "A", Code: "200046202787", ItemDetail: cvmA}, {Name: "B", Code: "200048351622", ItemDetail: []ceItem{{"2026-09-01", "3"}}}})
	case in.Dimension == "OwnerUin" && c.Sub == "sp_cls" && c.Region == "9":
		reply([]ceRow{{Name: "A", Code: "200046202787", ItemDetail: []ceItem{{"2026-09-02", "0.5"}}}})
	default:
		http.Error(w, "unexpected", http.StatusBadRequest)
	}
}

func newFakeCostExplorer(t *testing.T) (*fakeCostExplorer, *tencent.CostExplorer) {
	f := &fakeCostExplorer{}
	srv := httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(srv.Close)
	return f, &tencent.CostExplorer{Region: "ap-bangkok", Creds: readOnlyCreds{}, Endpoint: srv.URL, Currency: "USD",
		Now: func() time.Time { return time.Date(2026, 10, 15, 0, 0, 0, 0, time.UTC) }}
}

var sep = time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)

func TestCostExplorerPullsAMonthPerDayProductAndAccount(t *testing.T) {
	f, ce := newFakeCostExplorer(t)
	got, err := ce.MonthLines(context.Background(), "200045645249", sep)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Lines) != 4 {
		t.Fatalf("%d lines, want 4: %+v", len(got.Lines), got.Lines)
	}
	sums := map[string]string{}
	for _, l := range got.Lines {
		sums[l.SubAccountID] += "+" + l.BilledCost
		if l.BillingAccountID != "200045645249" || l.BillingCurrency != "USD" {
			t.Errorf("line %+v", l)
		}
	}
	if sums["200046202787"] != "+0.5+1.5+2.5" && sums["200046202787"] != "+1.5+2.5+0.5" || sums["200048351622"] != "+3" {
		t.Fatalf("per-account lines %v", sums)
	}

	for _, l := range got.Lines {
		want := [3]string{"Cloud Virtual Machine", "Standard CVM", "23"}
		if l.ServiceName == "cloud log service" {
			want = [3]string{"cloud log service", "Log storage", "9"}
		}
		if have := [3]string{l.ServiceName, l.ServiceSubcat, l.RegionID}; have != want || !strings.Contains(l.Vendor["x_RegionName"], "(") {
			t.Errorf("line %v %q, want %v", have, l.Vendor["x_RegionName"], want)
		}
	}

	// Every call is the one read-only action, over the Beijing month; the daily calls name a region and subproduct.
	var daily []string
	for _, c := range f.calls {
		if c.Action != "DescribeCustomerOwnCostExplorerSummary" || c.Start != "2026-09-01 00:00:00" || c.End != "2026-09-30 23:59:59" {
			t.Errorf("call %+v", c)
		}
		if c.Period == "day" {
			daily = append(daily, c.Sub+"@"+c.Region)
		}
	}
	if strings.Join(daily, ",") != "sp_cvm@23,sp_cls@9" || len(f.calls) != 9 {
		t.Fatalf("daily calls %v of %d calls", daily, len(f.calls))
	}
}

// A filter the service drops must not load: the subproducts of one product would be every subproduct.
func TestCostExplorerRefusesAFilterTheServiceIgnored(t *testing.T) {
	f, ce := newFakeCostExplorer(t)
	f.ignoreProductFilter = true
	_, err := ce.MonthLines(context.Background(), "200045645249", sep)
	if err == nil || !strings.Contains(err.Error(), "add up") {
		t.Fatalf("got %v, want the month refused", err)
	}
}

// The month must be whole: a day missing from the by-product calls fails it, never a partial month.
func TestCostExplorerFailsAMonthThatDoesNotAddUp(t *testing.T) {
	f, ce := newFakeCostExplorer(t)
	f.dropDay = true
	_, err := ce.MonthLines(context.Background(), "200045645249", sep)
	if err == nil || !strings.Contains(err.Error(), "200046202787") || !strings.Contains(err.Error(), "incomplete") {
		t.Fatalf("got %v, want the month refused as incomplete for account 200046202787", err)
	}
}

func TestCostExplorerStopsAtTodayInTheCurrentMonthAndSkipsTheFuture(t *testing.T) {
	f, ce := newFakeCostExplorer(t)
	ce.Now = func() time.Time { return time.Date(2026, 9, 10, 5, 0, 0, 0, time.UTC) } // 13:00 on the 10th in Beijing
	if _, err := ce.MonthLines(context.Background(), "p", sep); err != nil {
		t.Fatal(err)
	}
	if got := f.calls[0].End; got != "2026-09-10 23:59:59" {
		t.Fatalf("end %q, want the end of today in UTC+8", got)
	}
	f.calls = nil
	got, err := ce.MonthLines(context.Background(), "p", time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || len(got.Lines) != 0 || len(f.calls) != 0 {
		t.Fatalf("a month that has not begun: %+v %v after %d calls", got, err, len(f.calls))
	}
}

func TestCostExplorerReportsTheServicesRefusal(t *testing.T) {
	f, ce := newFakeCostExplorer(t)
	f.failure = "UnauthorizedOperation"
	if _, err := ce.MonthLines(context.Background(), "p", sep); err == nil || !strings.Contains(err.Error(), "UnauthorizedOperation") {
		t.Fatalf("got %v", err)
	}
}
