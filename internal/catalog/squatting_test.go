package catalog_test

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/catalog"
	"github.com/hx-thanadej/keel/internal/store/storetest"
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

func (w payerWorld) proven(t *testing.T, provider, ext string) (ownership string, proven bool) {
	t.Helper()
	if err := w.s.AppPool().QueryRow(t.Context(), `SELECT ownership, proven FROM account_owners($1, ARRAY[$2])`, provider, ext).Scan(&ownership, &proven); err != nil {
		t.Fatalf("account_owners(%s, %s): %v", provider, ext, err)
	}
	return ownership, proven
}

func (w payerWorld) released(t *testing.T, tenant string) int {
	t.Helper()
	var n int
	if err := w.s.InTenant(t.Context(), tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(t.Context(), `SELECT count(*) FROM activities WHERE type = 'keel.cloud_account.released'`).Scan(&n)
	}); err != nil {
		t.Fatal(err)
	}
	return n
}

// A claim is pending until its Tenant has proved a payer: Keel assumed the payer's read-only role with the
// ExternalId only its owner's trust policy would accept (#261).
func TestClientClaimIsPendingUntilItsTenantProvesAPayer(t *testing.T) {
	w := newPayerWorld(t)
	ctx := t.Context()
	if _, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000501", "claimed", catalog.OwnershipClient, clientRole("100000000501"), "claim"); err != nil {
		t.Fatal(err)
	}
	if own, proven := w.proven(t, "tencent", "100000000501"); own != "client" || proven {
		t.Fatalf("a fresh claim: ownership %q proven %v, want client and not proven", own, proven)
	}
	// Keel's own platform accounts are never pending.
	if _, err := w.c.CreateCloudAccount(ctx, w.admin(w.home), w.home, nil, "tencent", "100000000502", "ours", catalog.OwnershipPlatform, nil, "ours"); err != nil {
		t.Fatal(err)
	}
	if own, proven := w.proven(t, "tencent", "100000000502"); own != "platform" || !proven {
		t.Fatalf("a platform account: ownership %q proven %v", own, proven)
	}
	// Proving a payer proves the Tenant's client accounts.
	payer, _ := w.payer(t, w.tat, "100000000503")
	storetest.ProveClientPayer(t, w.s, w.tat, payer, "tencent")
	if _, proven := w.proven(t, "tencent", "100000000501"); !proven {
		t.Fatal("the claim stayed pending after its Tenant proved a payer")
	}
	// Another Tenant's proof does not carry over.
	if _, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.other), w.other, nil, "tencent", "100000000504", "other's", catalog.OwnershipClient, clientRole("100000000504"), "claim"); err != nil {
		t.Fatal(err)
	}
	if _, proven := w.proven(t, "tencent", "100000000504"); proven {
		t.Fatal("a Tenant with no proof inherited another Tenant's")
	}
}

func TestHomeAdminReleasesAClaimAndTheOwnerCanRegisterIt(t *testing.T) {
	w := newPayerWorld(t)
	ctx := t.Context()
	payer, _ := w.payer(t, w.tat, "100000000601") // a claim that is also a client payer
	_ = payer
	if _, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.other), w.other, nil, "tencent", "100000000602", "squat", catalog.OwnershipClient, clientRole("100000000602"), "claim"); err != nil {
		t.Fatal(err)
	}
	// The rightful owner is blocked while the claim stands.
	_, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000602", "mine", catalog.OwnershipClient, clientRole("100000000602"), "mine")
	if !errors.Is(err, catalog.ErrConflict) {
		t.Fatalf("registering a claimed id: got %v, want ErrConflict", err)
	}

	got, err := w.c.ReleaseClientAccount(ctx, w.admin(w.home), w.home, "tencent", "100000000602", "client other does not own this account")
	if err != nil {
		t.Fatalf("release: %v", err)
	}
	if got.TenantSlug != "other" || got.Name != "squat" {
		t.Fatalf("released %+v, want other's squat", got)
	}
	if n, m := w.released(t, w.home), w.released(t, w.other); n != 1 || m != 1 {
		t.Fatalf("release Activities: home %d, holder %d, want one each", n, m)
	}
	if _, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000602", "mine", catalog.OwnershipClient, clientRole("100000000602"), "mine"); err != nil {
		t.Fatalf("the owner registering after the release: %v", err)
	}

	// A claim that is a client payer is released with its payer row.
	if _, err := w.c.ReleaseClientAccount(ctx, w.admin(w.home), w.home, "tencent", "100000000601", "not theirs"); err != nil {
		t.Fatalf("release of a payer claim: %v", err)
	}
	var left int
	if err := w.s.AppPool().QueryRow(ctx, `SELECT count(*) FROM account_owners('tencent', ARRAY['100000000601'])`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the released payer is still registered: %d rows, %v", left, err)
	}
}

