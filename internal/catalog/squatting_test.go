package catalog_test

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/catalog"
)

// clientAdmin is the administrator of one client Tenant: it holds the
// platform_admin role there, but it does not belong to the home Tenant.
func (w payerWorld) clientAdmin(tenant string) auth.Principal {
	return auth.Principal{Subject: "user:admin@client.example", Kind: auth.KindHuman, TenantID: tenant, Home: false,
		Bindings: []auth.Binding{{Role: auth.RolePlatformAdmin, TenantID: tenant}}}
}

// discoverInHome records an account Keel found in its own organisation.
func (w payerWorld) discoverInHome(t *testing.T, provider, ext string) {
	t.Helper()
	err := w.s.InTenant(t.Context(), w.home, func(tx pgx.Tx) error {
		_, err := tx.Exec(t.Context(), `INSERT INTO discovered_accounts (tenant_id, provider, external_id, name) VALUES ($1, $2, $3, $4)`, w.home, provider, ext, "member "+ext)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func clientRole(ext string) *catalog.ReadOnlyRole {
	return &catalog.ReadOnlyRole{RoleARN: "qcs::cam::uin/" + ext + ":roleName/KeelReadOnly"}
}

// A Tenant's own administrator can register accounts in that Tenant (#261),
// but only as accounts in the client's own organisation, which Keel reads
// through the role the client grants. An account Keel runs is registered by
// the home operators.
func TestClientAdminCannotRegisterAnAccountKeelRuns(t *testing.T) {
	w := newPayerWorld(t)
	ctx := t.Context()

	_, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000101", "mine", catalog.OwnershipPlatform, nil, "squat")
	if !errors.Is(err, catalog.ErrForbidden) {
		t.Fatalf("a client admin registering a platform-owned account: got %v, want ErrForbidden", err)
	}

	if _, err := w.c.CreateCloudAccount(ctx, w.admin(w.tat), w.tat, nil, "tencent", "100000000101", "vended", catalog.OwnershipPlatform, nil, "vended by Keel"); err != nil {
		t.Fatalf("the home operators register a platform-owned account in a client Tenant: %v", err)
	}
}

func TestClientAdminCannotClaimAnAccountFromKeelsOwnOrganisation(t *testing.T) {
	w := newPayerWorld(t)
	ctx := t.Context()
	w.discoverInHome(t, "tencent", "100000000201")

	_, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000201", "stolen", catalog.OwnershipClient, clientRole("100000000201"), "squat")
	if !errors.Is(err, catalog.ErrForbidden) {
		t.Fatalf("claiming an account Keel found in its own organisation: got %v, want ErrForbidden", err)
	}

	// The rightful owner can still register it afterwards.
	if _, err := w.c.CreateCloudAccount(ctx, w.admin(w.home), w.home, nil, "tencent", "100000000201", "ours", catalog.OwnershipPlatform, nil, "ours"); err != nil {
		t.Fatalf("the home operators register their own discovered account: %v", err)
	}
}

func TestClientAdminStillRegistersItsOwnAccounts(t *testing.T) {
	w := newPayerWorld(t)
	w.discoverInHome(t, "tencent", "100000000301") // some other account Keel knows

	a, err := w.c.CreateCloudAccount(t.Context(), w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000302", "client payer", catalog.OwnershipClient, clientRole("100000000302"), "our org")
	if err != nil {
		t.Fatalf("a client admin registering an account that Keel did not discover: %v", err)
	}
	if a.Ownership != catalog.OwnershipClient {
		t.Fatalf("ownership %q, want client", a.Ownership)
	}
}

// The check is Keel's own organisation only: an account another Tenant
// discovered is not revealed, and a different provider's id is not confused.
func TestKeelOrganisationCheckIsPerProvider(t *testing.T) {
	w := newPayerWorld(t)
	w.discoverInHome(t, "aws", "100000000401")
	if _, err := w.c.CreateCloudAccount(t.Context(), w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000401", "same digits, other cloud", catalog.OwnershipClient, clientRole("100000000401"), "ok"); err != nil {
		t.Fatalf("a Tencent account with the digits of an AWS account Keel found: %v", err)
	}
}
