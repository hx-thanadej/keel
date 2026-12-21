package api_test

import (
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/api"
	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/authz"
	"github.com/hx-thanadej/keel/internal/catalog"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

const scaleOpen = 50_000

// A tenant with 50,000 open Findings (#267). Every page of the inbox, with its counts, has to come back fast: the
// portal asks for one on each click. The bound is loose so a slow CI machine does not fail it; it exists to catch a
// change that scans the table once per count again, which at this size costs several times the page itself.
func TestFindingsInboxStaysFastAt50kFindings(t *testing.T) {
	s := storetest.New(t)
	az, _ := authz.New()
	tat, _ := s.CreateTenant(t.Context(), "tat", "TAT", false)
	cat := catalog.New(s, az)
	cat.Now = storetest.Clock()
	srv := httptest.NewServer(api.NewRouter(api.Info{}, api.Deps{Auth: headerAuth{}, Catalog: cat, Authz: az}))
	t.Cleanup(srv.Close)
	if err := s.InTenant(t.Context(), tat, func(tx pgx.Tx) error {
		_, err := tx.Exec(t.Context(), `INSERT INTO findings (tenant_id, kind, fingerprint, severity, title, first_seen_at)
			SELECT $1, ($3::text[])[i % 3 + 1], 'f' || i, ($4::text[])[i % 12 + 1], 'Finding ' || i, $2::timestamptz - make_interval(days => i % 40)
			FROM generate_series(1, $5) i`, tat, cat.Now(), pagedKinds, pagedSeverities, scaleOpen)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	c := client{t: t, url: srv.URL}.as(auth.Principal{Subject: "user:v@tat", Kind: auth.KindHuman, TenantID: tat, Bindings: []auth.Binding{{Role: auth.RoleTenantViewer, TenantID: tat}}})

	last := strconv.Itoa((scaleOpen - 20) / 20 * 20)
	for name, q := range map[string]url.Values{
		"first page":            {"limit": {"20"}},
		"last page":             {"limit": {"20"}, "offset": {last}},
		"last page, status all": {"limit": {"20"}, "offset": {last}, "status": {"all"}},
		"filtered by kind":      {"limit": {"20"}, "kind": {"vulnerability"}, "severity": {"high"}},
	} {
		var took []time.Duration
		for range 7 {
			start := time.Now()
			st, body := c.do("GET", "/v1/tenants/"+tat+"/findings?"+q.Encode(), nil)
			took = append(took, time.Since(start))
			mustStatus(t, st, 200, body)
			if num(t, body["total"]) == 0 {
				t.Fatalf("%s: no total in %v", name, body["counts"])
			}
		}
		slices.Sort(took)
		median := took[len(took)/2]
		t.Logf("%-24s median %v (min %v, max %v)", name, median, took[0], took[len(took)-1])
		if median > 2*time.Second {
			t.Errorf("%s: median %v at %d Findings", name, median, scaleOpen)
		}
	}
}
