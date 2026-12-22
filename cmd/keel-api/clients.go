package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/hx-thanadej/keel/internal/archive"
	"github.com/hx-thanadej/keel/internal/budget"
	"github.com/hx-thanadej/keel/internal/catalog"
	"github.com/hx-thanadej/keel/internal/clientreads"
	awsadapter "github.com/hx-thanadej/keel/internal/cloud/aws"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/rightsize"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
)

// clientBillSyncs reads client payers' bills on each provider, each through
// its client's read-only role and into its own Tenant (ADR-0018): Tencent
// payers (#182) and AWS management accounts (#183). Client payers are data:
// client_payers rows on client-owned Cloud Accounts. A broken AWS identity
// (unloadable config, access keys instead of a keyless source, or one STS
// rejects) fails the AWS sync's Ready check once per run with payers, as
// Keel's fault, and never stops the Tencent sync.
func clientBillSyncs(ctx context.Context, st *store.Store, tencentSTS string) []*cost.ClientBillSync {
	own := func(env string) []string {
		if v := os.Getenv(env); v != "" {
			return []string{v}
		}
		return nil
	}
	in := &cost.Ingester{Store: st}
	aws := &cost.ClientBillSync{Ingester: in, Provider: "aws", OwnPayers: own("KEEL_AWS_PAYER_ACCOUNT")}
	if base, err := awsadapter.Keyless(ctx); err != nil {
		aws.Ready = func(context.Context) error { return fmt.Errorf("loading Keel's AWS identity: %w", err) }
	} else {
		aws = awsClientBillSync(in, base, "", "")
	}
	return []*cost.ClientBillSync{
		tencentClientBillSync(in, tencentCredentials(st), tencentSTS),
		aws,
	}
}

// awsClientBillSync reads AWS client payers as their read-only roles,
// assumed from Keel's keyless identity. Ready has STS accept that identity
// first, so Keel's own rejected credentials are never blamed on a client's
// role. stsEndpoint and s3Endpoint override the AWS endpoints in tests.
func awsClientBillSync(in *cost.Ingester, base awsadapter.Identity, stsEndpoint, s3Endpoint string) *cost.ClientBillSync {
	var own []string
	if v := os.Getenv("KEEL_AWS_PAYER_ACCOUNT"); v != "" {
		own = []string{v}
	}
	return &cost.ClientBillSync{Ingester: in, Provider: "aws", OwnPayers: own, Connect: awsClientPayerConnect(in.Store, base, stsEndpoint, s3Endpoint),
		Ready: func(ctx context.Context) error {
			if _, err := base.Retrieve(ctx); err != nil {
				return fmt.Errorf("loading Keel's AWS identity: %w", err)
			}
			if err := awsadapter.CallerIdentity(ctx, base, stsEndpoint); err != nil {
				return fmt.Errorf("%w Keel's AWS identity: %w", cost.ErrIdentityRejected, err)
			}
			return nil
		}}
}

// tencentClientBillSync reads Tencent client payers as their read-only roles,
// assumed from Keel's base identity. Ready loads that identity and has STS
// accept it first, so Keel's own missing or rejected credentials are never
// blamed on a client's role. The SDK calls cannot be cancelled, so Ready
// returns when ctx ends and leaves the call to the SDK's own timeout.
// stsEndpoint overrides the STS host in tests.
func tencentClientBillSync(in *cost.Ingester, base common.Provider, stsEndpoint string) *cost.ClientBillSync {
	var own []string
	if v := os.Getenv("KEEL_TENCENT_PAYER_UIN"); v != "" {
		own = []string{v}
	}
	return &cost.ClientBillSync{Ingester: in, Provider: "tencent", OwnPayers: own, Connect: clientPayerConnect(in.Store, base, stsEndpoint),
		Ready: func(ctx context.Context) error {
			done := make(chan error, 1)
			go func() {
				cred, err := base.GetCredential()
				if err != nil {
					done <- fmt.Errorf("loading Keel's Tencent identity: %w", err)
					return
				}
				if _, err := tencent.CallerIdentity(cred, envOr("KEEL_TENCENT_REGION", "ap-bangkok"), stsEndpoint); err != nil {
					done <- fmt.Errorf("%w Keel's Tencent identity: %w", cost.ErrIdentityRejected, err)
					return
				}
				done <- nil
			}()
			select {
			case err := <-done:
				return err
			case <-ctx.Done():
				return fmt.Errorf("checking Keel's Tencent identity: %w", ctx.Err())
			}
		}}
}

