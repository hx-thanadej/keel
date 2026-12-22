package main

import (
	"context"
	"log/slog"
	"os"
	"time"

	"github.com/hx-thanadej/keel/internal/anomaly"
	"github.com/hx-thanadej/keel/internal/budget"
	awsadapter "github.com/hx-thanadej/keel/internal/cloud/aws"
	"github.com/hx-thanadej/keel/internal/cloud/tencent"
	"github.com/hx-thanadej/keel/internal/fx"
	"github.com/hx-thanadej/keel/internal/store"
)

// fxLoop keeps ECB reference rates current: a full 3-year backfill when the
// stored history is shorter, then the daily feed every 6h.
func fxLoop(ctx context.Context, st *store.Store) {
	db := fx.DB{Store: st}
	since := time.Now().UTC().AddDate(-3, 0, 0)
	url := fx.ECBDailyURL
	if earliest, err := db.Earliest(ctx); err != nil || earliest.IsZero() || earliest.After(since.AddDate(0, 0, 7)) {
		url = fx.ECBHistoryURL
	}
	t := time.NewTicker(6 * time.Hour)
	defer t.Stop()
	for {
		if rates, err := fx.FetchECB(ctx, nil, url); err != nil {
			slog.Error("fx fetch failed", "err", err)
		} else if n, err := db.SaveRates(ctx, fx.Filter(rates, since)); err != nil {
			slog.Error("fx save failed", "err", err)
		} else {
			slog.Info("fx rates", "new", n)
			url = fx.ECBDailyURL
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func evaluateLoop(ctx context.Context, ev budget.Evaluator) {
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		evaluate(ctx, ev)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func evaluate(ctx context.Context, ev budget.Evaluator) {
	if res, err := (&anomaly.Runner{Store: ev.Service.Store}).Run(ctx); err != nil {
		slog.Error("cost anomaly scan failed", "err", err)
	} else if res.Raised+res.Resolved > 0 {
		slog.Warn("cost anomalies", "raised", res.Raised, "updated", res.Updated, "resolved", res.Resolved)
	}
	alerts, err := ev.EvaluateAll(ctx)
	if err != nil {
		slog.Error("budget evaluation failed", "err", err) // the Tenants that did not fail still alerted, below
	}
	for _, a := range alerts {
		slog.Warn("budget threshold crossed", "tenant", a.TenantID, "budget", a.Name, "basis", a.Basis, "pct", a.Pct, "value", a.Value, "currency", a.Currency)
	}
}

// startMirrors keeps native provider budgets in step with opted-in Budgets
// hourly (#39). Provider budgets alert even if Keel is down.
func startMirrors(ctx context.Context, st *store.Store, tencentMirror bool) error {
	natives := map[string]budget.Native{}
	if tencentMirror {
		natives["tencent"] = tencent.Budgets{Region: envOr("KEEL_TENCENT_REGION", "ap-bangkok"), Creds: tencentCredentials(st)}
	}
	if acct := os.Getenv("KEEL_AWS_BUDGET_ACCOUNT"); acct != "" {
		b, err := awsadapter.New(ctx, acct, os.Getenv("KEEL_AWS_BUDGET_EMAIL"))
		if err != nil {
			return err
		}
		natives["aws"] = b
	}
	if len(natives) == 0 {
		return nil
	}
	m := budget.Mirror{Service: budget.Service{Store: st}, Natives: natives, BillingCurrency: map[string]string{"tencent": "USD", "aws": "USD"}}
	go func() {
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			rep, err := m.SyncAll(ctx)
			if err != nil {
				slog.Error("budget mirror sync failed", "err", err)
			}
			for _, d := range rep.Drift {
				slog.Warn("native budget drift corrected", "detail", d)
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
