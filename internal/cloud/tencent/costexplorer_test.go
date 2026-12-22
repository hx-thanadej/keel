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
	Action, Dimension, Period, Start, End, Business string
	Page                                            int
}

// fakeCostExplorer is a stand-in for the partner service's DescribeCustomerOwnCostExplorerSummary. Like the real one
// it filters by product but ignores a filter by using account. Account A ran two products over three days, B one.
type fakeCostExplorer struct {
	mu    sync.Mutex
	calls []ceCall
	// dropDay hides one day of A's CVM from the by-product calls, so they no longer add up to A's total.
	dropDay bool
	failure string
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
		Filter                                    struct{ BusinessIn []string }
	}
	_ = json.Unmarshal(body, &in)
	c := ceCall{Action: r.Header.Get("X-TC-Action"), Dimension: in.Dimension, Period: in.PeriodType, Start: in.StartTime, End: in.EndTime, Page: in.Page}
	if len(in.Filter.BusinessIn) == 1 {
		c.Business = in.Filter.BusinessIn[0]
	}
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
	switch {
	case in.Dimension == "OwnerUin" && in.PeriodType == "month":
		reply([]ceRow{{Name: "A (200046202787)", Code: "200046202787", SumCost: "4.5"}, {Name: "B (200048351622)", Code: "200048351622", SumCost: "3"}})
	case in.Dimension == "Business" && in.PeriodType == "month":
		reply([]ceRow{{Name: "Cloud Virtual Machine(CVM)", Code: "p_cvm", SumCost: "7"}, {Name: "cloud log service", Code: "p_cls", SumCost: "0.5"}})
	case in.Dimension == "OwnerUin" && in.PeriodType == "day" && c.Business == "p_cvm":
		reply([]ceRow{{Name: "A", Code: "200046202787", ItemDetail: cvmA}, {Name: "B", Code: "200048351622", ItemDetail: []ceItem{{"2026-09-01", "3"}}}})
	case in.Dimension == "OwnerUin" && in.PeriodType == "day" && c.Business == "p_cls":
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

	// Every call is the one read-only action, over the Beijing month; the by-product calls name their product.
	var perProduct []string
	for _, c := range f.calls {
		if c.Action != "DescribeCustomerOwnCostExplorerSummary" || c.Start != "2026-09-01 00:00:00" || c.End != "2026-09-30 23:59:59" {
			t.Errorf("call %+v", c)
		}
		if c.Business != "" {
			perProduct = append(perProduct, c.Business+"/"+c.Period)
		}
	}
	if strings.Join(perProduct, ",") != "p_cvm/day,p_cls/day" || len(f.calls) != 4 {
		t.Fatalf("by-product calls %v of %d calls", perProduct, len(f.calls))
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
