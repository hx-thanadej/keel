// Command keel-api serves the Keel control-plane API.
//
// Environment:
//
//	KEEL_ADDR           listen address (default :8080)
//	KEEL_DATABASE_URL   Postgres URL for the application role (keel_app)
//	KEEL_MIGRATE_URL    optional Postgres URL for the owner role; if set, migrations run at start
//	KEEL_BASE_URL       Keel's external URL (OIDC callback = KEEL_BASE_URL/auth/callback)
//	KEEL_COOKIE_KEY     base64 32-byte key for the login-state cookie
//	KEEL_INSECURE_COOKIES=1  drop the Secure flag (local http only)
//	KEEL_ENV            "dev" enables KEEL_DEV_PRINCIPAL
//	KEEL_DEV_PRINCIPAL  JSON Principal every request is authenticated as (dev only)
//
// Identity-provider client secrets are read from the environment variable
// named by each provider's client_secret_ref.
//
//	KEEL_DIGEST_KEY     base64 32-byte Ed25519 seed; enables hourly Activity Log sealing
//	KEEL_ARCHIVE_BUCKET   bucket for the WORM Activity Log archive (with KEEL_DIGEST_KEY)
//	KEEL_ARCHIVE_PROVIDER aws (default; S3 Object Lock, ADR-0019) | tencent (existing COS archives)
//	KEEL_ARCHIVE_REGION   bucket region, e.g. ap-southeast-1 (aws) or ap-bangkok (tencent)
//	KEEL_ARCHIVE_ENDPOINT tencent: e.g. cos.ap-bangkok.myqcloud.com; aws: optional, default s3.<region>.amazonaws.com
//	KEEL_ARCHIVE_RETENTION_DAYS  aws: COMPLIANCE retention per object, default 2555 (7 years), minimum 365
//	                    credentials are keyless: aws web identity or instance role; tencent STS
//	KEEL_TENCENT_BILL_SOURCE   cos (default: FOCUS files in a COS bucket) | api (pull DescribeBillDetail; needs only KEEL_TENCENT_PAYER_UIN) |
//	                           cost-explorer (the Cost Explorer view, for an account whose bill a distributor holds; needs KEEL_TENCENT_BILL_CURRENCY)
//	KEEL_TENCENT_BILL_MONTHS   api, cost-explorer: months to keep current, 1 to 24 (default 2: this month and last)
//	KEEL_TENCENT_BILL_BUCKET   cos: COS bucket where the payer's Bill Storage delivers FOCUS bills
//	KEEL_TENCENT_BILL_PREFIX   cos: object prefix of the FOCUS bill files
//	KEEL_TENCENT_PAYER_UIN     payer account id (FOCUS BillingAccountId)
//	KEEL_TENCENT_BILL_ROLE     name of the payer CAM role Keel's base identity assumes for bill sync and invoices
//	KEEL_TENCENT_BILL_CURRENCY api: optional ISO 4217 billing currency of the payer; a pulled line naming another blocks the month.
//	                           Unset, the currency comes from the lines' PriceUnit, and a month naming none or several blocks.
//	KEEL_TENCENT_BILL_MODE     cos: per-day (default) | cumulative (daily FOCUS files are month-to-date); confirm on first delivery
//	KEEL_TENCENT_REGION        region for billing API and COS (default ap-bangkok)
//	                           client payers (ADR-0018) are data, not env: client_payers rows on client-owned Cloud Accounts
//	KEEL_AWS_BILL_BUCKET      S3 bucket of the AWS Data Exports FOCUS 1.2 export (CSV)
//	KEEL_AWS_BILL_PREFIX      export prefix
//	KEEL_AWS_PAYER_ACCOUNT    management account id (FOCUS BillingAccountId)
//	KEEL_AWS_REGION           bucket region; credentials: AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE
//	                          client management accounts (ADR-0018) are data: client_payers rows, read through each client's role
//	KEEL_TENCENT_BUDGETS=1    mirror opted-in Budgets to Tencent Cloud budgets (payer credentials)
//	KEEL_AWS_BUDGET_ACCOUNT   mirror opted-in Budgets to AWS Budgets in this management account
//	KEEL_AWS_BUDGET_EMAIL     optional subscriber so AWS budgets also carry the thresholds
//	KEEL_PROMETHEUS     cluster=url[@tenant/project/env][,…]: per-container utilisation for rightsizing
//	KEEL_TENCENT_MEMBER_ROLE  role Keel assumes in member accounts to read Cloud Monitor (CVM utilisation)
//	KEEL_AWS_COH=1      import AWS Cost Optimization Hub recommendations (management account, web identity)
//	KEEL_WASTE_CLEANUP=1      allow deleting waste in opted-in non-prod Environments after the grace period
//	KEEL_WASTE_GRACE_DAYS     days a waste recommendation must stay open first (default 7)
//	KEEL_OPENCOST       cluster=url[,cluster=url]: per-namespace daily cost for k8s allocation rules
//	KEEL_GITHUB_OWNER   user/org whose repos' catalog-info.yaml are synced every 10 min; enables Keel's GitHub
//	                    integrations: catalog sync, decision index, governance, alert sync (Dependabot, secret and
//	                    code scanning, every 6h), Service Templates, and rightsizing, admission-policy and promotion PRs
//	KEEL_GITHUB_ORG=1   KEEL_GITHUB_OWNER is an organisation
//	KEEL_GITHUB_WEBHOOK_SECRET  signs the organisation webhook at POST /v1/webhooks/github: secret-scanning
//	                    alerts, and governance events when KEEL_GITHUB_OWNER is an organisation
//	KEEL_GITHUB_WEBHOOK_HOOK_ID  id of that webhook; every 15 min Keel asks GitHub to redeliver the failed deliveries
//	                    of the last 24h
//	KEEL_GITHUB_APP_ID, KEEL_GITHUB_APP_INSTALLATION_ID, KEEL_GITHUB_APP_PRIVATE_KEY (PEM)  the GitHub App and its
//	                    installation on KEEL_GITHUB_OWNER, required by every GitHub integration (ADR-0020). Each
//	                    caller mints its own one-hour installation token with only its permissions (#231)
//	KEEL_PDPA_REGIONS   default data region set for Tenants with no PDPA settings (default ap-bangkok,ap-southeast-7)
//	KEEL_DB_REGION      region of Keel's Postgres; unset, each PDPA residency run reports the database as not checked; see docs/runbooks/deploy-regions.md
//	KEEL_GCP_BILL_BUCKET_REGION    region of KEEL_GCP_BILL_BUCKET; required with it (PDPA residency)
//	KEEL_AZURE_BILL_EXPORT_REGION  region of the KEEL_AZURE_BILL_STORAGE_ACCOUNT holding the bill export; required with KEEL_AZURE_BILL_CONTAINER
//	KEEL_TENCENT_ORG_REGION  enables Tencent organisation discovery (e.g. ap-bangkok);
//	                    credentials: a stored connection, else TKE pod identity or CVM role (env keys only with KEEL_ENV=dev)
//	KEEL_SECRETS_KEY    base64 32-byte key sealing cloud connection keys at rest (ADR-0022); required to store a
//	                    connection, and Keel refuses to start when connections exist without it
//	KEEL_SECRETS_KEY_PREVIOUS  the key being rotated out: connections sealed with it open, and are resealed under
//	                    KEEL_SECRETS_KEY at start (docs/runbooks/connections.md)
//	                    A stored Tencent connection is Keel's base Tencent identity and only reads. Its regions, payer
//	                    and member role fill KEEL_TENCENT_ORG_REGION, KEEL_TENCENT_REGION, KEEL_TENCENT_PAYER_UIN and
//	                    KEEL_TENCENT_MEMBER_ROLE when those are unset, at start. With one, Keel starts no Tencent
//	                    write job (vending, leaked-key disable, CIC grants, TCR tokens, budget mirror, waste cleanup,
//	                    COS archive) and logs which it left off
//
// Subcommands:
//
//	keel-api digest-pubkey                 print the public key for KEEL_DIGEST_KEY
//	keel-api verify-log -tenant ID -pubkey BASE64[,BASE64...]
//	keel-api verify-archive -tenant ID -pubkey BASE64[,BASE64...]   (needs KEEL_ARCHIVE_*)
//
//	keel-api bootstrap -slug harmonyx -name HarmonyX -issuer URL -client-id ID \
//	    -client-secret-ref ENV_NAME -admin-group keel-admins [-email-domain harmonyx.co]
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/hx-thanadej/keel/internal/api"
)

// version is set at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	if len(os.Args) > 1 {
		cmds := map[string]func([]string) error{"bootstrap": bootstrap, "digest-pubkey": digestPubkey, "verify-log": verifyLog, "verify-archive": verifyArchive, "verify-evidence": verifyEvidence}
		if cmd, ok := cmds[os.Args[1]]; ok {
			if err := cmd(os.Args[2:]); err != nil {
				slog.Error(os.Args[1], "err", err)
				os.Exit(1)
			}
			return
		}
	}
	if err := run(); err != nil {
		slog.Error("keel-api", "err", err)
		os.Exit(1)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	addr := envOr("KEEL_ADDR", ":8080")
	deps, cleanup, err := buildDeps(ctx)
	if err != nil {
		return err
	}
	defer cleanup()

	srv := &http.Server{
		Addr:              addr,
		Handler:           api.NewRouter(api.Info{Version: version}, deps),
		ReadHeaderTimeout: 5 * time.Second,
	}
	errc := make(chan error, 1)
	go func() {
		slog.Info("keel-api listening", "addr", addr, "version", version, "catalog", deps.Catalog != nil)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errc <- err
		}
	}()

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return srv.Shutdown(shutdownCtx)
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
