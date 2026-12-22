package main

import (
	"context"
	"log/slog"
	"os"

	"github.com/hx-thanadej/keel/internal/archive"
	"github.com/hx-thanadej/keel/internal/boundary"
	"github.com/hx-thanadej/keel/internal/ciidentity"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/connections"
	"github.com/hx-thanadej/keel/internal/flow"
	"github.com/hx-thanadej/keel/internal/landingzone"
	"github.com/hx-thanadej/keel/internal/registry"
	"github.com/hx-thanadej/keel/internal/secrets"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/vending"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
)

// vendors are the account factories per provider (#88). Tencent vending
// needs organisation-admin credentials: KEEL_TENCENT_ORG_REGION.
func vendors(ctx context.Context, st *store.Store, tencentVending bool) map[string]vending.Vendor {
	out := map[string]vending.Vendor{}
	if region := os.Getenv("KEEL_TENCENT_ORG_REGION"); tencentVending && region != "" {
		orgAPI := tencent.NewOrgAPI(region, tencentCredentials(st))
		baseline := landingzone.Tencent(landingzone.Options{AutomationRole: os.Getenv("KEEL_TENCENT_AUTOMATION_ROLE")})
		guardrails := tencent.Guardrails{API: orgAPI}
		// Fresh member accounts carry the organisation's access role, which
		// Keel assumes to configure them.
		accessRole := envOr("KEEL_TENCENT_VENDING_ROLE", "OrganizationAccessControlRole")
		ci := ciidentity.Manager{Store: st, Provider: "tencent", JWKS: ciidentity.GitHubJWKS(nil),
			IAM: func(account string) (ciidentity.IAM, error) {
				creds, err := keelRole(st, tencentCredentials(st), account, accessRole, region, "")
				if err != nil {
					return nil, err
				}
				api, err := tencent.NewCAM(creds)
				return tencent.CIIdentity{API: api}, err
			}}
		bounds := boundary.Manager{Store: st, Provider: "tencent", IAM: func(account string) (boundary.IAM, error) {
			creds, err := keelRole(st, tencentCredentials(st), account, accessRole, region, "")
			if err != nil {
				return nil, err
			}
			return tencent.NewBoundaries(creds)
		}}
		go daily(ctx, "permission boundaries", func(ctx context.Context) error {
			res, err := bounds.Check(ctx)
			if err == nil {
				slog.Info("permission boundaries", "accounts", res.Accounts, "roles_outside", res.Missing)
			}
			return err
		})
		steps := []flow.Step{landingzone.Step(st, guardrails, baseline), ci.Step(), bounds.Step()}
		if id := os.Getenv("KEEL_TCR_REGISTRY_ID"); id != "" {
			api, err := tencent.NewTCR(envOr("KEEL_TENCENT_REGION", "ap-bangkok"), tencentCredentials(st))
			if err != nil {
				slog.Error("tcr client", "err", err)
			} else {
				steps = append(steps, registry.Step(st, tencent.Registry{API: api, RegistryID: id}, 30))
			}
		}
		out["tencent"] = vending.Vendor{Store: st, Org: tencent.AccountFactory{API: orgAPI}, Baseline: steps}
		go daily(ctx, "ci identity sync", func(ctx context.Context) error {
			res, err := ci.Sync(ctx)
			if err == nil {
				slog.Info("ci identity sync", "accounts", res.Accounts, "changed", res.Changed, "failed", res.Failed)
			}
			return err
		})
		w := landingzone.Watcher{Store: st, Provider: "tencent", Org: guardrails, Baseline: baseline, Remediate: os.Getenv("KEEL_LANDING_ZONE_REMEDIATE") == "1"}
		go daily(ctx, "landing zone drift", func(ctx context.Context) error {
			res, err := w.Run(ctx)
			if err == nil {
				slog.Info("landing zone drift", "accounts", res.Accounts, "drifted", res.Drifted, "remediated", res.Remediated)
			}
			return err
		})
	}
	return out
}

