package cost

import (
	"fmt"
	"math/big"
	"slices"
	"strings"
	"time"
)

// CostExplorerRow is one day's cost of one subproduct in one region for one using account, as
// DescribeCustomerOwnCostExplorerSummary returns it.
type CostExplorerRow struct {
	Owner   string // the using account's UIN
	Product string // the product's name, e.g. "Cloud Virtual Machine(CVM)"
	Code    string // the product's code, e.g. "p_cvm"
	// The product's part and where it ran, e.g. "SSD cloud block storage" in region 23, "Asia Pacific (Bangkok)".
	Subproduct, SubproductCode, Region, RegionName string
	Day                                            string // YYYY-MM-DD, Tencent's UTC+8 calendar day
	Cost                                           string // discounted cost, a decimal in the payer's currency
}

// TencentCostExplorerLines maps a month of Cost Explorer rows to FOCUS lines, one per day, product and using
// account. Tencent returns this view to an account whose bill is held by a distributor, where DescribeBillDetail
// has no lines (#29). It carries no currency, so the payer's billing currency must be given; it has no resource,
// region or discount detail, so lines have none.
//
//	FOCUS column        Cost Explorer
//	BillingAccountID    the account Keel files the bill under (KEEL_TENCENT_PAYER_UIN)
//	SubAccountId        the using account (OwnerUin)
//	BillingPeriodStart  the month pulled
//	ChargePeriodStart   the day's date at 00:00 UTC: Keel groups by UTC day and month, and the view is daily
//	ServiceName         the product name, without a trailing "(CVM)"
//	BilledCost          the discounted cost (FeeType totalCost)
//	BillingCurrency     explicitCurrency
//
// A row of zero cost is left out. Assumptions lists what the mapping assumed, for the load's Activity.
func TencentCostExplorerLines(billingAccount string, month time.Time, rows []CostExplorerRow, explicitCurrency string) (BillMonth, error) {
	if explicitCurrency == "" {
		return BillMonth{}, fmt.Errorf("%w: Cost Explorer rows carry no currency; set KEEL_TENCENT_BILL_CURRENCY to the payer's billing currency", ErrBillCurrency)
	}
	currency, err := ParseCurrency(explicitCurrency)
	if err != nil {
		return BillMonth{}, fmt.Errorf("%w: KEEL_TENCENT_BILL_CURRENCY: %v", ErrBillCurrency, err)
	}
	start := monthOf(month)
	var out []Line
	for _, r := range rows {
		if !ValidDecimal(r.Cost) {
			return BillMonth{}, fmt.Errorf("cost explorer %s %s %s: cost %q is not a decimal", r.Owner, r.Code, r.Day, r.Cost)
		}
		if cost, _ := new(big.Rat).SetString(r.Cost); cost.Sign() == 0 {
			continue
		}
		day, err := time.Parse(time.DateOnly, r.Day)
		if err != nil {
			return BillMonth{}, fmt.Errorf("cost explorer %s %s: day %q: %w", r.Owner, r.Code, r.Day, err)
		}
		out = append(out, Line{
			BillingAccountID: billingAccount, SubAccountID: r.Owner,
			BillingPeriodStart: start, BillingPeriodEnd: start.AddDate(0, 1, 0),
			ChargePeriodStart: day, ChargePeriodEnd: day.AddDate(0, 0, 1),
			ChargeCategory: "Usage", ChargeFrequency: "Usage-Based",
			ServiceName: costExplorerService(r.Product), ServiceSubcat: r.Subproduct, RegionID: r.Region,
			BilledCost: r.Cost, BillingCurrency: string(currency),
			Tags: map[string]string{}, Vendor: map[string]string{"x_OwnerAccountID": r.Owner, "x_ProductCode": r.Code, "x_SubProductCode": r.SubproductCode, "x_RegionName": r.RegionName, "x_Source": "cost_explorer"},
		})
	}
	slices.SortFunc(out, func(a, b Line) int {
		return strings.Compare(a.SubAccountID+a.ServiceName+a.ServiceSubcat+a.RegionID+a.ChargePeriodStart.Format(time.DateOnly), b.SubAccountID+b.ServiceName+b.ServiceSubcat+b.RegionID+b.ChargePeriodStart.Format(time.DateOnly))
	})
	if len(out) == 0 {
		return BillMonth{}, nil
	}
	return BillMonth{Lines: out, Assumptions: []string{
		"Cost Explorer (DescribeCustomerOwnCostExplorerSummary), discounted cost (totalCost), by day, subproduct, region and using account",
		"currency " + string(currency) + " from KEEL_TENCENT_BILL_CURRENCY",
		"each day is Tencent's UTC+8 calendar day, stored under that date",
		"no resource or discount detail: the view has none",
	}}, nil
}

// costExplorerService is the product's name without a trailing "(CVM)".
func costExplorerService(name string) string {
	name = strings.TrimSpace(name)
	if i := strings.LastIndexByte(name, '('); i > 0 && strings.HasSuffix(name, ")") {
		return strings.TrimSpace(name[:i])
	}
	return name
}
