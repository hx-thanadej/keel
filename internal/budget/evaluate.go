package budget

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/activity"
)

// Alert is a newly crossed threshold.
type Alert struct {
	TenantID string `json:"tenant_id"`
	BudgetID string `json:"budget_id"`
	Name     string `json:"budget_name"`
	Month    string `json:"month"`
	Pct      string `json:"pct"`
	Basis    string `json:"basis"`
	Value    string `json:"value"`
	Budget   string `json:"month_budget"`
	Currency string `json:"currency"`
	Final    bool   `json:"data_final"`
}

// Evaluator checks every active Budget's current month after each cost load
// and hourly. Each threshold fires at most once per Budget and month.
type Evaluator struct {
	Service Service
	Now     func() time.Time
	HTTP    *http.Client
}

// EvaluateAll returns the thresholds newly crossed.
func (e Evaluator) EvaluateAll(ctx context.Context) ([]Alert, error) {
	now := time.Now
	if e.Now != nil {
		now = e.Now
	}
	asOf := now().UTC()
	var out []Alert
	err := e.Service.Store.EachTenant(ctx, func(t string) error {
		budgets, err := e.Service.List(ctx, t, "")
		if err != nil {
			return err
		}
		var errs []error
		for _, b := range budgets {
			if err := func() error {
				if b.Year != asOf.Year() {
					return nil
				}
				st, err := e.Service.Status(ctx, t, b.ID, Month, asOf)
				if err != nil {
					return err
				}
				alerts, err := e.raise(ctx, b, st)
				if err != nil {
					return err
				}
				out = append(out, alerts...)
				if b.WebhookURL != nil {
					if err := e.deliver(ctx, b, st.Final); err != nil {
						return err
					}
				}
				return nil
			}(); err != nil {
				errs = append(errs, fmt.Errorf("budget %s: %w", b.ID, err))
			}
		}
		return errors.Join(errs...)
	})
	return out, err
}

func (e Evaluator) raise(ctx context.Context, b Budget, st Status) ([]Alert, error) {
	month := rat(st.Budget)
	var out []Alert
	for _, th := range b.Thresholds {
		value := st.Actual
		if th.Basis == "forecast" {
			value = st.Forecast
		}
		limit := new(big.Rat).Mul(month, new(big.Rat).SetFloat64(th.Pct/100))
		if value == "" || rat(value).Cmp(limit) < 0 {
			continue
		}
		a := Alert{TenantID: b.TenantID, BudgetID: b.ID, Name: b.Name, Month: st.Start.Format("2006-01"), Pct: pct(th.Pct), Basis: th.Basis,
			Value: value, Budget: st.Budget, Currency: st.Currency, Final: st.Final}
		inserted := false
		err := e.Service.Store.InTenant(ctx, b.TenantID, func(tx pgx.Tx) error {
			var id string
			err := tx.QueryRow(ctx, `INSERT INTO budget_alerts (tenant_id, budget_id, month, pct, basis, value, budget_amount)
				VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric) ON CONFLICT (budget_id, month, pct, basis) DO NOTHING RETURNING id::text`,
				b.TenantID, b.ID, st.Start, th.Pct, th.Basis, value, st.Budget).Scan(&id)
			if err == pgx.ErrNoRows {
				return nil
			}
			if err != nil {
				return err
			}
			inserted = true
			_, err = activity.Record(ctx, tx, activity.Activity{TenantID: b.TenantID, Source: "keel/budget", Type: activity.BudgetThresholdCrossed,
				Subject: "budget/" + b.ID, Operation: "EvaluateBudget", Kind: activity.Other, Actor: keelActor,
				Resources: []activity.Resource{{Type: "budget", UID: b.ID}}, Outcome: activity.Success,
				StatusDetail: fmt.Sprintf("%s %s ≥ %s%% of %s %s budget for %s (data final: %v)", th.Basis, value, a.Pct, st.Budget, st.Currency, a.Month, st.Final)})
			return err
		})
		if err != nil {
			return out, err
		}
		if inserted {
			out = append(out, a)
		}
	}
	return out, nil
}

// retryFor bounds how long an undelivered alert is retried: after that it is old news.
const retryFor = "7 days"

// deliver posts the Budget's undelivered alerts to its webhook. Each is claimed before it is sent, so two replicas
// never both post one, and released again if the post fails, to be retried on the next run.
func (e Evaluator) deliver(ctx context.Context, b Budget, final bool) error {
	var pending []Alert
	var ids []string
	if err := e.Service.Store.InTenant(ctx, b.TenantID, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id::text, to_char(month, 'YYYY-MM'), pct::float8, basis, value::text, budget_amount::text FROM budget_alerts
			WHERE budget_id = $1 AND notified_at IS NULL AND crossed_at > now() - $2::interval ORDER BY crossed_at`, b.ID, retryFor)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var p float64
			a := Alert{TenantID: b.TenantID, BudgetID: b.ID, Name: b.Name, Currency: b.Currency, Final: final}
			if err := rows.Scan(&id, &a.Month, &p, &a.Basis, &a.Value, &a.Budget); err != nil {
				return err
			}
			a.Pct = pct(p)
			ids, pending = append(ids, id), append(pending, a)
		}
		return rows.Err()
	}); err != nil {
		return err
	}
	for i, a := range pending {
		claimed := false
		if err := e.Service.Store.InTenant(ctx, b.TenantID, func(tx pgx.Tx) error {
			tag, err := tx.Exec(ctx, `UPDATE budget_alerts SET notified_at = now() WHERE id = $1 AND notified_at IS NULL`, ids[i])
			claimed = tag.RowsAffected() == 1
			return err
		}); err != nil {
			return err
		}
		if !claimed {
			continue
		}
		if err := e.notify(ctx, *b.WebhookURL, a); err != nil {
			slog.Error("budget webhook failed; will retry", "budget", a.BudgetID, "err", err)
			if err := e.Service.Store.InTenant(ctx, b.TenantID, func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `UPDATE budget_alerts SET notified_at = NULL WHERE id = $1`, ids[i])
				return err
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

// notify posts the alert as JSON.
func (e Evaluator) notify(ctx context.Context, url string, a Alert) error {
	c := e.HTTP
	if c == nil {
		c = &http.Client{Timeout: 10 * time.Second}
	}
	body, _ := json.Marshal(map[string]any{"text": fmt.Sprintf("Keel budget %q: %s spend %s %s reached %s%% of the %s budget %s (%s)",
		a.Name, a.Basis, a.Value, a.Currency, a.Pct, a.Month, a.Budget, map[bool]string{true: "final data", false: "data not final"}[a.Final]), "alert": a})
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	_ = res.Body.Close()
	if res.StatusCode >= 300 {
		return fmt.Errorf("webhook answered %d", res.StatusCode)
	}
	return nil
}