// cloudConnections opens the stored cloud connections (ADR-0022): it fails
// when connections exist without a key that opens them, and reseals any
// sealed with KEEL_SECRETS_KEY_PREVIOUS. storedKey reports a Tencent
// connection, which makes Keel's base Tencent identity read-only; its
// settings fill only the unset Tencent settings that reads use.
func cloudConnections(ctx context.Context, st *store.Store) (svc connections.Service, storedKey bool, err error) {
	sealer, err := secrets.FromEnv(os.Getenv)
	if err != nil {
		return connections.Service{}, false, err
	}
	svc = connections.Service{Store: st, Sealer: sealer, Identify: func(_ context.Context, k connections.Keys, region string) (string, error) {
		return tencent.CallerIdentity(tencent.StoredCredential(k.SecretID, k.SecretKey), region, "")
	}}
	if err := svc.Prepare(ctx); err != nil {
		return connections.Service{}, false, err
	}
	c, ok, err := svc.Tencent(ctx)
	if err != nil || !ok {
		return svc, false, err
	}
	var filled []string
	for env, v := range map[string]string{"KEEL_TENCENT_ORG_REGION": c.OrgRegion, "KEEL_TENCENT_REGION": c.DefaultRegion, "KEEL_TENCENT_PAYER_UIN": c.PayerUIN,
		"KEEL_TENCENT_MEMBER_ROLE": c.MemberRole} {
		if v != "" && os.Getenv(env) == "" {
			if err := os.Setenv(env, v); err != nil {
				return svc, true, err
			}
			filled = append(filled, env)
		}
	}
	slog.Info("stored Tencent connection is Keel's read-only base identity", "connection", c.Name, "filled", filled)
	return svc, true, nil
}

// tencentWrites are the jobs that write to Tencent with Keel's base
// identity, each on when its settings turn it on.
type tencentWrites struct {
	Vending      bool // account vending, landing zone, CI identity sync, permission boundaries
	LeakDisable  bool // leaked-key auto-disable
	CICGrants    bool // Identity Center access grants
	TCRTokens    bool // TCR registry tokens and namespaces
	BudgetMirror bool // native budget mirror
	WasteCleanup bool // waste deletion
	COSArchive   bool // Activity Log digests shipped to a COS archive
}

// tencentWriteJobs turns on each Tencent write job its settings ask for.
// With a stored key Keel's base identity only reads (ADR-0022), so none
// starts, rather than each starting and failing with ErrReadOnly.
func tencentWriteJobs(getenv func(string) string, storedKey bool) tencentWrites {
	org := getenv("KEEL_TENCENT_ORG_REGION") != ""
	sel, _ := archive.Select(getenv)
	on := tencentWrites{Vending: org, LeakDisable: org, CICGrants: org && getenv("KEEL_CIC_ZONE_ID") != "",
		TCRTokens: getenv("KEEL_TCR_REGISTRY_ID") != "", BudgetMirror: getenv("KEEL_TENCENT_BUDGETS") == "1",
		WasteCleanup: getenv("KEEL_WASTE_CLEANUP") == "1", COSArchive: sel.Provider == "tencent"}
	if !storedKey || on == (tencentWrites{}) {
		return on
	}
	var off []string
	for _, j := range []struct {
		on   bool
		name string
	}{{on.Vending, "account vending, landing zone, CI identity sync and permission boundaries"}, {on.LeakDisable, "leaked-key auto-disable"},
		{on.CICGrants, "Identity Center grants"}, {on.TCRTokens, "TCR tokens"}, {on.BudgetMirror, "Tencent budget mirror"},
		{on.WasteCleanup, "waste cleanup"}, {on.COSArchive, "COS archive of Activity Log digests"}} {
		if j.on {
			off = append(off, j.name)
		}
	}
	slog.Warn("Tencent write jobs not started: Keel's Tencent identity is a stored-key connection, which only reads (ADR-0022)", "jobs", off)
	return tencentWrites{}
}

// tencentCredentials is Keel's base Tencent identity: the stored connection
// when there is one (read-only, ADR-0022), else keyless. buildDeps has
// already checked KEEL_SECRETS_KEY; were it malformed, the stored
// connection would fail to open rather than fall back. With no store (the
// offline subcommands) there is no stored connection.
func tencentCredentials(st *store.Store) common.Provider {
	if st == nil {
		return tencent.Credentials(nil)
	}
	sealer, _ := secrets.FromEnv(os.Getenv)
	return tencent.Credentials(connections.Service{Store: st, Sealer: sealer}.TencentKey)
}

// keelRole is Keel's own role in a Tencent account. It is never assumed in a
// client-owned Cloud Account, which Keel reads only through the client's
// read-only role (ADR-0018, #244). stsEndpoint overrides the STS host, for
// tests.
func keelRole(st *store.Store, base common.Provider, account, role, region, stsEndpoint string) (*tencent.KeelRole, error) {
	return tencent.NewKeelRole(context.Background(), st, base, account, role, region, stsEndpoint)
}
