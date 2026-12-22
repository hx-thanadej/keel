package tencent

import (
	"context"
	"encoding/json"
	"fmt"
	"math/big"
	"time"

	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
	tchttp "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common/http"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common/profile"

	"github.com/hx-thanadej/keel/internal/cost"
)

// DescribeCustomerOwnCostExplorerSummary limits (Tencent's partner management service): 20 requests a second, at
// most 200 rows a page, a month of days per request.
const (
	costExplorerPage     = 200
	costExplorerInterval = 100 * time.Millisecond
	costExplorerMaxPages = 50
)

var beijing = time.FixedZone("UTC+8", 8*3600)

// CostExplorer pulls a month of the cost an account's Cost Explorer shows, per day, product and using account, as
// cost.CostExplorerRow lines (cost.TencentCostExplorerLines). It is the source for an account whose bill is held by
// a distributor: DescribeBillDetail returns no lines for it, and this view still has the spend (#29).
//
// The API filters by product, subproduct and region but not by using account. A month is one call for the using
// accounts' totals; one for the products and one per product for its subproducts; one for the regions and one per
// region for the subproducts that ran there; and one per region and subproduct that groups it by using account and
// day. Each product's subproducts must add up to the product, and the lines to each account's total, or the month
// fails: never a partial month, and a filter the service ignored shows as sums that do not add up.
type CostExplorer struct {
	Region   string
	Creds    common.Provider
	Endpoint string // scheme://host, for tests
	Backoff  profile.DurationFunc
	// Currency is KEEL_TENCENT_BILL_CURRENCY, which the view needs: it carries none.
	Currency string
	Now      func() time.Time
}

type ceResponse struct {
	Response struct {
		Detail []struct {
			Name, Code, SumCost string
			ItemDetail          []struct{ Period, Cost string }
		}
		TotalDetail struct{ TotalCount int64 }
		Error       *struct{ Code, Message string }
	}
}

// MonthLines implements cost.BillDetails. payer is the account Keel files the bill under.
func (d *CostExplorer) MonthLines(ctx context.Context, payer string, month time.Time) (cost.BillMonth, error) {
	now := time.Now
	if d.Now != nil {
		now = d.Now
	}
	start := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, beijing)
	end := start.AddDate(0, 1, 0).Add(-time.Second)
	if today := now().In(beijing); today.Before(end) {
		if today.Before(start) {
			return cost.BillMonth{}, nil
		}
		end = time.Date(today.Year(), today.Month(), today.Day(), 23, 59, 59, 0, beijing)
	}
	cred, err := d.Creds.GetCredential()
	if err != nil {
		return cost.BillMonth{}, fmt.Errorf("tencent credentials: %w", err)
	}
	cpf := clientProfile(d.Endpoint)
	cpf.RateLimitExceededMaxRetries = 5
	cpf.RateLimitExceededRetryDuration = d.Backoff
	if d.Backoff == nil {
		cpf.RateLimitExceededRetryDuration = profile.ExponentialBackoff
	}
	client, err := guard(common.NewCommonClient(cred, d.Region, cpf), nil)
	if err != nil {
		return cost.BillMonth{}, err
	}
	const layout = "2006-01-02 15:04:05"
	calls := 0
	pull := func(dimension, period string, filter map[string]any) ([]ceDetail, error) {
		var all []ceDetail
		for page := 1; page <= costExplorerMaxPages; page++ {
			if calls++; calls > 1 {
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(costExplorerInterval):
				}
			}
			p := map[string]any{"Dimension": dimension, "FeeType": "totalCost", "BillType": 1, "PeriodType": period,
				"StartTime": start.Format(layout), "EndTime": end.Format(layout), "Page": page, "PageSize": costExplorerPage}
			if filter != nil {
				p["Filter"] = filter
			}
			rows, err := d.call(ctx, client, p)
			if err != nil {
				return nil, fmt.Errorf("cost explorer %s by %s: %w", start.Format("2006-01"), dimension, err)
			}
			all = append(all, rows...)
			if len(rows) < costExplorerPage {
				return all, nil
			}
		}
		return nil, fmt.Errorf("cost explorer %s by %s: more than %d pages", start.Format("2006-01"), dimension, costExplorerMaxPages)
	}

	totals, err := pull("OwnerUin", "month", nil)
	if err != nil {
		return cost.BillMonth{}, err
	}
	products, err := pull("Business", "month", nil)
	if err != nil {
		return cost.BillMonth{}, err
	}
	// Which product each subproduct belongs to. The service calls a subproduct "Product".
	productOf := map[string]ceDetail{}
	for _, p := range products {
		subs, err := pull("Product", "month", map[string]any{"BusinessIn": []string{p.Code}})
		if err != nil {
			return cost.BillMonth{}, err
		}
		if err := addsUp(subs, p); err != nil {
			return cost.BillMonth{}, err
		}
		for _, sub := range subs {
			productOf[sub.Code] = p
		}
	}
	regions, err := pull("Region", "month", nil)
	if err != nil {
		return cost.BillMonth{}, err
	}
	var rows []cost.CostExplorerRow
	for _, region := range regions {
		subs, err := pull("Product", "month", map[string]any{"RegionIn": []string{region.Code}})
		if err != nil {
			return cost.BillMonth{}, err
		}
		for _, sub := range subs {
			byOwner, err := pull("OwnerUin", "day", map[string]any{"RegionIn": []string{region.Code}, "ProductIn": []string{sub.Code}})
			if err != nil {
				return cost.BillMonth{}, err
			}
			product, known := productOf[sub.Code]
			if !known {
				product = sub
			}
			for _, o := range byOwner {
				for _, it := range o.ItemDetail {
					if len(it.Period) < 10 {
						return cost.BillMonth{}, fmt.Errorf("cost explorer: period %q of %s %s is not a day", it.Period, o.Code, sub.Code)
					}
					rows = append(rows, cost.CostExplorerRow{Owner: o.Code, Product: product.Name, Code: product.Code, Subproduct: sub.Name, SubproductCode: sub.Code,
						Region: region.Code, RegionName: region.Name, Day: it.Period[:10], Cost: it.Cost})
				}
			}
		}
	}
	if err := reconcileCostExplorer(totals, rows); err != nil {
		return cost.BillMonth{}, err
	}
	return cost.TencentCostExplorerLines(payer, month, rows, d.Currency)
}

