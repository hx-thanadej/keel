package api_test

import (
	"fmt"
	"net/http/httptest"
	"net/url"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/api"
	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/authz"
	"github.com/hx-thanadej/keel/internal/catalog"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

// A tenant with more open Findings than any one response can carry (#258). The numbers below are what the
// inbox must say however the list is filtered, sorted or paged; none of them may depend on the size of a page.
const (
	pagedOpen     = 600 // open Findings in the first tenant
	pagedResolved = 40
	pagedOther    = 50 // critical Findings in the second tenant, which the first must never see
)

var (
	pagedSeverities = []string{"critical", "high", "high", "medium", "medium", "medium", "medium", "medium", "low", "low", "low", "low"}
	pagedKinds      = []string{"cost_anomaly", "vulnerability", "idle_resource"}
	slaDays         = map[string]int{"critical": 7, "high": 30, "medium": 90, "low": 180}
)

// pagedRow is what the seed SQL gives Finding i: the oracle the API is compared with, written without the API's query.
type pagedRow struct{ severity, kind string }

func pagedFinding(i int) pagedRow { return pagedRow{pagedSeverities[i%12], pagedKinds[i%3]} }

// pagedOverdue: Finding i was first seen i%40 days before the seed time and is due its SLA after that, so once the
// clock has moved on from the seed it is overdue when its age has reached its severity's SLA.
func pagedOverdue(i int) bool { return i%40 >= slaDays[pagedFinding(i).severity] }

type pagedEnv struct {
	url      string
	tat, oth string
	viewer   client
	otherV   client
}

func pagedSetup(t *testing.T) pagedEnv {
	t.Helper()
	s := storetest.New(t)
	az, _ := authz.New()
	tat, _ := s.CreateTenant(t.Context(), "tat", "TAT", false)
	oth, _ := s.CreateTenant(t.Context(), "other", "Other", false)
	cat := catalog.New(s, az)
	cat.Now = storetest.Clock()
	srv := httptest.NewServer(api.NewRouter(api.Info{}, api.Deps{Auth: headerAuth{}, Catalog: cat, Authz: az}))
	t.Cleanup(srv.Close)
	// last_seen_at varies too, so every term of the sort order, not only the id, decides some pair of rows.
	const open = `INSERT INTO findings (tenant_id, kind, fingerprint, severity, title, first_seen_at, last_seen_at)
		SELECT $1, ($3::text[])[i % 3 + 1], 'f' || i, ($4::text[])[i % 12 + 1], 'Finding ' || i, $2::timestamptz - make_interval(days => i % 40),
			$2::timestamptz - make_interval(mins => i % 11)
		FROM generate_series(1, $5) i`
	if err := s.InTenant(t.Context(), tat, func(tx pgx.Tx) error {
		if _, err := tx.Exec(t.Context(), open, tat, cat.Now(), pagedKinds, pagedSeverities, pagedOpen); err != nil {
			return err
		}
		_, err := tx.Exec(t.Context(), `INSERT INTO findings (tenant_id, kind, fingerprint, severity, status, title, first_seen_at, resolved_at, resolution)
			SELECT $1, 'cost_anomaly', 'r' || i, 'low', 'resolved', 'Old ' || i, $2::timestamptz - interval '1 day', $2, 'done' FROM generate_series(1, $3) i`, tat, cat.Now(), pagedResolved)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InTenant(t.Context(), oth, func(tx pgx.Tx) error {
		_, err := tx.Exec(t.Context(), `INSERT INTO findings (tenant_id, kind, fingerprint, severity, title, first_seen_at)
			SELECT $1, 'vulnerability', 'o' || i, 'critical', 'Theirs ' || i, $2 FROM generate_series(1, $3) i`, oth, cat.Now(), pagedOther)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	as := func(tenant string) client {
		return client{t: t, url: srv.URL}.as(auth.Principal{Subject: "user:v@" + tenant, Kind: auth.KindHuman, TenantID: tenant, Bindings: []auth.Binding{{Role: auth.RoleTenantViewer, TenantID: tenant}}})
	}
	return pagedEnv{url: srv.URL, tat: tat, oth: oth, viewer: as(tat), otherV: as(oth)}
}

func num(t *testing.T, v any) int {
	t.Helper()
	f, ok := v.(float64)
	if !ok {
		t.Fatalf("not a number: %v (%T)", v, v)
	}
	return int(f)
}

func counts(t *testing.T, body map[string]any, facet string) map[string]int {
	t.Helper()
	all, ok := body["counts"].(map[string]any)
	if !ok {
		t.Fatalf("no counts in %v", body)
	}
	m, ok := all[facet].(map[string]any)
	if !ok {
		t.Fatalf("no counts.%s in %v", facet, all)
	}
	out := map[string]int{}
	for k, v := range m {
		out[k] = num(t, v)
	}
	return out
}

func (e pagedEnv) get(t *testing.T, c client, tenant string, q url.Values) map[string]any {
	t.Helper()
	st, body := c.do("GET", "/v1/tenants/"+tenant+"/findings?"+q.Encode(), nil)
	mustStatus(t, st, 200, body)
	return body
}

func ids(t *testing.T, body map[string]any) []string {
	t.Helper()
	var out []string
	for _, it := range items(t, body) {
		out = append(out, it["id"].(string))
	}
	return out
}

// The cap used to hide the truth: 2,000 open Findings showed Medium 0 and Low 0. The totals and the chips' counts
// now come from the database, not from the rows that fit in one response.
func TestFindingsTotalsAreTrueBeyondTheOldCap(t *testing.T) {
	e := pagedSetup(t)
	body := e.get(t, e.viewer, e.tat, url.Values{})
	if n := len(items(t, body)); n != 200 {
		t.Fatalf("an old caller gets %d items, want the first 200", n)
	}
	if got := num(t, body["total"]); got != pagedOpen {
		t.Fatalf("total = %d, want %d: the response must say how many there really are", got, pagedOpen)
	}
	want := map[string]int{}
	wantKind := map[string]int{}
	for i := 1; i <= pagedOpen; i++ {
		want[pagedFinding(i).severity]++
		wantKind[pagedFinding(i).kind]++
	}
	if got := counts(t, body, "severity"); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("severity counts = %v, want %v", got, want)
	}
	if got := counts(t, body, "kind"); fmt.Sprint(got) != fmt.Sprint(wantKind) {
		t.Fatalf("kind counts = %v, want %v", got, wantKind)
	}
	if got := counts(t, body, "status"); got["open"] != pagedOpen || got["resolved"] != pagedResolved {
		t.Fatalf("status counts = %v, want open %d resolved %d", got, pagedOpen, pagedResolved)
	}
	if num(t, body["limit"]) != 200 || num(t, body["offset"]) != 0 {
		t.Fatalf("limit/offset = %v/%v, want 200/0", body["limit"], body["offset"])
	}
}

// Each filter narrows the rows and the total, and each chip count ignores only its own filter, so the chips add up
// to what the other filters leave and a filter never hides the counts of the choices next to it.
func TestFindingsFiltersNarrowRowsAndLeaveTheChipsTrue(t *testing.T) {
	e := pagedSetup(t)
	var medium, vuln, mediumVuln, overdue, overdueHigh int
	var sevOfVuln, sevOfOverdue = map[string]int{}, map[string]int{}
	for i := 1; i <= pagedOpen; i++ {
		f := pagedFinding(i)
		if f.severity == "medium" {
			medium++
		}
		if f.kind == "vulnerability" {
			vuln++
			sevOfVuln[f.severity]++
			if f.severity == "medium" {
				mediumVuln++
			}
		}
		if pagedOverdue(i) {
			overdue++
			sevOfOverdue[f.severity]++
			if f.severity == "high" {
				overdueHigh++
			}
		}
	}
	if overdue == 0 || overdueHigh == 0 {
		t.Fatal("seed has nothing overdue to test")
	}
	cases := []struct {
		name      string
		q         url.Values
		total     int
		sevCounts map[string]int // nil: the whole open set
		each      func(map[string]any) bool
	}{
		{"severity", url.Values{"severity": {"medium"}}, medium, nil, func(f map[string]any) bool { return f["severity"] == "medium" }},
		{"kind", url.Values{"kind": {"vulnerability"}}, vuln, sevOfVuln, func(f map[string]any) bool { return f["kind"] == "vulnerability" }},
		{"severity and kind", url.Values{"severity": {"medium"}, "kind": {"vulnerability"}}, mediumVuln, sevOfVuln, func(f map[string]any) bool { return f["severity"] == "medium" && f["kind"] == "vulnerability" }},
		{"overdue", url.Values{"overdue": {"true"}}, overdue, sevOfOverdue, func(f map[string]any) bool { return f["overdue_at"] != nil || f["due_at"] != nil }},
		{"overdue high", url.Values{"overdue": {"true"}, "severity": {"high"}}, overdueHigh, sevOfOverdue, func(f map[string]any) bool { return f["severity"] == "high" }},
		{"resolved", url.Values{"status": {"resolved"}}, pagedResolved, map[string]int{"low": pagedResolved}, func(f map[string]any) bool { return f["status"] == "resolved" }},
		{"all statuses", url.Values{"status": {"all"}}, pagedOpen + pagedResolved, nil, func(map[string]any) bool { return true }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			c.q.Set("limit", "200")
			body := e.get(t, e.viewer, e.tat, c.q)
			if got := num(t, body["total"]); got != c.total {
				t.Fatalf("total = %d, want %d", got, c.total)
			}
			rows := items(t, body)
			if len(rows) != min(c.total, 200) {
				t.Fatalf("%d rows, want %d", len(rows), min(c.total, 200))
			}
			for _, r := range rows {
				if !c.each(r) {
					t.Fatalf("a row that the filter should have dropped: %v", r)
				}
			}
			if c.sevCounts != nil {
				got := counts(t, body, "severity")
				for _, s := range []string{"critical", "high", "medium", "low"} {
					if got[s] != c.sevCounts[s] {
						t.Fatalf("severity counts = %v, want %v (they ignore only the severity filter)", got, c.sevCounts)
					}
				}
			}
		})
	}
}

// Every sort is a total order: equal rows tie-break on the id, so a page never repeats or skips a Finding however
// small the pages are, and a repeat request returns the same order.
func TestFindingsSortsAndPagesLeaveNoDuplicatesOrGaps(t *testing.T) {
	e := pagedSetup(t)
	rank := map[string]int{"critical": 0, "high": 1, "medium": 2, "low": 3}
	for _, sort := range []string{"", "severity", "age", "due"} {
		t.Run("sort="+sort, func(t *testing.T) {
			walk := func(size int) []string {
				var all []string
				for off := 0; ; off += size {
					q := url.Values{"limit": {fmt.Sprint(size)}, "offset": {fmt.Sprint(off)}}
					if sort != "" {
						q.Set("sort", sort)
					}
					body := e.get(t, e.viewer, e.tat, q)
					got := ids(t, body)
					if len(got) == 0 {
						return all
					}
					if len(got) > size {
						t.Fatalf("page of %d rows for limit %d", len(got), size)
					}
					all = append(all, got...)
				}
			}
			a := walk(37)
			if len(a) != pagedOpen {
				t.Fatalf("walked %d rows, want %d", len(a), pagedOpen)
			}
			seen := map[string]bool{}
			for _, id := range a {
				if seen[id] {
					t.Fatalf("%s appears on two pages", id)
				}
				seen[id] = true
			}
			if b := walk(200); !slices.Equal(a, b) {
				t.Fatal("pages of 37 and pages of 200 list the rows in a different order")
			}
			if c := walk(37); !slices.Equal(a, c) {
				t.Fatal("a repeat walk lists the rows in a different order")
			}
			// The order itself.
			q := url.Values{"limit": {"200"}}
			if sort != "" {
				q.Set("sort", sort)
			}
			rows := items(t, e.get(t, e.viewer, e.tat, q))
			for i := 1; i < len(rows); i++ {
				p, n := rows[i-1], rows[i]
				switch sort {
				case "severity":
					if rank[p["severity"].(string)] > rank[n["severity"].(string)] {
						t.Fatalf("severity sort out of order at %d: %v then %v", i, p["severity"], n["severity"])
					}
				case "age":
					if p["first_seen_at"].(string) > n["first_seen_at"].(string) {
						t.Fatalf("age sort out of order at %d: %v then %v", i, p["first_seen_at"], n["first_seen_at"])
					}
				case "due":
					if p["due_at"].(string) > n["due_at"].(string) {
						t.Fatalf("due sort out of order at %d", i)
					}
				}
			}
		})
	}
}

// A page past the end is empty, and the totals still say what there is.
func TestFindingsPageBeyondTheEndStillCounts(t *testing.T) {
	e := pagedSetup(t)
	body := e.get(t, e.viewer, e.tat, url.Values{"limit": {"20"}, "offset": {"5000"}})
	if n := len(items(t, body)); n != 0 {
		t.Fatalf("%d rows past the end", n)
	}
	if got := num(t, body["total"]); got != pagedOpen {
		t.Fatalf("total = %d, want %d", got, pagedOpen)
	}
}

// Nothing here widens what a caller may see: counts and totals are per Tenant, and a viewer of one Tenant still
// cannot read another's inbox.
func TestFindingsPagingKeepsTenantsApart(t *testing.T) {
	e := pagedSetup(t)
	mine := e.get(t, e.viewer, e.tat, url.Values{"limit": {"200"}})
	theirs := e.get(t, e.otherV, e.oth, url.Values{"limit": {"200"}})
	if got := num(t, theirs["total"]); got != pagedOther {
		t.Fatalf("other tenant total = %d, want %d", got, pagedOther)
	}
	if got := counts(t, theirs, "severity"); got["critical"] != pagedOther || got["high"] != 0 {
		t.Fatalf("other tenant severity counts = %v", got)
	}
	wantCritical := 0
	for i := 1; i <= pagedOpen; i++ {
		if pagedFinding(i).severity == "critical" {
			wantCritical++
		}
	}
	if got := counts(t, mine, "severity"); got["critical"] != wantCritical || num(t, mine["total"]) != pagedOpen {
		t.Fatalf("tenant counts leaked: %v", got)
	}
	their := map[string]bool{}
	for _, id := range ids(t, theirs) {
		their[id] = true
	}
	for _, id := range ids(t, mine) {
		if their[id] {
			t.Fatalf("%s is in both tenants' inboxes", id)
		}
	}
	st, body := e.viewer.do("GET", "/v1/tenants/"+e.oth+"/findings?limit=20", nil)
	mustStatus(t, st, 403, body)
}

// A caller that sends no paging parameters is served as before: open Findings, most urgent first (overdue, then
// severity, then due date), up to 200 of them, with the new totals as extra fields.
func TestFindingsOldCallersKeepTheirOrder(t *testing.T) {
	e := pagedSetup(t)
	body := e.get(t, e.viewer, e.tat, url.Values{})
	rows := items(t, body)
	rank := map[string]int{"critical": 0, "high": 1, "medium": 2, "low": 3}
	late := func(r map[string]any) bool { return r["due_at"].(string) < "2031-01-01T12:00:00Z" }
	for i := 1; i < len(rows); i++ {
		p, n := rows[i-1], rows[i]
		if !late(p) && late(n) {
			t.Fatalf("an overdue Finding after one that is not, at %d", i)
		}
		if late(p) == late(n) && rank[p["severity"].(string)] > rank[n["severity"].(string)] {
			t.Fatalf("severity out of order at %d", i)
		}
		if p["status"] != "open" {
			t.Fatalf("old callers get open Findings, got %v", p["status"])
		}
	}
}

func TestFindingsRejectsBadPagingParameters(t *testing.T) {
	e := pagedSetup(t)
	for _, q := range []string{"limit=0", "limit=-1", "limit=abc", "offset=-1", "offset=x", "severity=urgent", "sort=random"} {
		st, body := e.viewer.do("GET", "/v1/tenants/"+e.tat+"/findings?"+q, nil)
		if st != 400 {
			t.Errorf("%s: status %d, want 400; %v", q, st, body)
		}
	}
	body := e.get(t, e.viewer, e.tat, url.Values{"limit": {"100000"}})
	if num(t, body["limit"]) != 200 || len(items(t, body)) != 200 {
		t.Fatalf("limit above the maximum is served as the maximum: %v rows, limit %v", len(items(t, body)), body["limit"])
	}
}

// Pages past the middle of a list are read from its far end (#267). A filtered list has a different middle, so
// the same list read in one page and in many small ones must still agree, for every sort.
func TestFindingsFilteredListsReadTheSameFromBothEnds(t *testing.T) {
	e := pagedSetup(t)
	for _, filter := range []url.Values{{"kind": {"vulnerability"}}, {"severity": {"medium"}, "overdue": {"true"}}, {"status": {"all"}, "kind": {"idle_resource"}}} {
		for _, sort := range []string{"", "severity", "age", "due"} {
			q := func(size, off int) url.Values {
				v := url.Values{"limit": {fmt.Sprint(size)}, "offset": {fmt.Sprint(off)}}
				for k, vs := range filter {
					v[k] = vs
				}
				if sort != "" {
					v.Set("sort", sort)
				}
				return v
			}
			whole := ids(t, e.get(t, e.viewer, e.tat, q(200, 0)))
			total := num(t, e.get(t, e.viewer, e.tat, q(1, 0))["total"])
			if total > 200 {
				t.Fatalf("filter %v has %d rows; the test needs one page to hold them", filter, total)
			}
			var pieces []string
			for off := 0; off < total; off += 7 {
				pieces = append(pieces, ids(t, e.get(t, e.viewer, e.tat, q(7, off)))...)
			}
			if !slices.Equal(whole, pieces) {
				t.Errorf("filter %v sort %q: pages of 7 differ from the whole list", filter, sort)
			}
		}
	}
}
