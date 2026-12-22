package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"time"

	"github.com/hx-thanadej/keel/internal/archive"
	"github.com/hx-thanadej/keel/internal/budget"
	"github.com/hx-thanadej/keel/internal/cloud/alibaba"
	"github.com/hx-thanadej/keel/internal/cloud/azure"
	"github.com/hx-thanadej/keel/internal/cloud/gcp"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/store"
	awscreds "github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
)

// startBillSync loads the Tencent payer's bill hourly, from COS FOCUS files
// or the billing API, and reconciles it against the invoice (#31–#33, #252).
func startBillSync(ctx context.Context, st *store.Store, ev budget.Evaluator) error {
	run, err := tencentBillRun(st, tencentCredentials(st), "")
	if err != nil || run == nil {
		return err
	}
	go func() {
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			// A blocked period (overlapping per-day files) or a failed pull
			// still leaves the other periods' loads to reconcile and
			// evaluate. A block errors only when it is new or its files
			// changed; its Finding stays open until the period loads.
			loads, err := run(ctx)
			if err != nil {
				slog.Error("ALERT tencent bill sync failed", "err", err)
			}
			for _, l := range loads {
				if l.Reconcile == "mismatch" {
					slog.Error("ALERT tencent bill does not reconcile with invoice", "period", l.Period.Format("2006-01"), "load", l.LoadID)
				}
			}
			if len(loads) > 0 {
				evaluate(ctx, ev)
			}
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	}()
	return nil
}

// tencentBillRun builds one run of Keel's own Tencent payer's bill sync from
// KEEL_TENCENT_BILL_SOURCE, or nil when bill sync is off. base is the
// identity that reads the bill, directly or by assuming KEEL_TENCENT_BILL_ROLE.
// endpoint overrides the STS and billing API hosts (scheme://host), for tests.
func tencentBillRun(st *store.Store, base common.Provider, endpoint string) (func(context.Context) ([]cost.SyncedLoad, error), error) {
	bucket := os.Getenv("KEEL_TENCENT_BILL_BUCKET")
	payer := os.Getenv("KEEL_TENCENT_PAYER_UIN")
	region := envOr("KEEL_TENCENT_REGION", "ap-bangkok")
	source := envOr("KEEL_TENCENT_BILL_SOURCE", "cos")
	currency := os.Getenv("KEEL_TENCENT_BILL_CURRENCY")
	switch source {
	case "cos":
		if bucket == "" {
			return nil, nil
		}
		if payer == "" {
			return nil, errors.New("KEEL_TENCENT_PAYER_UIN is required with KEEL_TENCENT_BILL_BUCKET")
		}
		if currency != "" {
			return nil, errors.New("KEEL_TENCENT_BILL_CURRENCY applies only to KEEL_TENCENT_BILL_SOURCE=api; FOCUS files name their currency")
		}
	case "api", "cost-explorer":
		if payer == "" {
			return nil, fmt.Errorf("KEEL_TENCENT_PAYER_UIN is required with KEEL_TENCENT_BILL_SOURCE=%s", source)
		}
		if source == "cost-explorer" && currency == "" {
			return nil, errors.New("KEEL_TENCENT_BILL_CURRENCY is required with KEEL_TENCENT_BILL_SOURCE=cost-explorer: the view carries no currency")
		}
		for _, v := range []string{"KEEL_TENCENT_BILL_BUCKET", "KEEL_TENCENT_BILL_PREFIX", "KEEL_TENCENT_BILL_MODE"} {
			if os.Getenv(v) != "" {
				return nil, fmt.Errorf("%s applies only to KEEL_TENCENT_BILL_SOURCE=cos; unset it with source %s", v, source)
			}
		}
		if currency != "" {
			if _, err := cost.ParseCurrency(currency); err != nil {
				return nil, fmt.Errorf("KEEL_TENCENT_BILL_CURRENCY: %w", err)
			}
		}
	default:
		return nil, fmt.Errorf("KEEL_TENCENT_BILL_SOURCE must be cos, api or cost-explorer, not %q", source)
	}
	months := 0
	if v := os.Getenv("KEEL_TENCENT_BILL_MONTHS"); v != "" {
		if source == "cos" {
			return nil, errors.New("KEEL_TENCENT_BILL_MONTHS applies only to KEEL_TENCENT_BILL_SOURCE=api or cost-explorer; FOCUS files bring their own months")
		}
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 24 {
			return nil, fmt.Errorf("KEEL_TENCENT_BILL_MONTHS must be a number from 1 to 24, not %q", v)
		}
		months = n
	}
	creds, err := billCredentials(st, base, payer, os.Getenv("KEEL_TENCENT_BILL_ROLE"), region, endpoint)
	if err != nil {
		return nil, err
	}
	invoices := tencent.Invoices{Region: region, Creds: creds, Endpoint: endpoint}
	in := &cost.Ingester{Store: st}
	if source == "api" || source == "cost-explorer" {
		var details cost.BillDetails = &tencent.BillDetails{Region: region, Creds: creds, Endpoint: endpoint, Currency: currency}
		if source == "cost-explorer" {
			details = &tencent.CostExplorer{Region: region, Creds: creds, Endpoint: endpoint, Currency: currency}
		}
		// The Cost Explorer view has no invoice to reconcile with: the distributor holds it.
		var reconcile cost.InvoiceSource = invoices
		if source == "cost-explorer" {
			reconcile = nil
		}
		bp := &cost.BillPull{Ingester: in, Provider: "tencent", BillingAccountID: payer, Invoices: reconcile, Details: details, Months: months}
		return func(ctx context.Context) ([]cost.SyncedLoad, error) {
			rep, err := bp.Run(ctx)
			slog.Info("tencent bill pull", "loads", len(rep.Loads), "unchanged", rep.Unchanged, "empty", rep.Empty, "blocked", rep.Blocked)
			return rep.Loads, err
		}, nil
	}
	objs, err := archive.NewReader(archive.S3Config{Endpoint: "cos." + region + ".myqcloud.com", Region: region, Bucket: bucket,
		Creds: archive.Refreshing(tencent.STS{Creds: creds}, 10*time.Minute)})
	if err != nil {
		return nil, err
	}
	mode := cost.PerDayFiles
	switch os.Getenv("KEEL_TENCENT_BILL_MODE") {
	case "", "per-day":
	case "cumulative":
		mode = cost.CumulativeFiles
	default:
		return nil, errors.New("KEEL_TENCENT_BILL_MODE must be per-day or cumulative")
	}
	bs := &cost.BillSync{Ingester: in, Objects: billObjects{objs}, Provider: "tencent", BillingAccountID: payer,
		Prefix: os.Getenv("KEEL_TENCENT_BILL_PREFIX"), Mode: mode, Invoices: invoices}
	return func(ctx context.Context) ([]cost.SyncedLoad, error) {
		rep, err := bs.Run(ctx)
		slog.Info("tencent bill sync", "new_files", rep.NewFiles, "loads", len(rep.Loads), "skipped", len(rep.Skipped), "not_focus", rep.NotFOCUS, "blocked", rep.Blocked)
		return rep.Loads, err
	}, nil
}

