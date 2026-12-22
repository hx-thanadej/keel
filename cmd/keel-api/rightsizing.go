package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/hx-thanadej/keel/internal/apply"
	awsadapter "github.com/hx-thanadej/keel/internal/cloud/aws"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/cost"
	"github.com/hx-thanadej/keel/internal/rightsize"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/utilisation"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
)

// startOpenCost pulls per-namespace daily cost from each shared cluster's
// OpenCost every 6h (last 3 days, so late data settles) for k8s rules (#35).
func startOpenCost(ctx context.Context, st *store.Store) error {
	raw := os.Getenv("KEEL_OPENCOST")
	if raw == "" {
		return nil
	}
	clusters := map[string]string{}
	for _, kv := range strings.Split(raw, ",") {
		name, url, ok := strings.Cut(strings.TrimSpace(kv), "=")
		if !ok || name == "" || url == "" {
			return fmt.Errorf("KEEL_OPENCOST entry %q is not cluster=url", kv)
		}
		clusters[name] = strings.TrimSuffix(url, "/")
	}
	rules := cost.Rules{Store: st}
	go func() {
		t := time.NewTicker(6 * time.Hour)
		defer t.Stop()
		for {
			var home *string
			if err := st.AppPool().QueryRow(ctx, `SELECT home_tenant_id()::text`).Scan(&home); err == nil && home != nil {
				now := time.Now().UTC()
				to := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
				for name, url := range clusters {
					days, err := cost.FetchOpenCost(ctx, nil, url, to.AddDate(0, 0, -3), to)
					if err != nil {
						slog.Error("opencost fetch failed", "cluster", name, "err", err)
						continue
					}
					for day, costs := range days {
						if _, err := rules.SaveNamespaceCosts(ctx, *home, name, day, costs); err != nil {
							slog.Error("opencost save failed", "cluster", name, "err", err)
						}
					}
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

// startUtilisation collects rightsizing evidence (#68): a 14-day backfill at
// start, then every 6h the last two days (late samples settle).
func startUtilisation(ctx context.Context, st *store.Store, prs *apply.Applier, wasteCleanup bool) error {
	job := utilisation.Job{Store: utilisation.Store{Store: st}}
	if raw := os.Getenv("KEEL_PROMETHEUS"); raw != "" {
		for _, kv := range strings.Split(raw, ",") {
			name, rest, ok := strings.Cut(strings.TrimSpace(kv), "=")
			if !ok || name == "" || rest == "" {
				return fmt.Errorf("KEEL_PROMETHEUS entry %q is not cluster=url[@tenant/project/env]", kv)
			}
			url, scope, _ := strings.Cut(rest, "@")
			job.Clusters = append(job.Clusters, utilisation.Cluster{Prometheus: utilisation.Prometheus{Cluster: name, URL: url}, DefaultScope: scope})
		}
	}
	if role := os.Getenv("KEEL_TENCENT_MEMBER_ROLE"); role != "" {
		region, base := envOr("KEEL_TENCENT_REGION", "ap-bangkok"), tencentCredentials(st)
		job.CVM = tencentCVMUtilisation(st, base, role, region, "")
		job.Instances = tencentInstances(st, base, role, region, "")
	}
	if len(job.Clusters) == 0 && job.CVM == nil && os.Getenv("KEEL_AWS_COH") != "1" {
		return nil // nothing to collect and no recommender to import from
	}
	go func() {
		today := time.Now().UTC()
		for d := 14; d >= 1; d-- {
			if err := job.Run(ctx, today.AddDate(0, 0, -d)); err != nil {
				slog.Error("utilisation backfill", "day", today.AddDate(0, 0, -d).Format("2006-01-02"), "err", err)
			}
		}
		rightsizeAll(ctx, st, prs, wasteCleanup)
		t := time.NewTicker(6 * time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
			}
			now := time.Now().UTC()
			for _, d := range []int{2, 1} {
				if err := job.Run(ctx, now.AddDate(0, 0, -d)); err != nil {
					slog.Error("utilisation collection", "err", err)
				}
			}
			rightsizeAll(ctx, st, prs, wasteCleanup)
		}
	}()
	return nil
}

// rightsizeAll runs Keel's rightsizing engines over fresh utilisation, and
// syncs rightsizing pull requests when prs is set.
func rightsizeAll(ctx context.Context, st *store.Store, prs *apply.Applier, wasteCleanup bool) {
	if prs != nil {
		if res, err := prs.Sync(ctx); err != nil {
			slog.Error("rightsizing PR sync", "err", err)
		} else if res.Applied+res.Reopened > 0 {
			slog.Info("rightsizing PRs", "applied", res.Applied, "reopened", res.Reopened)
		}
	}
	k8s := rightsize.K8sEngine{Service: rightsize.Service{Store: st}, Utilisation: utilisation.Store{Store: st}}
	if res, err := k8s.Run(ctx); err != nil {
		slog.Error("k8s rightsizing failed", "err", err)
	} else {
		slog.Info("k8s rightsizing", "raised", res.Raised, "kept", res.Kept, "skipped", res.Skipped)
	}
	if os.Getenv("KEEL_AWS_COH") == "1" {
		if c, err := awsadapter.NewCOH(ctx); err != nil {
			slog.Error("aws cost optimization hub", "err", err)
		} else if res, err := (rightsize.Service{Store: st}).ImportListing(ctx, awsadapter.COHSource, c.List); err != nil {
			slog.Error("aws recommendations import", "err", err)
		} else {
			slog.Info("aws recommendations", "raised", res.Raised, "kept", res.Kept, "unowned", res.Unowned, "withdrawn", res.Withdrawn)
		}
	}
	if res, err := (rightsize.OffHoursEngine{Service: rightsize.Service{Store: st}}).Run(ctx); err != nil {
		slog.Error("off-hours scheduling failed", "err", err)
	} else {
		slog.Info("off-hours scheduling", "raised", res.Raised, "kept", res.Kept, "skipped", res.Skipped)
	}
	if res, err := (rightsize.K8sOffHoursEngine{Service: rightsize.Service{Store: st}}).Run(ctx); err != nil {
		slog.Error("k8s off-hours scheduling failed", "err", err)
	} else {
		slog.Info("k8s off-hours scheduling", "raised", res.Raised, "kept", res.Kept, "skipped", res.Skipped)
	}
	// Realised savings and regressions; advice from engines below is seen on the next run.
	if res, err := (rightsize.Tracker{Service: rightsize.Service{Store: st}}).Run(ctx); err != nil {
		slog.Error("savings tracker failed", "err", err)
	} else {
		slog.Info("savings tracker", "updated", res.Updated, "waiting", res.Waiting, "regressions", res.Regressions)
	}
	role := os.Getenv("KEEL_TENCENT_MEMBER_ROLE")
	if role == "" {
		return
	}
	region := envOr("KEEL_TENCENT_REGION", "ap-bangkok")
	base := tencentCredentials(st)
	catAPI, err := tencent.NewCVM(region, base, "")
	if err != nil {
		slog.Error("cvm catalogue", "err", err)
		return
	}
	vm := rightsize.VMEngine{Service: rightsize.Service{Store: st}, Catalog: tencent.Catalog{API: catAPI}, Region: region,
		PreferFamily: os.Getenv("KEEL_RIGHTSIZE_VM_FAMILY"),
		Inventory: func(account string) rightsize.Inventory {
			creds, err := keelRole(st, base, account, role, region, "")
			if err != nil {
				return failingInventory{err}
			}
			api, err := tencent.NewCVM(region, creds, "")
			if err != nil {
				return failingInventory{err}
			}
			return tencent.Inventory{API: api}
		}}
	if res, err := vm.Run(ctx); err != nil {
		slog.Error("cvm rightsizing failed", "err", err)
	} else {
		slog.Info("cvm rightsizing", "raised", res.Raised, "kept", res.Kept, "skipped", res.Skipped)
	}
	grace, _ := strconv.Atoi(envOr("KEEL_WASTE_GRACE_DAYS", "7"))
	waste := rightsize.WasteEngine{Service: rightsize.Service{Store: st}, GraceDays: max(grace, 1), CleanupEnabled: wasteCleanup,
		Scanner: tencentWasteScanner(st, base, role, region, ""), ListPrice: tencentListPrice(st, base, tencent.Catalog{API: catAPI}, role, region, "")}
	if res, err := waste.Run(ctx); err != nil {
		slog.Error("waste scan failed", "err", err)
	} else {
		slog.Info("waste", "raised", res.Raised, "kept", res.Kept, "deleted", res.Deleted, "errors", res.Errors)
	}
}

// tencentCVMUtilisation reads each member account's Cloud Monitor through
// Keel's member role there, one role per account so its session is reused.
// stsEndpoint overrides the STS host, for tests.
func tencentCVMUtilisation(st *store.Store, base common.Provider, role, region, stsEndpoint string) func(string) (*utilisation.TencentCVM, error) {
	roles := map[string]*tencent.KeelRole{}
	return func(account string) (*utilisation.TencentCVM, error) {
		r, ok := roles[account]
		if !ok {
			var err error
			if r, err = keelRole(st, base, account, role, region, stsEndpoint); err != nil {
				return nil, err
			}
			roles[account] = r
		}
		api, err := tencent.NewMonitor(region, r)
		if err != nil {
			return nil, err
		}
		return &utilisation.TencentCVM{API: api}, nil
	}
}

// tencentInstances lists a member account's instances through Keel's member role there. stsEndpoint overrides the STS
// host, for tests.
func tencentInstances(st *store.Store, base common.Provider, role, region, stsEndpoint string) func(context.Context, string) ([]string, error) {
	return func(ctx context.Context, account string) ([]string, error) {
		creds, err := keelRole(st, base, account, role, region, stsEndpoint)
		if err != nil {
			return nil, err
		}
		api, err := tencent.NewCVM(region, creds, "")
		if err != nil {
			return nil, err
		}
		return tencent.Inventory{API: api}.List(ctx)
	}
}

// tencentListPrice is what an instance costs a month at list price, read from its account. The catalogue is fetched
// once per scan.
func tencentListPrice(st *store.Store, base common.Provider, catalog rightsize.Catalog, role, region, stsEndpoint string) func(context.Context, string, string) (float64, error) {
	var prices map[string]float64
	return func(ctx context.Context, account, instance string) (float64, error) {
		creds, err := keelRole(st, base, account, role, region, stsEndpoint)
		if err != nil {
			return 0, err
		}
		api, err := tencent.NewCVM(region, creds, "")
		if err != nil {
			return 0, err
		}
		types, err := tencent.Inventory{API: api}.InstanceTypes(ctx, region, []string{instance})
		if err != nil {
			return 0, err
		}
		if prices == nil {
			all, err := catalog.Types(ctx, region)
			if err != nil {
				return 0, err
			}
			prices = map[string]float64{}
			for _, t := range all {
				prices[t.Name] = t.HourlyPrice
			}
		}
		return prices[types[instance]] * 730, nil
	}
}

// tencentWasteScanner scans and cleans each member account through Keel's
// member role there. stsEndpoint overrides the STS host, for tests.
func tencentWasteScanner(st *store.Store, base common.Provider, role, region, stsEndpoint string) func(string) (rightsize.WasteScanner, rightsize.Cleaner, error) {
	return func(account string) (rightsize.WasteScanner, rightsize.Cleaner, error) {
		r, err := keelRole(st, base, account, role, region, stsEndpoint)
		if err != nil {
			return nil, nil, err
		}
		w, err := tencent.NewWaste(region, r)
		return w, w, err
	}
}

type failingInventory struct{ err error }

func (f failingInventory) InstanceTypes(context.Context, string, []string) (map[string]string, error) {
	return nil, f.err
}
