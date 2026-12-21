package api_test

import (
	"net/http/httptest"
	"testing"

	"github.com/hx-thanadej/keel/internal/api"
	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/authz"
	"github.com/hx-thanadej/keel/internal/catalog"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

// Freeing an account id that a client Tenant claimed is the home organisation's call (#261).
func TestReleaseClientAccountEndpoint(t *testing.T) {
	s := storetest.New(t)
	az, _ := authz.New()
	home, _ := s.CreateTenant(t.Context(), "harmonyx", "HarmonyX", true)
	tat, _ := s.CreateTenant(t.Context(), "tat", "TAT", false)
	cat := catalog.New(s, az)
	srv := httptest.NewServer(api.NewRouter(api.Info{}, api.Deps{Auth: headerAuth{}, Catalog: cat, Authz: az}))
	t.Cleanup(srv.Close)
	c := client{t: t, url: srv.URL}
	homeAdmin := c.as(auth.Principal{Subject: "user:a@harmonyx.co", Kind: auth.KindHuman, TenantID: home, Home: true, Bindings: []auth.Binding{{Role: auth.RolePlatformAdmin, TenantID: home}}})
	tatAdmin := c.as(auth.Principal{Subject: "user:a@tat.or.th", Kind: auth.KindHuman, TenantID: tat, Bindings: []auth.Binding{{Role: auth.RolePlatformAdmin, TenantID: tat}}})

	st, body := tatAdmin.do("POST", "/v1/tenants/"+tat+"/cloud-accounts", map[string]any{"provider": "tencent", "external_id": "100000000801", "name": "claim",
		"ownership": "client", "read_only_role": map[string]any{"role_arn": "qcs::cam::uin/100000000801:roleName/KeelReadOnly"}, "why": "register"})
	mustStatus(t, st, 201, body)

	release := map[string]any{"provider": "tencent", "external_id": "100000000801", "why": "not this organisation's account"}
	st, body = tatAdmin.do("POST", "/v1/tenants/"+tat+"/cloud-accounts/release", release)
	mustStatus(t, st, 403, body)
	st, body = tatAdmin.do("POST", "/v1/tenants/"+home+"/cloud-accounts/release", release)
	mustStatus(t, st, 403, body)
	st, body = homeAdmin.do("POST", "/v1/tenants/"+home+"/cloud-accounts/release", map[string]any{"provider": "tencent", "external_id": "100000000801"})
	mustStatus(t, st, 400, body) // no reason
	st, body = homeAdmin.do("POST", "/v1/tenants/"+home+"/cloud-accounts/release", release)
	mustStatus(t, st, 200, body)
	if body["tenant_slug"] != "tat" || body["external_id"] != "100000000801" {
		t.Fatalf("answer %v, want the claim of tat", body)
	}
	st, body = homeAdmin.do("POST", "/v1/tenants/"+home+"/cloud-accounts/release", release)
	mustStatus(t, st, 404, body) // already free
}