// billCredentials is the identity that reads the payer's bills and invoices.
// With a payer billing role it assumes that role from Keel's base identity,
// so payer billing access never becomes Keel's identity for other calls.
// stsEndpoint overrides the STS host, for tests.
func billCredentials(st *store.Store, base common.Provider, payer, role, region, stsEndpoint string) (common.Provider, error) {
	if role == "" {
		slog.Warn("KEEL_TENCENT_BILL_ROLE is unset; tencent bill sync reads bills with Keel's base identity")
		return base, nil
	}
	return keelRole(st, base, payer, role, region, stsEndpoint)
}

// billObjects adapts a bucket, read-only, to cost.Objects with ETag versioning.
type billObjects struct{ *archive.Reader }

func (b billObjects) ListWithETag(ctx context.Context, prefix string) ([]cost.ObjectInfo, error) {
	vs, err := b.Reader.ListWithETag(ctx, prefix)
	out := make([]cost.ObjectInfo, len(vs))
	for i, v := range vs {
		out[i] = cost.ObjectInfo{Key: v.Key, ETag: v.ETag}
	}
	return out, err
}

// startAWSBillSync loads AWS Data Exports FOCUS 1.2 (CSV) from the management
// account's S3 bucket hourly (#44). Credentials are keyless: web identity
// (AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE) or the instance role.
func startAWSBillSync(ctx context.Context, st *store.Store, ev budget.Evaluator) error {
	bucket := os.Getenv("KEEL_AWS_BILL_BUCKET")
	if bucket == "" {
		return nil
	}
	account := os.Getenv("KEEL_AWS_PAYER_ACCOUNT")
	if account == "" {
		return errors.New("KEEL_AWS_PAYER_ACCOUNT is required with KEEL_AWS_BILL_BUCKET")
	}
	region := envOr("KEEL_AWS_REGION", "us-east-1")
	objs, err := archive.NewReader(archive.S3Config{Endpoint: "s3." + region + ".amazonaws.com", Region: region, Bucket: bucket, Creds: awscreds.NewIAM("")})
	if err != nil {
		return err
	}
	bs := &cost.BillSync{Ingester: &cost.Ingester{Store: st}, Objects: billObjects{objs}, Provider: "aws", BillingAccountID: account,
		Prefix: os.Getenv("KEEL_AWS_BILL_PREFIX"), Mode: cost.LatestExportFolder}
	go func() {
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			rep, err := bs.Run(ctx)
			if err != nil {
				slog.Error("ALERT aws bill sync failed", "err", err)
			} else {
				slog.Info("aws bill sync", "new_files", rep.NewFiles, "loads", len(rep.Loads))
				if len(rep.Loads) > 0 {
					evaluate(ctx, ev)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
		}
	}()
	return nil
}

// startMultiCloudBillSync loads FOCUS exports from Azure (Blob, workload
// identity), Google Cloud (Cloud Storage, workload identity federation) and
// Alibaba Cloud (OSS, RRSA) hourly when their bucket is configured (#153).
// All three are keyless (ADR-0007).
func startMultiCloudBillSync(ctx context.Context, st *store.Store, ev budget.Evaluator) error {
	type source struct {
		provider, account string
		objects           cost.Objects
		mode              cost.FileMode
		prefix            string
	}
	var sources []source
	if c := os.Getenv("KEEL_AZURE_BILL_CONTAINER"); c != "" {
		acct, billing := os.Getenv("KEEL_AZURE_BILL_STORAGE_ACCOUNT"), os.Getenv("KEEL_AZURE_BILLING_ACCOUNT")
		if acct == "" || billing == "" {
			return errors.New("KEEL_AZURE_BILL_STORAGE_ACCOUNT and KEEL_AZURE_BILLING_ACCOUNT are required with KEEL_AZURE_BILL_CONTAINER")
		}
		auth, err := azure.FromEnv(azure.StorageScope)
		if err != nil {
			return err
		}
		sources = append(sources, source{"azure", billing, azure.Blob{Account: acct, Container: c, Auth: auth}, cost.LatestExportFolder, os.Getenv("KEEL_AZURE_BILL_PREFIX")})
	}
	if b := os.Getenv("KEEL_GCP_BILL_BUCKET"); b != "" {
		billing := os.Getenv("KEEL_GCP_BILLING_ACCOUNT")
		if billing == "" {
			return errors.New("KEEL_GCP_BILLING_ACCOUNT is required with KEEL_GCP_BILL_BUCKET")
		}
		ts, err := gcp.Keyless(ctx, gcp.ReadOnlyScope)
		if err != nil {
			return err
		}
		sources = append(sources, source{"gcp", billing, gcp.GCS{Bucket: b, Tokens: ts}, cost.LatestExportFolder, os.Getenv("KEEL_GCP_BILL_PREFIX")})
	}
	if b := os.Getenv("KEEL_ALIBABA_BILL_BUCKET"); b != "" {
		payer := os.Getenv("KEEL_ALIBABA_PAYER_ACCOUNT")
		if payer == "" {
			return errors.New("KEEL_ALIBABA_PAYER_ACCOUNT is required with KEEL_ALIBABA_BILL_BUCKET")
		}
		creds, err := alibaba.RRSAFromEnv()
		if err != nil {
			return err
		}
		// Each delivery is month-to-date in a timestamped folder.
		sources = append(sources, source{"alibaba", payer, alibaba.OSS{Bucket: b, Region: envOr("KEEL_ALIBABA_REGION", "ap-southeast-1"), Creds: creds}, cost.LatestExportFolder, os.Getenv("KEEL_ALIBABA_BILL_PREFIX")})
	}
	for _, src := range sources {
		bs := &cost.BillSync{Ingester: &cost.Ingester{Store: st}, Objects: src.objects, Provider: src.provider, BillingAccountID: src.account, Prefix: src.prefix, Mode: src.mode}
		go every(ctx, time.Hour, src.provider+" bill sync", func(ctx context.Context) error {
			rep, err := bs.Run(ctx)
			if err != nil {
				slog.Error("ALERT "+src.provider+" bill sync failed", "err", err)
				return nil
			}
			slog.Info(src.provider+" bill sync", "new_files", rep.NewFiles, "loads", len(rep.Loads))
			if len(rep.Loads) > 0 {
				evaluate(ctx, ev)
			}
			return nil
		})
	}
	return nil
}
