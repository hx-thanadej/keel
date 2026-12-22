package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/hx-thanadej/keel/internal/access"
	"github.com/hx-thanadej/keel/internal/admission"
	"github.com/hx-thanadej/keel/internal/api"
	"github.com/hx-thanadej/keel/internal/apply"
	"github.com/hx-thanadej/keel/internal/authz"
	"github.com/hx-thanadej/keel/internal/breakglass"
	"github.com/hx-thanadej/keel/internal/budget"
	"github.com/hx-thanadej/keel/internal/catalog"
	"github.com/hx-thanadej/keel/internal/catalogsync"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/controls"
	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/decisions"
	"github.com/hx-thanadej/keel/internal/discovery"
	"github.com/hx-thanadej/keel/internal/dora"
	"github.com/hx-thanadej/keel/internal/evidence"
	"github.com/hx-thanadej/keel/internal/exceptions"
	"github.com/hx-thanadej/keel/internal/findings"
	"github.com/hx-thanadej/keel/internal/ghalerts"
	"github.com/hx-thanadej/keel/internal/ghapi"
	"github.com/hx-thanadej/keel/internal/githubgov"
	"github.com/hx-thanadej/keel/internal/leaks"
	"github.com/hx-thanadej/keel/internal/maturity"
	"github.com/hx-thanadej/keel/internal/pdpa"
	"github.com/hx-thanadej/keel/internal/promotion"
	"github.com/hx-thanadej/keel/internal/reports"
	"github.com/hx-thanadej/keel/internal/rightsize"
	"github.com/hx-thanadej/keel/internal/sbom"
	"github.com/hx-thanadej/keel/internal/scans"
	"github.com/hx-thanadej/keel/internal/scorecard"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/vex"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func buildDeps(ctx context.Context) (api.Deps, func(), error) {
	noop := func() {}
	dbURL := os.Getenv("KEEL_DATABASE_URL")
	if dbURL == "" {
		slog.Warn("KEEL_DATABASE_URL not set; serving /healthz only")
		return api.Deps{}, noop, nil
	}
	if u := os.Getenv("KEEL_MIGRATE_URL"); u != "" {
		if err := store.Migrate(ctx, u); err != nil {
			return api.Deps{}, noop, err
		}
	}
	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		return api.Deps{}, noop, err
	}
	az, err := authz.New()
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	st := store.New(pool)
	conns, storedKey, err := cloudConnections(ctx, st)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	writes := tencentWriteJobs(os.Getenv, storedKey)
	githubHTTP := &http.Client{Timeout: 30 * time.Second}
	app, err := githubApp(githubHTTP)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	var gh *githubTokens
	if app != nil {
		gh = newGitHubTokens(*app, os.Getenv("KEEL_GITHUB_ORG") == "1", os.Getenv("KEEL_GITHUB_REMEDIATE") == "1", os.Getenv("KEEL_REUSABLE_WORKFLOW") != "")
	}
	deps := api.Deps{Catalog: catalog.New(st, az), Discovery: map[string]discovery.Source{},
		Cost:    &api.CostDeps{Authz: az, Queries: cost.Queries{Store: st}, Ingester: &cost.Ingester{Store: st}, Rules: cost.Rules{Store: st}},
		Budgets: &api.BudgetDeps{Authz: az, Budgets: budget.Service{Store: st}}}
	deps.Budgets.Catalog = deps.Catalog
	deps.Authz = az
	deps.Rightsize = &api.RightsizeDeps{Authz: az, Service: rightsize.Service{Store: st}}
	if gh != nil {
		deps.Rightsize.Applier = &apply.Applier{Recs: rightsize.Service{Store: st}, Git: apply.GitHub{Client: gh.rightsizing.Client(githubHTTP)}}
	}
	promoSvc := promotion.Service{Store: st, PathTemplate: os.Getenv("KEEL_PROMOTION_PATH"), AppTemplate: os.Getenv("KEEL_ARGOCD_APP"),
		RequireVSA: os.Getenv("KEEL_REQUIRE_VSA") != "0"}
	att, err := attestService(st)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	deps.Attest = &api.AttestDeps{Authz: az, Service: att}
	reg, err := controls.Load()
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	deps.Controls = &api.ControlDeps{Authz: az, Service: controls.Service{Store: st, Registry: reg}}
	evKey, err := digestKey()
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	pdpaStores, err := pdpa.PlatformStores(os.Getenv)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	pdpaSvc := pdpa.Service{Store: st, Regions: strings.FieldsFunc(os.Getenv("KEEL_PDPA_REGIONS"), func(r rune) bool { return r == ',' }), Stores: pdpaStores}
	deps.PDPA = &api.PDPADeps{Authz: az, Service: pdpaSvc}
	deps.Evidence = &api.EvidenceDeps{Authz: az, Exporter: evidence.Exporter{Store: st, Controls: controls.Service{Store: st, Registry: reg}, PDPA: pdpaSvc, Key: evKey}}
	go every(ctx, 15*time.Minute, "PDPA breach clock", func(ctx context.Context) error {
		n, err := pdpaSvc.RunClock(ctx)
		if err == nil && n > 0 {
			slog.Warn("PDPA breach clock advanced", "breaches", n)
		}
		return err
	})
	go daily(ctx, "PDPA residency", func(ctx context.Context) error {
		_, err := pdpaSvc.RunResidency(ctx)
		return err
	})
	go daily(ctx, "PDPA retention", func(ctx context.Context) error {
		_, err := pdpaSvc.RunRetention(ctx)
		return err
	})
	if os.Getenv("KEEL_KEV") != "0" {
		cra := evidence.CRA{Store: st, KEV: evidence.CISAKEV{URL: os.Getenv("KEEL_KEV_URL")}}
		go every(ctx, 6*time.Hour, "CRA clock", func(ctx context.Context) error {
			n, err := cra.Run(ctx)
			if err == nil && n > 0 {
				slog.Warn("CRA reporting clock started", "vulnerabilities", n)
			}
			return err
		})
	}
	deps.VEX = &api.VEXDeps{Authz: az, Service: vex.Service{Store: st}, Author: os.Getenv("KEEL_BASE_URL")}
	deps.SBOM = &api.SBOMDeps{Authz: az, Service: sbom.Service{Store: st}, Releases: att}
	if os.Getenv("KEEL_OSV") != "0" {
		m := sbom.Matcher{Store: st, OSV: sbom.OSVClient{BaseURL: os.Getenv("KEEL_OSV_URL")}, Tenants: func(ctx context.Context) ([]string, error) {
			rows, err := st.AppPool().Query(ctx, `SELECT t::text FROM tenant_ids() AS t`)
			if err != nil {
				return nil, err
			}
			return pgx.CollectRows(rows, pgx.RowTo[string])
		}}
		go daily(ctx, "osv re-match", func(ctx context.Context) error {
			res, err := m.Run(ctx)
			if err == nil {
				slog.Info("osv re-match", "components", res.Components, "raised", res.Raised, "resolved", res.Resolved)
			}
			return err
		})
	}
	adm := admission.Service{Store: st, Registry: os.Getenv("KEEL_TCR_DOMAIN"), BuilderSubject: os.Getenv("KEEL_TRUSTED_BUILDER") + "*", RekorURL: os.Getenv("KEEL_REKOR_URL")}
	if gh != nil {
		adm.Git = apply.GitHub{Client: gh.admission.Client(githubHTTP)}
	}
	deps.Admission = &api.AdmissionDeps{Authz: az, Service: adm}
	if adm.Git != nil && adm.Registry != "" && os.Getenv("KEEL_TRUSTED_BUILDER") != "" {
		go every(ctx, time.Hour, "admission policies", func(ctx context.Context) error {
			res, err := adm.Reconcile(ctx)
			if err == nil && res.PRs > 0 {
				slog.Info("admission policies proposed", "prs", res.PRs)
			}
			return err
		})
	}
	if gh != nil {
		promoSvc.Git = apply.GitHub{Client: gh.promotion.Client(githubHTTP)}
	}
	if u := os.Getenv("KEEL_ARGOCD_URL"); u != "" {
		promoSvc.Argo = promotion.ArgoCD{BaseURL: u, Token: os.Getenv("KEEL_ARGOCD_TOKEN")}
	}
	promo, err := promotion.New(promoSvc)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	deps.Promotion = &api.PromotionDeps{Authz: az, Service: promo}
	deps.DORA = &api.DORADeps{Authz: az, Service: dora.Service{Store: st}}
	deps.Scorecards = &api.ScorecardDeps{Authz: az, Service: scorecard.Service{Store: st}}
	// Monthly Tenant reports (#152), generated by an hourly River job.
	rep := reports.Service{Store: st, Budgets: budget.Service{Store: st}, DORA: dora.Service{Store: st},
		Savings: rightsize.Tracker{Service: rightsize.Service{Store: st}}}
	deps.Reports = &api.ReportDeps{Authz: az, Service: rep}
	// Quarterly maturity self-assessment (#154) and its reminder.
	mat := maturity.Service{Store: st, DORA: dora.Service{Store: st}}
	deps.Maturity = &api.MaturityDeps{Authz: az, Service: mat}
	go daily(ctx, "maturity reminder", func(ctx context.Context) error {
		n, err := mat.Remind(ctx)
		if n > 0 {
			slog.Info("maturity reminders", "opened", n)
		}
		return err
	})
	go daily(ctx, "scorecard snapshot", func(ctx context.Context) error {
		n, err := scorecard.Service{Store: st}.Snapshot(ctx)
		if err == nil {
			slog.Info("scorecards", "services", n)
		}
		return err
	})
	go every(ctx, 2*time.Minute, "promotion sync", func(ctx context.Context) error {
		res, err := promo.Sync(ctx)
		if err == nil && res != (promotion.SyncResult{}) {
			slog.Info("promotion sync", "merged", res.Merged, "closed", res.Closed, "deployed", res.Deployed)
		}
		return err
	})
	go daily(ctx, "finding SLA", func(ctx context.Context) error {
		res, err := findings.SLA{Store: st}.Run(ctx)
		if err == nil {
			slog.Info("finding SLA", "dated", res.Dated, "overdue", res.Overdue, "unowned", res.Unowned)
		}
		return err
	})
	evaluator := budget.Evaluator{Service: budget.Service{Store: st}}
	go fxLoop(ctx, st)
	if err := startUtilisation(ctx, st, deps.Rightsize.Applier, writes.WasteCleanup); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	if err := startOpenCost(ctx, st); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	go evaluateLoop(ctx, evaluator)
	if err := startMirrors(ctx, st, writes.BudgetMirror); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	if region := os.Getenv("KEEL_TENCENT_ORG_REGION"); region != "" {
		deps.Discovery["tencent"] = tencent.OrgSource{Region: region, Creds: tencentCredentials(st)}
	}
	if gh != nil {
		gov := githubgov.Reconciler{Store: st, Policy: githubPolicy(), Remediate: os.Getenv("KEEL_GITHUB_REMEDIATE") == "1",
			API: githubgov.GitHub{Client: ghapi.Client{HTTP: gh.governance.Client(githubHTTP)}, Login: app.Owner, Org: os.Getenv("KEEL_GITHUB_ORG") == "1"}}
		go every(ctx, time.Hour, "github governance", func(ctx context.Context) error {
			rep, err := gov.Run(ctx)
			if err == nil {
				slog.Info("github governance", "plan", rep.Plan, "mode", rep.Mode, "repos", rep.Repos, "drift", len(rep.Items))
			}
			return err
		})
	}
	if gh != nil {
		alerts := ghalerts.Syncer{Store: st, Source: ghalerts.GitHub{Client: ghapi.Client{HTTP: gh.alerts.Client(githubHTTP)}}}
		go every(ctx, 6*time.Hour, "github alert sync", func(ctx context.Context) error {
			res, err := alerts.Run(ctx)
			if err != nil {
				return err
			}
			limited := 0
			for _, s := range res.Statuses {
				for _, status := range []string{s.CodeScanning, s.Dependabot, s.SecretScanning} {
					if status != ghalerts.StatusOK && status != ghalerts.StatusKeel {
						limited++
					}
				}
			}
			slog.Info("github alerts", "services", res.Services, "raised", res.Raised, "resolved", res.Resolved, "unavailable_alert_types", limited)
			return nil
		})
	}
	if gh != nil {
		ix := decisions.Indexer{Store: st, Source: decisions.GitHub{Client: ghapi.Client{HTTP: gh.decisions.Client(githubHTTP)}}}
		go every(ctx, 6*time.Hour, "decision index", func(ctx context.Context) error {
			res, err := ix.Run(ctx)
			if err == nil && res.Changed > 0 {
				slog.Info("decision records", "services", res.Services, "records", res.Records, "changed", res.Changed)
			}
			return err
		})
	}
	if gh != nil {
		syncer := &catalogsync.Syncer{Store: st, Source: &catalogsync.GitHub{Owner: app.Owner, Org: os.Getenv("KEEL_GITHUB_ORG") == "1", Client: gh.catalog.Client(githubHTTP)}}
		go syncer.Every(ctx, 10*time.Minute)
	}
	if err := startBillSync(ctx, st, evaluator); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	go clientBillSyncLoop(ctx, evaluator, clientBillSyncs(ctx, st, ""), clientReads(ctx, st))
	if err := startAWSBillSync(ctx, st, evaluator); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	if err := startMultiCloudBillSync(ctx, st, evaluator); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	if err := startSealer(ctx, st, writes.COSArchive); err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	vendors := vendors(ctx, st, writes.Vending)
	creator, err := templateCreator(st, gh, githubHTTP)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	defs := flowDefs(vendors)
	if creator != nil {
		defs = append(defs, creator.Def())
	}
	var dir access.Directory
	if zone, region := os.Getenv("KEEL_CIC_ZONE_ID"), os.Getenv("KEEL_TENCENT_ORG_REGION"); writes.CICGrants && zone != "" && region != "" {
		dir = tencent.IdentityCenter{API: tencent.NewOrgAPI(region, tencentCredentials(st)), ZoneID: zone}
	}
	acc, err := access.New(st, dir)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	deps.Access = &api.AccessDeps{Authz: az, Service: acc}
	bg := breakglass.Service{Store: st}
	home := func(r *http.Request) (string, error) {
		var h *string
		if err := st.AppPool().QueryRow(r.Context(), `SELECT home_tenant_id()::text`).Scan(&h); err != nil || h == nil {
			return "", errors.Join(errors.New("no home tenant"), err)
		}
		return *h, nil
	}
	deps.BreakGlass = &api.BreakGlassDeps{Authz: az, Service: bg, Home: home}
	deps.Connections = &api.ConnectionDeps{Authz: az, Service: conns, Home: home}
	if region := os.Getenv("KEEL_TENCENT_ORG_REGION"); region != "" {
		// Break-glass audit and standing access only read: with a stored
		// key they assume the member role, never the vending role.
		accessRole := envOr("KEEL_TENCENT_VENDING_ROLE", "OrganizationAccessControlRole")
		if storedKey {
			accessRole = envOr("KEEL_TENCENT_MEMBER_ROLE", accessRole)
		}
		bg.Audit = func(account string) (breakglass.Audit, error) {
			// The organisation admin account is read with Keel's own role; members through the access role.
			if account == os.Getenv("KEEL_TENCENT_ORG_ADMIN_UIN") {
				return tencent.NewCloudAudit(region, tencentCredentials(st))
			}
			creds, err := keelRole(st, tencentCredentials(st), account, accessRole, region, "")
			if err != nil {
				return nil, err
			}
			return tencent.NewCloudAudit(region, creds)
		}
		deps.BreakGlass.Service = bg
		go every(ctx, time.Hour, "break-glass watch", func(ctx context.Context) error {
			res, err := bg.Watch(ctx, 2*time.Hour)
			if err == nil && (res.Uses > 0 || res.DrillsOverdue > 0) {
				slog.Warn("break-glass", "uses", res.Uses, "drills_overdue", res.DrillsOverdue)
			}
			return err
		})
		standing := access.Standing{Store: st, Directory: dir, BreakGlass: bg.Names, Users: func(account string) (access.Users, error) {
			creds, err := keelRole(st, tencentCredentials(st), account, accessRole, region, "")
			if err != nil {
				return nil, err
			}
			return tencent.NewCAMUsers(creds)
		}}
		go daily(ctx, "standing access", func(ctx context.Context) error {
			res, err := standing.Run(ctx)
			if err == nil {
				slog.Info("standing production access", "accounts", res.Accounts, "standing", res.Standing, "excused", res.Excused)
			}
			return err
		})
	}
	lk := &leaks.Service{Store: st, WebhookSecret: []byte(os.Getenv("KEEL_GITHUB_WEBHOOK_SECRET")), Keys: map[string]leaks.Keys{}}
	if gh != nil {
		lk.Alerts = leaks.GitHubAlerts{Client: ghapi.Client{HTTP: gh.leaks.Client(githubHTTP)}}
	}
	if region := os.Getenv("KEEL_TENCENT_ORG_REGION"); writes.LeakDisable && region != "" {
		accessRole := envOr("KEEL_TENCENT_VENDING_ROLE", "OrganizationAccessControlRole")
		lk.Keys["tencent"] = tencent.AccessKeys{API: func(account string) (tencent.KeyAPI, error) {
			creds, err := keelRole(st, tencentCredentials(st), account, accessRole, region, "")
			if err != nil {
				return nil, err
			}
			return tencent.NewKeyAPI(creds)
		}}
	}
	if len(lk.WebhookSecret) > 0 {
		deps.Webhooks = &api.WebhookDeps{Leaks: lk}
		if owner := os.Getenv("KEEL_GITHUB_OWNER"); owner != "" && os.Getenv("KEEL_GITHUB_ORG") == "1" {
			deps.Webhooks.Governance = &githubgov.Receiver{Store: st, Owner: owner, Policy: githubPolicy()}
			if err := startWebhookCatchup(ctx, st, owner, gh.catchup, githubHTTP); err != nil {
				pool.Close()
				return api.Deps{}, noop, err
			}
		}
	}
	excs := exceptions.New(st)
	engine, stopJobs, err := startFlows(ctx, st, defs, excs, acc, lk, rep)
	if err != nil {
		pool.Close()
		return api.Deps{}, noop, err
	}
	deps.Flows = &api.FlowDeps{Authz: az, Engine: engine}
	deps.Exception = &api.ExceptionDeps{Authz: az, Service: excs}
	deps.Scans = &api.ScanDeps{Authz: az, Service: scans.Service{Store: st}}
	deps.Registry = &api.RegistryDeps{Authz: az, Store: st, Domain: os.Getenv("KEEL_TCR_DOMAIN")}
	if id := os.Getenv("KEEL_TCR_REGISTRY_ID"); writes.TCRTokens && id != "" {
		if tcrAPI, err := tencent.NewTCR(envOr("KEEL_TENCENT_REGION", "ap-bangkok"), tencentCredentials(st)); err != nil {
			slog.Error("tcr client", "err", err)
		} else {
			deps.Registry.Broker = tencent.Registry{API: tcrAPI, RegistryID: id}
		}
	}
	if creator != nil {
		deps.Templates = &api.TemplateDeps{Authz: az, Engine: engine, Creator: *creator}
	}
	deps.Vending = &api.VendingDeps{Authz: az, Engine: engine, Vendors: vendors}
	cleanup := func() { stopJobs(); pool.Close() }
	if raw := os.Getenv("KEEL_DEV_PRINCIPAL"); raw != "" {
		authn, err := devAuthenticator(raw)
		if err != nil {
			cleanup()
			return api.Deps{}, noop, err
		}
		deps.Auth, deps.Sessions = pipelines(st, authn), authn
		return deps, cleanup, nil
	}
	sessions, err := signIn(st)
	if err != nil {
		cleanup()
		return api.Deps{}, noop, err
	}
	deps.Auth, deps.Sessions = pipelines(st, sessions), sessions
	return deps, cleanup, nil
}

// daily runs fn now and then every 24h until ctx ends.
func daily(ctx context.Context, name string, fn func(context.Context) error) {
	every(ctx, 24*time.Hour, name, fn)
}

// every runs fn now and then every d until ctx ends.
func every(ctx context.Context, d time.Duration, name string, fn func(context.Context) error) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		if err := fn(ctx); err != nil {
			slog.Error(name+" failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
