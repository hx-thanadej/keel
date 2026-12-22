package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/hx-thanadej/keel/internal/store/storetest"
)

func TestTencentBillSourceIsValidated(t *testing.T) {
	for _, c := range []struct {
		name string
		env  map[string]string
		want string // error substring; "" means sync off
	}{
		{"off by default", map[string]string{}, ""},
		{"unknown source", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "s3", "KEEL_TENCENT_PAYER_UIN": "200045645249"}, "must be cos, api or cost-explorer"},
		{"api needs the payer", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "api"}, "KEEL_TENCENT_PAYER_UIN is required"},
		{"api refuses a bucket", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "api", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_BUCKET": "b"}, "KEEL_TENCENT_BILL_BUCKET applies only"},
		{"api refuses a file mode", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "api", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_MODE": "cumulative"}, "KEEL_TENCENT_BILL_MODE applies only"},
		{"cost-explorer needs the payer", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "cost-explorer", "KEEL_TENCENT_BILL_CURRENCY": "USD"}, "KEEL_TENCENT_PAYER_UIN is required"},
		{"cost-explorer needs the currency", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "cost-explorer", "KEEL_TENCENT_PAYER_UIN": "200045645249"}, "KEEL_TENCENT_BILL_CURRENCY is required"},
		{"cost-explorer refuses a bucket", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "cost-explorer", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_CURRENCY": "USD", "KEEL_TENCENT_BILL_BUCKET": "b"}, "applies only to KEEL_TENCENT_BILL_SOURCE=cos; unset it with source cost-explorer"},
		{"months must be a number in range", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "api", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_MONTHS": "25"}, "KEEL_TENCENT_BILL_MONTHS must be"},
		{"cos refuses months", map[string]string{"KEEL_TENCENT_BILL_BUCKET": "b", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_MONTHS": "3"}, "KEEL_TENCENT_BILL_MONTHS applies only"},
		{"cos needs the payer", map[string]string{"KEEL_TENCENT_BILL_BUCKET": "b"}, "KEEL_TENCENT_PAYER_UIN is required"},
		{"api refuses a non-ISO currency", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "api", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_CURRENCY": "元"}, "KEEL_TENCENT_BILL_CURRENCY"},
		{"api refuses an unsupported currency", map[string]string{"KEEL_TENCENT_BILL_SOURCE": "api", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_CURRENCY": "JPY"}, "KEEL_TENCENT_BILL_CURRENCY"},
		{"cos refuses a currency", map[string]string{"KEEL_TENCENT_BILL_BUCKET": "b", "KEEL_TENCENT_PAYER_UIN": "200045645249", "KEEL_TENCENT_BILL_CURRENCY": "USD"}, "KEEL_TENCENT_BILL_CURRENCY applies only"},
	} {
		t.Run(c.name, func(t *testing.T) {
			for _, k := range []string{"KEEL_TENCENT_BILL_SOURCE", "KEEL_TENCENT_PAYER_UIN", "KEEL_TENCENT_BILL_BUCKET", "KEEL_TENCENT_BILL_PREFIX", "KEEL_TENCENT_BILL_MODE", "KEEL_TENCENT_BILL_ROLE", "KEEL_TENCENT_BILL_CURRENCY", "KEEL_TENCENT_BILL_MONTHS"} {
				t.Setenv(k, c.env[k])
			}
			run, err := tencentBillRun(nil, staticCreds{id: "base-id"}, "http://127.0.0.1:1")
			switch {
			case c.want == "" && (err != nil || run != nil):
				t.Fatalf("got run %v err %v, want sync off", run != nil, err)
			case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
				t.Fatalf("err %v, want %q", err, c.want)
			}
		})
	}
}

// TestTencentBillSourceAPIPullsTheBill drives source api as the binary wires
// it, against a fake billing endpoint, with only the payer configured.
func TestTencentBillSourceAPIPullsTheBill(t *testing.T) {
	st := storetest.New(t)
	ctx := context.Background()
	if _, err := st.CreateTenant(ctx, "harmonyx", "HarmonyX", true); err != nil {
		t.Fatal(err)
	}
	var actions []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct{ Month, PayerUin string }
		_ = json.Unmarshal(body, &req)
		action := r.Header.Get("X-TC-Action")
		actions = append(actions, action)
		if !strings.Contains(r.Header.Get("Authorization"), "Credential=base-id/") || req.PayerUin != "200045645249" {
			t.Errorf("%s signed %q for payer %q", action, r.Header.Get("Authorization"), req.PayerUin)
		}
		resp := map[string]any{"RequestId": "r"}
		switch action {
		case "DescribeBillDetail":
			resp["DetailSet"] = []any{map[string]any{"PayerUin": "200045645249", "OwnerUin": "200099999999", "BusinessCodeName": "NAT Gateway",
				"ActionType": "postpay_deduct_h", "FeeBeginTime": req.Month + "-01 00:00:00", "FeeEndTime": req.Month + "-01 00:59:59", "BillId": "b1",
				"ComponentSet": []any{map[string]any{"Cost": "2.50", "RealCost": "2.50", "PriceUnit": "USD/GB"}}}}
		case "DescribeBillSummaryByPayMode":
			resp["Ready"], resp["SummaryOverview"] = 0, []any{map[string]any{"RealTotalCost": "2.50"}}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Response": resp})
	}))
	defer srv.Close()
	t.Setenv("KEEL_TENCENT_BILL_SOURCE", "api")
	t.Setenv("KEEL_TENCENT_PAYER_UIN", "200045645249")
	for _, k := range []string{"KEEL_TENCENT_BILL_BUCKET", "KEEL_TENCENT_BILL_PREFIX", "KEEL_TENCENT_BILL_MODE", "KEEL_TENCENT_BILL_ROLE", "KEEL_TENCENT_BILL_CURRENCY"} {
		t.Setenv(k, "")
	}
	run, err := tencentBillRun(st, staticCreds{id: "base-id"}, srv.URL)
	if err != nil || run == nil {
		t.Fatalf("run %v err %v", run != nil, err)
	}
	loads, err := run(ctx)
	if err != nil || len(loads) != 2 {
		t.Fatalf("loads %+v err %v, want the previous and current month", loads, err)
	}
	for _, l := range loads {
		if l.Unallocated != 1 || l.Reconcile != "not_ready" {
			t.Errorf("load %+v, want the unregistered line unallocated and the invoice not ready", l)
		}
	}
	if again, err := run(ctx); err != nil || len(again) != 0 {
		t.Errorf("unchanged rerun loads %+v err %v, want none", again, err)
	}
	if len(actions) == 0 || actions[0] != "DescribeBillDetail" {
		t.Errorf("actions %v", actions)
	}
}

// TestTencentBillSourceCostExplorerPullsTheBill drives source cost-explorer as the binary wires it, for an account
// whose bill a distributor holds: the Cost Explorer view has the spend, and there is no invoice to reconcile (#29).
func TestTencentBillSourceCostExplorerPullsTheBill(t *testing.T) {
	st := storetest.New(t)
	ctx := context.Background()
	if _, err := st.CreateTenant(ctx, "harmonyx", "HarmonyX", true); err != nil {
		t.Fatal(err)
	}
	var actions []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Dimension, PeriodType, StartTime string
			Filter                           struct{ BusinessIn, ProductIn, RegionIn []string }
		}
		_ = json.Unmarshal(body, &req)
		actions = append(actions, r.Header.Get("X-TC-Action"))
		if !strings.Contains(r.Header.Get("Authorization"), "Credential=base-id/") {
			t.Errorf("signed %q", r.Header.Get("Authorization"))
		}
		first := req.StartTime[:10] // the first day of the month asked for
		rows := []map[string]any{}
		switch {
		case req.Dimension == "OwnerUin" && req.PeriodType == "month":
			rows = append(rows, map[string]any{"Name": "A", "Code": "200099999999", "SumCost": "5"})
		case req.Dimension == "Business" && req.PeriodType == "month":
			rows = append(rows, map[string]any{"Name": "Cloud Virtual Machine(CVM)", "Code": "p_cvm", "SumCost": "5"})
		case req.Dimension == "Product":
			rows = append(rows, map[string]any{"Name": "Standard CVM", "Code": "sp_cvm", "SumCost": "5"})
		case req.Dimension == "Region":
			rows = append(rows, map[string]any{"Name": "Asia Pacific (Bangkok)", "Code": "23", "SumCost": "5"})
		case req.Dimension == "OwnerUin" && req.PeriodType == "day" && len(req.Filter.ProductIn) == 1:
			rows = append(rows, map[string]any{"Name": "A", "Code": "200099999999", "ItemDetail": []any{map[string]any{"Period": first, "Cost": "5"}}})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Response": map[string]any{"Detail": rows, "RequestId": "r"}})
	}))
	defer srv.Close()
	t.Setenv("KEEL_TENCENT_BILL_SOURCE", "cost-explorer")
	t.Setenv("KEEL_TENCENT_PAYER_UIN", "200045645249")
	t.Setenv("KEEL_TENCENT_BILL_CURRENCY", "USD")
	for _, k := range []string{"KEEL_TENCENT_BILL_BUCKET", "KEEL_TENCENT_BILL_PREFIX", "KEEL_TENCENT_BILL_MODE", "KEEL_TENCENT_BILL_ROLE"} {
		t.Setenv(k, "")
	}
	t.Setenv("KEEL_TENCENT_BILL_MONTHS", "4")
	run, err := tencentBillRun(st, staticCreds{id: "base-id"}, srv.URL)
	if err != nil || run == nil {
		t.Fatalf("run %v err %v", run != nil, err)
	}
	loads, err := run(ctx)
	if err != nil || len(loads) != 4 {
		t.Fatalf("loads %+v err %v, want the four months asked for", loads, err)
	}
	for i, l := range loads {
		if i > 0 && !l.Period.After(loads[i-1].Period) {
			t.Errorf("months out of order: %v after %v", l.Period, loads[i-1].Period)
		}
		if l.Lines != 1 || l.Unallocated != 1 || l.Reconcile != "pending" {
			t.Errorf("load %+v, want one line, unallocated (the account is not registered), and nothing to reconcile with", l)
		}
	}
	for _, a := range actions {
		if a != "DescribeCustomerOwnCostExplorerSummary" {
			t.Errorf("action %q: this source makes only the Cost Explorer read, and no invoice call", a)
		}
	}
}
