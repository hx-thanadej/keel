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
	"github.com/hx-thanadej/keel/internal/promotion"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

// Delivery of a tenant with more Releases and Promotions than one response carries (#258): the totals the portal
// prints, and the Service and version of every Promotion, must not depend on what fits in the newest 200.
const (
	relBusy   = 250 // Releases of the busy Service
	relMid    = 40
	relOld    = 1 // one Release, older than 200 newer ones
	relOther  = 7
	promoPend = 16 // 10 on the busy Service, 5 on the middle one, 1 on the old one
	promoDone = 200
	promoDeny = 13
)

type deliveryEnv struct {
	tat, oth       string
	busy, mid, old string
	viewer, otherV client
}

// newID is a fresh uuid, for Services that exist only as the id Releases point at.
func newID(t *testing.T, s *store.Store) string {
	t.Helper()
	var id string
	if err := storetest.Superuser(t, s).QueryRow(t.Context(), `SELECT uuidv7()::text`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func deliverySetup(t *testing.T) deliveryEnv {
	t.Helper()
	s := storetest.New(t)
	az, _ := authz.New()
	home, _ := s.CreateTenant(t.Context(), "harmonyx", "HarmonyX", true)
	promo, err := promotion.New(promotion.Service{Store: s})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(api.NewRouter(api.Info{}, api.Deps{Auth: headerAuth{}, Catalog: catalog.New(s, az), Promotion: &api.PromotionDeps{Authz: az, Service: promo}}))
	t.Cleanup(srv.Close)
	cl := client{t: t, url: srv.URL}
	admin := cl.as(homeAdmin(home))
	tenant := func(slug string) (id, env string) {
		_, body := admin.do("POST", "/v1/tenants", map[string]any{"slug": slug, "name": slug})
		id = body["id"].(string)
		in := cl.as(homeAdmin(home, auth.Binding{Role: auth.RolePlatformAdmin, TenantID: id}))
		_, body = in.do("POST", "/v1/tenants/"+id+"/teams", map[string]any{"slug": "crm", "name": "CRM"})
		team := body["id"].(string)
		_, body = in.do("POST", "/v1/tenants/"+id+"/projects", map[string]any{"team_id": team, "slug": slug + "-crm", "name": "CRM"})
		project := body["id"].(string)
		_, body = in.do("POST", "/v1/tenants/"+id+"/projects/"+project+"/environments", map[string]any{"name": "prod"})
		return id, body["id"].(string)
	}
	e := deliveryEnv{busy: newID(t, s), mid: newID(t, s), old: newID(t, s)}
	var tatEnv, othEnv string
	e.tat, tatEnv = tenant("tat")
	e.oth, othEnv = tenant("other")
	base := storetest.Epoch
	rel := `INSERT INTO releases (tenant_id, service_id, version, images, created_by, created_at)
		SELECT $1, $2, 'v' || i, '[]', 'ci', $3::timestamptz - make_interval(mins => (i * $5)::int) FROM generate_series(1, $4) i`
	// promote gives the Releases numbered from..to of a Service (newest is 1) a Promotion in state; every 5th shares a timestamp.
	promoteSQL := `INSERT INTO promotions (tenant_id, release_id, environment_id, state, requested_by, requested_at)
		SELECT $1, r.id, $2, $4, 'user:e', $5::timestamptz - make_interval(mins => (r.n / 5)::int)
		FROM (SELECT id, row_number() OVER (ORDER BY created_at DESC) n FROM releases WHERE service_id = $3) r WHERE r.n BETWEEN $6 AND $7`
	if err := s.InTenant(t.Context(), e.tat, func(tx pgx.Tx) error {
		for _, r := range []struct {
			svc string
			n   int
			gap int
		}{{e.busy, relBusy, 1}, {e.mid, relMid, 3}, {e.old, relOld, 24 * 60 * 30}} {
			if _, err := tx.Exec(t.Context(), rel, e.tat, r.svc, base, r.n, r.gap); err != nil {
				return err
			}
		}
		for _, p := range []struct {
			svc, state string
			from, to   int
		}{{e.busy, "pending_approval", 1, 10}, {e.busy, "deployed", 11, 10 + promoDone}, {e.mid, "pending_approval", 1, 5}, {e.mid, "denied", 6, 5 + promoDeny}, {e.old, "pending_approval", 1, 1}} {
			if _, err := tx.Exec(t.Context(), promoteSQL, e.tat, tatEnv, p.svc, p.state, base, p.from, p.to); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InTenant(t.Context(), e.oth, func(tx pgx.Tx) error {
		svc := newID(t, s)
		if _, err := tx.Exec(t.Context(), rel, e.oth, svc, base, relOther, 1); err != nil {
			return err
		}
		_, err := tx.Exec(t.Context(), promoteSQL, e.oth, othEnv, svc, "pending_approval", base, 1, 1)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	as := func(tenant string) client {
		return cl.as(auth.Principal{Subject: "user:v@" + tenant, Kind: auth.KindHuman, TenantID: tenant, Bindings: []auth.Binding{{Role: auth.RoleTenantViewer, TenantID: tenant}}})
	}
	e.viewer, e.otherV = as(e.tat), as(e.oth)
	return e
}

func (e deliveryEnv) get(t *testing.T, c client, tenant, path string, q url.Values) map[string]any {
	t.Helper()
	st, body := c.do("GET", "/v1/tenants/"+tenant+"/"+path+"?"+q.Encode(), nil)
	mustStatus(t, st, 200, body)
	return body
}

func intMap(t *testing.T, v any) map[string]int {
	t.Helper()
	m, ok := v.(map[string]any)
	if !ok {
		t.Fatalf("not an object: %v", v)
	}
	out := map[string]int{}
	for k, n := range m {
		out[k] = num(t, n)
	}
	return out
}

// 291 Releases used to read "200 releases", and a busy Service's group head said "8 releases" for 14.
func TestReleasesTotalsAreTrueBeyondTheOldCap(t *testing.T) {
	e := deliverySetup(t)
	body := e.get(t, e.viewer, e.tat, "releases", url.Values{})
	if n := len(items(t, body)); n != 200 {
		t.Fatalf("an old caller gets %d releases, want the newest 200", n)
	}
	if got := num(t, body["total"]); got != relBusy+relMid+relOld {
		t.Fatalf("total = %d, want %d", got, relBusy+relMid+relOld)
	}
	want := map[string]int{e.busy: relBusy, e.mid: relMid, e.old: relOld}
	if got := intMap(t, body["by_service"]); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("by_service = %v, want %v", got, want)
	}
	body = e.get(t, e.viewer, e.tat, "releases", url.Values{"service": {e.mid}})
	if got := num(t, body["total"]); got != relMid {
		t.Fatalf("one service: total = %d, want %d", got, relMid)
	}
	if got := intMap(t, body["by_service"]); len(got) != 1 || got[e.mid] != relMid {
		t.Fatalf("one service: by_service = %v", got)
	}
}

// The newest Release of every Service is on offer however many newer ones other Services have, so no Service
// disappears from Delivery because the newest 200 Releases belong to someone else.
func TestReleasesLatestPerServiceIncludesAServiceWhoseLatestIsOld(t *testing.T) {
	e := deliverySetup(t)
	body := e.get(t, e.viewer, e.tat, "releases", url.Values{"latest": {"service"}})
	rows := items(t, body)
	if len(rows) != 3 {
		t.Fatalf("%d rows, want one per service", len(rows))
	}
	got := map[string]string{}
	for _, r := range rows {
		got[r["service_id"].(string)] = r["version"].(string)
	}
	if got[e.busy] != "v1" || got[e.mid] != "v1" || got[e.old] != "v1" {
		t.Fatalf("latest versions %v, want each service's newest (v1)", got)
	}
	if rows[0]["created_at"].(string) < rows[1]["created_at"].(string) || rows[1]["created_at"].(string) < rows[2]["created_at"].(string) {
		t.Fatal("latest releases are not newest first")
	}
	if got := num(t, body["total"]); got != relBusy+relMid+relOld {
		t.Fatalf("total = %d: it still counts every release, not the rows returned", got)
	}
}

// Older releases of one Service load on demand, a page at a time, with nothing repeated or missing.
func TestReleasesPageWithoutDuplicatesOrGaps(t *testing.T) {
	e := deliverySetup(t)
	for _, q := range []url.Values{{}, {"service": {e.busy}}} {
		walk := func(size int) []string {
			var all []string
			for off := 0; ; off += size {
				q := url.Values{"limit": {fmt.Sprint(size)}, "offset": {fmt.Sprint(off)}, "service": q["service"]}
				if len(q["service"]) == 0 || q["service"][0] == "" {
					q.Del("service")
				}
				got := ids(t, e.get(t, e.viewer, e.tat, "releases", q))
				if len(got) > size {
					t.Fatalf("page of %d rows for limit %d", len(got), size)
				}
				if len(got) == 0 {
					return all
				}
				all = append(all, got...)
			}
		}
		a := walk(37)
		want := relBusy + relMid + relOld
		if len(q["service"]) > 0 {
			want = relBusy
		}
		if len(a) != want {
			t.Fatalf("walked %d releases, want %d", len(a), want)
		}
		seen := map[string]bool{}
		for _, id := range a {
			if seen[id] {
				t.Fatalf("%s on two pages", id)
			}
			seen[id] = true
		}
		if b := walk(200); !slices.Equal(a, b) {
			t.Fatal("pages of 37 and of 200 differ in order")
		}
	}
	rows := items(t, e.get(t, e.viewer, e.tat, "releases", url.Values{"limit": {"200"}}))
	for i := 1; i < len(rows); i++ {
		if rows[i-1]["created_at"].(string) < rows[i]["created_at"].(string) {
			t.Fatalf("not newest first at %d", i)
		}
	}
}

func TestReleasesStayWithinTheTenantAndRejectBadParameters(t *testing.T) {
	e := deliverySetup(t)
	theirs := e.get(t, e.otherV, e.oth, "releases", url.Values{})
	if num(t, theirs["total"]) != relOther || len(items(t, theirs)) != relOther {
		t.Fatalf("other tenant: total %v rows %d", theirs["total"], len(items(t, theirs)))
	}
	mine := map[string]bool{}
	for _, id := range ids(t, e.get(t, e.viewer, e.tat, "releases", url.Values{"limit": {"200"}})) {
		mine[id] = true
	}
	for _, id := range ids(t, theirs) {
		if mine[id] {
			t.Fatalf("%s is in both tenants", id)
		}
	}
	st, body := e.viewer.do("GET", "/v1/tenants/"+e.oth+"/releases", nil)
	mustStatus(t, st, 403, body)
	for _, q := range []string{"limit=0", "limit=x", "offset=-1", "latest=everything", "service=nope"} {
		if st, body := e.viewer.do("GET", "/v1/tenants/"+e.tat+"/releases?"+q, nil); st != 400 {
			t.Errorf("%s: status %d, want 400; %v", q, st, body)
		}
	}
}

func TestPromotionsTotalsAndStateCountsAreTrue(t *testing.T) {
	e := deliverySetup(t)
	body := e.get(t, e.viewer, e.tat, "promotions", url.Values{})
	if n := len(items(t, body)); n != 200 {
		t.Fatalf("an old caller gets %d promotions, want 200", n)
	}
	if got := num(t, body["total"]); got != promoPend+promoDone+promoDeny {
		t.Fatalf("total = %d, want %d", got, promoPend+promoDone+promoDeny)
	}
	want := map[string]int{"pending_approval": promoPend, "deployed": promoDone, "denied": promoDeny}
	if got := intMap(t, body["counts"]); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("counts = %v, want %v", got, want)
	}
	// Asking for the ones that wait narrows the rows and the total, not the counts of the other states.
	body = e.get(t, e.viewer, e.tat, "promotions", url.Values{"state": {"pending_approval"}})
	rows := items(t, body)
	if num(t, body["total"]) != promoPend || len(rows) != promoPend {
		t.Fatalf("pending: total %v rows %d, want %d", body["total"], len(rows), promoPend)
	}
	if got := intMap(t, body["counts"]); fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("counts under a state filter = %v, want %v", got, want)
	}
	versions := map[string]int{}
	for _, r := range rows {
		if r["state"] != "pending_approval" {
			t.Fatalf("a row that is not pending: %v", r)
		}
		svc, ver := r["service_id"], r["version"]
		if svc == nil || svc == "" || ver == nil || ver == "" {
			t.Fatalf("a pending promotion without its service and version: %v", r)
		}
		versions[svc.(string)]++
	}
	if versions[e.busy] != 10 || versions[e.mid] != 5 || versions[e.old] != 1 {
		t.Fatalf("pending per service = %v: the one on the old release must still say which service it is", versions)
	}
}

func TestPromotionsPageWithoutDuplicatesOrGaps(t *testing.T) {
	e := deliverySetup(t)
	walk := func(size int) []string {
		var all []string
		for off := 0; ; off += size {
			got := ids(t, e.get(t, e.viewer, e.tat, "promotions", url.Values{"limit": {fmt.Sprint(size)}, "offset": {fmt.Sprint(off)}}))
			if len(got) > size {
				t.Fatalf("page of %d rows for limit %d", len(got), size)
			}
			if len(got) == 0 {
				return all
			}
			all = append(all, got...)
		}
	}
	a := walk(25)
	if len(a) != promoPend+promoDone+promoDeny {
		t.Fatalf("walked %d, want %d", len(a), promoPend+promoDone+promoDeny)
	}
	seen := map[string]bool{}
	for _, id := range a {
		if seen[id] {
			t.Fatalf("%s on two pages", id)
		}
		seen[id] = true
	}
	if b := walk(200); !slices.Equal(a, b) {
		t.Fatal("pages of 25 and of 200 differ in order")
	}
	rows := items(t, e.get(t, e.viewer, e.tat, "promotions", url.Values{"limit": {"200"}}))
	for i := 1; i < len(rows); i++ {
		if t1, t2 := rows[i-1]["requested_at"].(string), rows[i]["requested_at"].(string); t1 < t2 {
			t.Fatalf("not newest first at %d: %s then %s", i, t1, t2)
		}
	}
}

func TestPromotionsStayWithinTheTenantAndRejectBadParameters(t *testing.T) {
	e := deliverySetup(t)
	theirs := e.get(t, e.otherV, e.oth, "promotions", url.Values{})
	if num(t, theirs["total"]) != 1 || intMap(t, theirs["counts"])["pending_approval"] != 1 {
		t.Fatalf("other tenant: %v", theirs)
	}
	st, body := e.viewer.do("GET", "/v1/tenants/"+e.oth+"/promotions", nil)
	mustStatus(t, st, 403, body)
	for _, q := range []string{"limit=0", "offset=-3", "state=exploded", "release=nope"} {
		if st, body := e.viewer.do("GET", "/v1/tenants/"+e.tat+"/promotions?"+q, nil); st != 400 {
			t.Errorf("%s: status %d, want 400; %v", q, st, body)
		}
	}
}