func TestOnlyTheHomeOrganisationReleasesAndOnlyClientClaims(t *testing.T) {
	w := newPayerWorld(t)
	ctx := t.Context()
	if _, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000701", "claim", catalog.OwnershipClient, clientRole("100000000701"), "claim"); err != nil {
		t.Fatal(err)
	}
	if _, err := w.c.CreateCloudAccount(ctx, w.admin(w.home), w.home, nil, "tencent", "100000000702", "ours", catalog.OwnershipPlatform, nil, "ours"); err != nil {
		t.Fatal(err)
	}
	why := "not theirs"
	cases := []struct {
		name   string
		p      func() (who, tenant string)
		id     string
		reason string
		want   error
	}{
		{"a client admin", func() (string, string) { return "client", w.tat }, "100000000701", why, catalog.ErrForbidden},
		{"the client admin of the holder, in the home path", func() (string, string) { return "client", w.home }, "100000000701", why, catalog.ErrForbidden},
		{"the home admin through a client Tenant's path", func() (string, string) { return "home", w.tat }, "100000000701", why, catalog.ErrForbidden},
		{"a platform-owned account", func() (string, string) { return "home", w.home }, "100000000702", why, catalog.ErrNotFound},
		{"an unknown account", func() (string, string) { return "home", w.home }, "100000000799", why, catalog.ErrNotFound},
		{"no reason", func() (string, string) { return "home", w.home }, "100000000701", "  ", catalog.ErrInvalid},
	}
	for _, c := range cases {
		who, tenant := c.p()
		p := w.admin(w.home)
		if who == "client" {
			p = w.clientAdmin(w.tat)
		}
		if _, err := w.c.ReleaseClientAccount(ctx, p, tenant, "tencent", c.id, c.reason); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
	// None of those removed a thing.
	if own, _ := w.proven(t, "tencent", "100000000701"); own != "client" {
		t.Fatal("the claim was removed by a refused release")
	}
	if own, _ := w.proven(t, "tencent", "100000000702"); own != "platform" {
		t.Fatal("a platform-owned account was released")
	}
}

// A client claim cannot be flipped into an account Keel runs: only the home organisation does that.
func TestClientAdminCannotFlipAClaimToPlatformOwned(t *testing.T) {
	w := newPayerWorld(t)
	ctx := t.Context()
	a, err := w.c.CreateCloudAccount(ctx, w.clientAdmin(w.tat), w.tat, nil, "tencent", "100000000901", "claim", catalog.OwnershipClient, clientRole("100000000901"), "claim")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.c.SetCloudAccountOwnership(ctx, w.clientAdmin(w.tat), w.tat, a.ID, catalog.OwnershipPlatform, nil, "flip"); !errors.Is(err, catalog.ErrForbidden) {
		t.Fatalf("client admin flipping to platform-owned: got %v, want ErrForbidden", err)
	}
	if own, _ := w.proven(t, "tencent", "100000000901"); own != "client" {
		t.Fatalf("ownership %q after a refused flip", own)
	}
	if _, err := w.c.SetCloudAccountOwnership(ctx, w.admin(w.tat), w.tat, a.ID, catalog.OwnershipPlatform, nil, "ours after all"); err != nil {
		t.Fatalf("the home organisation flipping it: %v", err)
	}
}