// clientBillSyncLoop runs every client payer sync hourly.
func clientBillSyncLoop(ctx context.Context, ev budget.Evaluator, syncs []*cost.ClientBillSync, reads map[string]*clientreads.Sync) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		if syncClients(ctx, syncs, reads) {
			evaluate(ctx, ev)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// syncClients runs each provider's client bill sync, then its client reads
// for the payers that sync visited. A sync stopped by Keel's own identity
// visits no payer, so no client role is tried for reads either. It reports
// whether any bill loaded.
func syncClients(ctx context.Context, syncs []*cost.ClientBillSync, reads map[string]*clientreads.Sync) bool {
	loaded := false
	for _, cs := range syncs {
		runs, err := cs.Run(ctx)
		if err != nil {
			slog.Error("ALERT client bill sync failed", "provider", cs.Provider, "err", err)
		}
		var payers []cost.ClientPayer
		for _, r := range runs {
			slog.Info("client bill sync", "provider", cs.Provider, "tenant", r.Payer.TenantID, "payer", r.Payer.PayerID, "no_delivery", r.NoDelivery,
				"new_files", r.Report.NewFiles, "loads", len(r.Report.Loads), "not_focus", r.Report.NotFOCUS, "blocked", r.Report.Blocked)
			loaded = loaded || len(r.Report.Loads) > 0
			payers = append(payers, r.Payer)
		}
		cr := reads[cs.Provider]
		if cr == nil || len(payers) == 0 {
			continue
		}
		reports, err := cr.Run(ctx, payers)
		if err != nil {
			slog.Error("ALERT client reads failed", "provider", cs.Provider, "err", err)
		}
		for _, r := range reports {
			slog.Info("client reads", "provider", cs.Provider, "tenant", r.Payer.TenantID, "payer", r.Payer.PayerID, "budgets", r.Budgets,
				"budgets_over", r.BudgetsOver, "findings", r.Findings, "recommendations", r.Recommendations, "dropped", r.Dropped, "withdrawn", r.Withdrawn)
		}
	}
	return loaded
}

// clientReads reads client payers' Budgets, security Findings and
// Rightsizing Recommendations through their read-only roles, per provider:
// Tencent payers (#182) and AWS management accounts (#183). Without a
// keyless AWS identity there is nothing to read AWS with; the AWS bill sync
// already reports that.
func clientReads(ctx context.Context, st *store.Store) map[string]*clientreads.Sync {
	reads := map[string]*clientreads.Sync{"tencent": tencentClientReads(st, tencentCredentials(st), "", "")}
	if base, err := awsadapter.Keyless(ctx); err == nil {
		reads["aws"] = awsClientReads(st, base, "", "")
	}
	return reads
}

// tencentClientReads reads each Tencent client payer as its read-only
// role, assumed from Keel's base identity with the payer's ExternalId and a
// session limited to tencent.ReadActions: Budgets, Smart Advisor risks, and
// Cloud Monitor and CVM types for rightsizing the payer's own instances.
// Only the CVM catalogue, Tencent's public price list, is read as Keel. It
// assumes the role up front, so a role that refuses Keel fails before any
// read. stsEndpoint and endpoint override the Tencent hosts in tests.
func tencentClientReads(st *store.Store, base common.Provider, stsEndpoint, endpoint string) *clientreads.Sync {
	return &clientreads.Sync{Store: st, Provider: "tencent", Connect: func(p cost.ClientPayer) (clientreads.Reader, error) {
		grant, err := catalog.LoadClientReadRole(context.Background(), st, "tencent", p.TenantID, p.PayerID)
		if err != nil {
			return nil, &cost.RoleError{Err: err}
		}
		role, err := tencent.ReadsRole(base, grant, p.Region, stsEndpoint)
		if err != nil {
			return nil, &cost.RoleError{Err: err}
		}
		if _, err := role.GetCredential(); err != nil {
			return nil, &cost.RoleError{Err: err}
		}
		r, err := tencent.NewClientReads(role, p.PayerID, p.Region, endpoint)
		if err != nil {
			return nil, err
		}
		catalog, err := tencent.NewCVM(p.Region, base, endpoint)
		if err != nil {
			return nil, err
		}
		return tencentReader{r, clientreads.CVMRightsizing{Store: st, Tenant: p.TenantID, Payer: p.PayerID, Region: p.Region,
			Monitor: r.Monitor(), Inventory: r.Inventory(), Catalog: tencent.Catalog{API: catalog}}}, nil
	}}
}

// tencentReader is a Tencent payer's clientreads.Reader: Budgets and
// Smart Advisor findings from the payer, Recommendations from Keel's VM
// engine over what the payer's Cloud Monitor reports.
type tencentReader struct {
	*tencent.ClientReads
	cvm clientreads.CVMRightsizing
}

func (r tencentReader) Recommendations(ctx context.Context) ([]rightsize.Recommendation, error) {
	return r.cvm.Recommendations(ctx)
}

// awsClientReads reads each AWS client management account as its
// read-only role, assumed from Keel's keyless identity with the payer's
// ExternalId and a session limited to awsadapter.ReadActions. It assumes the
// role up front, so a role that refuses Keel fails before any read.
// stsEndpoint and endpoint override the AWS endpoints in tests.
func awsClientReads(st *store.Store, base awsadapter.Identity, stsEndpoint, endpoint string) *clientreads.Sync {
	return &clientreads.Sync{Store: st, Provider: "aws", Listing: awsadapter.COHSource, Connect: func(p cost.ClientPayer) (clientreads.Reader, error) {
		grant, err := catalog.LoadClientReadRole(context.Background(), st, "aws", p.TenantID, p.PayerID)
		if err != nil {
			return nil, &cost.RoleError{Err: err}
		}
		role, err := awsadapter.ReadsRole(base, grant, p.Region, stsEndpoint)
		if err != nil {
			return nil, &cost.RoleError{Err: err}
		}
		if _, _, _, err := role.Get(); err != nil {
			return nil, &cost.RoleError{Err: err}
		}
		return awsadapter.NewClientReads(role, p.PayerID, p.Region, endpoint), nil
	}}
}

// clientPayerConnect gives read-only access to a client payer's bills and
// invoice totals, as that client's read-only role assumed from Keel's base
// identity. It assumes the role up front, so a role that refuses Keel fails
// here and not mid-sync. stsEndpoint overrides the STS host in tests.
func clientPayerConnect(st *store.Store, base common.Provider, stsEndpoint string) func(cost.ClientPayer) (cost.Objects, cost.InvoiceSource, error) {
	return func(p cost.ClientPayer) (cost.Objects, cost.InvoiceSource, error) {
		grant, err := catalog.LoadClientReadRole(context.Background(), st, "tencent", p.TenantID, p.PayerID)
		if err != nil {
			return nil, nil, &cost.RoleError{Err: err}
		}
		role, err := tencent.ReadOnlyRole(base, grant, p.Region, stsEndpoint)
		if err != nil {
			return nil, nil, &cost.RoleError{Err: err}
		}
		if _, err := role.GetCredential(); err != nil {
			return nil, nil, &cost.RoleError{Err: err}
		}
		objs, err := archive.NewReader(archive.S3Config{Endpoint: "cos." + p.Region + ".myqcloud.com", Region: p.Region, Bucket: p.Bucket,
			Creds: archive.Refreshing(tencent.STS{Creds: role}, 10*time.Minute)})
		if err != nil {
			return nil, nil, err
		}
		return billObjects{objs}, tencent.Invoices{Region: p.Region, Creds: role}, nil
	}
}

// awsClientPayerConnect gives read-only access to a client management
// account's Data Exports, as that client's read-only role assumed from
// Keel's keyless identity with the payer's ExternalId. It assumes the role
// up front, so a role that refuses Keel fails here and not mid-sync. AWS
// has no invoice source, as for Keel's own AWS payer. stsEndpoint and
// s3Endpoint (scheme://host) override the AWS endpoints in tests.
func awsClientPayerConnect(st *store.Store, base awsadapter.Identity, stsEndpoint, s3Endpoint string) func(cost.ClientPayer) (cost.Objects, cost.InvoiceSource, error) {
	return func(p cost.ClientPayer) (cost.Objects, cost.InvoiceSource, error) {
		grant, err := catalog.LoadClientReadRole(context.Background(), st, "aws", p.TenantID, p.PayerID)
		if err != nil {
			return nil, nil, &cost.RoleError{Err: err}
		}
		role, err := awsadapter.ReadOnlyRole(base, grant,
			awsadapter.Export{Bucket: p.Bucket, Prefix: p.Prefix, Region: p.Region, KMSKeyARN: p.KMSKeyARN}, stsEndpoint)
		if err != nil {
			return nil, nil, &cost.RoleError{Err: err}
		}
		if _, _, _, err := role.Get(); err != nil {
			return nil, nil, &cost.RoleError{Err: err}
		}
		endpoint, insecure := "s3."+p.Region+".amazonaws.com", false
		if scheme, host, ok := strings.Cut(s3Endpoint, "://"); ok {
			endpoint, insecure = host, scheme == "http"
		}
		objs, err := archive.NewReader(archive.S3Config{Endpoint: endpoint, Insecure: insecure, Region: p.Region, Bucket: p.Bucket,
			Creds: archive.Refreshing(role, 10*time.Minute)})
		if err != nil {
			return nil, nil, err
		}
		return billObjects{objs}, nil, nil
	}
}