// addsUp fails unless a product's subproducts add up to it, to within a cent.
func addsUp(subs []ceDetail, product ceDetail) error {
	sum := new(big.Rat)
	for _, s := range subs {
		v, ok := new(big.Rat).SetString(s.SumCost)
		if !ok {
			return fmt.Errorf("cost explorer: total %q of %s is not a number", s.SumCost, s.Code)
		}
		sum.Add(sum, v)
	}
	want, ok := new(big.Rat).SetString(product.SumCost)
	if !ok {
		return fmt.Errorf("cost explorer: total %q of %s is not a number", product.SumCost, product.Code)
	}
	if new(big.Rat).Abs(new(big.Rat).Sub(sum, want)).Cmp(big.NewRat(1, 100)) > 0 {
		return fmt.Errorf("cost explorer: the subproducts of %s add up to %s but the product's total is %s", product.Code, sum.FloatString(4), want.FloatString(4))
	}
	return nil
}

type ceDetail = struct {
	Name, Code, SumCost string
	ItemDetail          []struct{ Period, Cost string }
}

// reconcileCostExplorer fails unless the rows add up, for every using account, to the total the API gave for it. The
// view rounds nothing, so the sums agree to well under a cent; a missing product or page does not.
func reconcileCostExplorer(totals []ceDetail, rows []cost.CostExplorerRow) error {
	got := map[string]*big.Rat{}
	for _, r := range rows {
		c, ok := new(big.Rat).SetString(r.Cost)
		if !ok {
			return fmt.Errorf("cost explorer: cost %q of %s %s is not a number", r.Cost, r.Owner, r.Code)
		}
		if got[r.Owner] == nil {
			got[r.Owner] = new(big.Rat)
		}
		got[r.Owner].Add(got[r.Owner], c)
	}
	tolerance := big.NewRat(1, 100)
	seen := map[string]bool{}
	for _, t := range totals {
		want, ok := new(big.Rat).SetString(t.SumCost)
		if !ok {
			return fmt.Errorf("cost explorer: total %q of %s is not a number", t.SumCost, t.Code)
		}
		seen[t.Code] = true
		sum := got[t.Code]
		if sum == nil {
			sum = new(big.Rat)
		}
		if new(big.Rat).Abs(new(big.Rat).Sub(sum, want)).Cmp(tolerance) > 0 {
			return fmt.Errorf("cost explorer: the lines of account %s add up to %s but its total is %s; the month is incomplete", t.Code, sum.FloatString(4), want.FloatString(4))
		}
	}
	for owner := range got {
		if !seen[owner] {
			return fmt.Errorf("cost explorer: account %s has cost by product but no total", owner)
		}
	}
	return nil
}

func (d *CostExplorer) call(ctx context.Context, c *common.Client, params map[string]any) ([]ceDetail, error) {
	req := tchttp.NewCommonRequest("intlpartnersmgt", "2022-09-28", "DescribeCustomerOwnCostExplorerSummary")
	if err := req.SetActionParameters(params); err != nil {
		return nil, err
	}
	resp := tchttp.NewCommonResponse()
	if err := c.Send(req, resp); err != nil {
		return nil, err
	}
	var out ceResponse
	if err := json.Unmarshal(resp.GetBody(), &out); err != nil {
		return nil, fmt.Errorf("unreadable reply: %w", err)
	}
	if e := out.Response.Error; e != nil {
		return nil, fmt.Errorf("%s: %s", e.Code, e.Message)
	}
	return out.Response.Detail, nil
}
