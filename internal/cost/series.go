package cost

import (
	"context"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// SeriesTop is how many categories a Series names; the rest are folded into one "Other" item.
const SeriesTop = 10

// SeriesBy are the categories a Series can be split by. "none" is one item for all spend.
var SeriesBy = map[string]struct{ key, name string }{
	"none":        {"''", "''"},
	"service":     {"f.service_name", "''"},
	"subproduct":  {"coalesce(nullif(f.service_subcategory, ''), '(not reported)')", "''"},
	"region":      {"coalesce(nullif(f.region_id, ''), '(not reported)')", "coalesce(f.vendor->>'x_RegionName', '')"},
	"resource":    {"coalesce(nullif(f.resource_id, ''), '(no resource id)')", "''"},
	"account":     {"f.sub_account_id", "coalesce(a.name, '')"},
	"project":     {"coalesce(f.project_id::text, '')", "coalesce(p.slug, 'Unallocated')"},
	"environment": {"coalesce(f.environment_id::text, '')", "coalesce(p.slug || ' · ' || e.name, p.slug, 'Unallocated')"},
	"provider":    {"f.provider", "''"},
}

// Series is billed spend per period and category, in the Tenant's currency, as a cost explorer shows it. Every
// figure is summed exactly and rounded once, so a total matches the provider's own and not the sum of rounded cells.
type Series struct {
	MissingFX bool         `json:"missing_fx"` // some spend had no exchange rate and is not in the figures
	Currency  string       `json:"currency"`
	Periods   []string     `json:"periods"` // YYYY-MM-DD, or YYYY-MM for months, oldest first, gaps included
	Items     []SeriesItem `json:"items"`   // largest first; "Other" last
	Totals    []string     `json:"totals"`  // per period, all categories
	Total     string       `json:"total"`
}

// SeriesItem is one category's spend.
type SeriesItem struct {
	Key    string   `json:"key"`
	Name   string   `json:"name,omitempty"`
	Other  bool     `json:"other,omitempty"` // the categories past the top ten, together
	Values []string `json:"values"`          // one per period
	Total  string   `json:"total"`
}

// periods lists the day or month labels in [from, to).
func periods(from, to time.Time, byMonth bool) []string {
	var out []string
	if byMonth {
		for m := monthOf(from); m.Before(to); m = m.AddDate(0, 1, 0) {
			out = append(out, m.Format("2006-01"))
		}
		return out
	}
	for d := from; d.Before(to); d = d.AddDate(0, 0, 1) {
		out = append(out, d.Format(time.DateOnly))
	}
	return out
}

// Series splits the spend of [f.From, f.To) by day or month and by a category in SeriesBy.
func (q Queries) Series(ctx context.Context, tenantID string, f DailyFilter, byMonth bool, by string) (Series, error) {
	category, ok := SeriesBy[by]
	if !ok {
		return Series{}, fmt.Errorf("unknown category %q", by)
	}
	unit, layout := "day", "YYYY-MM-DD"
	if byMonth {
		unit, layout = "month", "YYYY-MM"
	}
	out := Series{Periods: periods(f.From, f.To, byMonth), Items: []SeriesItem{}}
	at := map[string]int{}
	for i, p := range out.Periods {
		at[p] = i
	}
	type sums struct {
		name   string
		values []*big.Rat
		total  *big.Rat
	}
	newSums := func(name string) *sums {
		s := &sums{name: name, values: make([]*big.Rat, len(out.Periods)), total: new(big.Rat)}
		for i := range s.values {
			s.values[i] = new(big.Rat)
		}
		return s
	}
	items := map[string]*sums{}
	all := newSums("")
	err := q.Store.InTenant(ctx, tenantID, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT currency FROM tenants WHERE id = current_tenant_id()`).Scan(&out.Currency); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `
			SELECT to_char(date_trunc('`+unit+`', x.d), '`+layout+`'), x.k, max(x.n), sum(fx_convert(x.billed, x.cur, $6, x.d))::text
			FROM (SELECT (f.charge_period_start AT TIME ZONE 'UTC')::date AS d, `+category.key+` AS k, max(`+category.name+`) AS n,
			             f.billing_currency AS cur, sum(f.billed_cost) AS billed
			      FROM cost_facts f
			      LEFT JOIN projects p ON p.id = f.project_id
			      LEFT JOIN environments e ON e.id = f.environment_id
			      LEFT JOIN cloud_accounts a ON a.id = f.cloud_account_id
			      WHERE f.current AND f.charge_period_start >= $1 AND f.charge_period_start < $2
			        AND ($3 = '' OR f.project_id::text = $3) AND ($4 = '' OR f.environment_id::text = $4)
			        AND ($5 = '' OR f.sub_account_id = $5)
			      GROUP BY 1, 2, 4) x
			GROUP BY 1, 2`, f.From, f.To, f.ProjectID, f.EnvironmentID, f.Account, out.Currency)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var period, key, name string
			var amount *string // null: no exchange rate for that day
			if err := rows.Scan(&period, &key, &name, &amount); err != nil {
				return err
			}
			i, inRange := at[period]
			if amount == nil && inRange {
				out.MissingFX = true
			}
			if amount == nil || !inRange {
				continue
			}
			v, ok := new(big.Rat).SetString(*amount)
			if !ok {
				return fmt.Errorf("series: amount %q", *amount)
			}
			if items[key] == nil {
				items[key] = newSums(name)
			}
			for _, s := range []*sums{items[key], all} {
				s.values[i].Add(s.values[i], v)
				s.total.Add(s.total, v)
			}
		}
		return rows.Err()
	})
	if err != nil {
		return Series{}, err
	}

	keys := make([]string, 0, len(items))
	for k := range items {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int {
		if c := items[b].total.Cmp(items[a].total); c != 0 {
			return c
		}
		return strings.Compare(a, b)
	})
	money := func(v []*big.Rat) []string {
		s := make([]string, len(v))
		for i := range v {
			s[i] = v[i].FloatString(2)
		}
		return s
	}
	var other *sums
	for n, k := range keys {
		s := items[k]
		if n < SeriesTop {
			out.Items = append(out.Items, SeriesItem{Key: k, Name: s.name, Values: money(s.values), Total: s.total.FloatString(2)})
			continue
		}
		if other == nil {
			other = newSums("Other")
		}
		for i := range s.values {
			other.values[i].Add(other.values[i], s.values[i])
		}
		other.total.Add(other.total, s.total)
	}
	if other != nil {
		out.Items = append(out.Items, SeriesItem{Name: "Other", Other: true, Values: money(other.values), Total: other.total.FloatString(2)})
	}
	out.Totals, out.Total = money(all.values), all.total.FloatString(2)
	return out, nil
}
