package utilisation_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/store/storetest"
	"github.com/hx-thanadej/keel/internal/utilisation"
)

// A bill source that names no resources must not mean no servers: they are listed from each account.
func TestCVMUsageIsCollectedForTheServersEachAccountRuns(t *testing.T) {
	s := storetest.New(t)
	ctx := context.Background()
	home, err := s.CreateTenant(ctx, "harmonyx", "HarmonyX", true)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.InTenant(ctx, home, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO cloud_accounts (tenant_id, provider, external_id, name) VALUES ($1, 'tencent', '111', 'a'), ($1, 'tencent', '222', 'no-access')`, home)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	job := utilisation.Job{Store: utilisation.Store{Store: s},
		Instances: func(_ context.Context, account string) ([]string, error) {
			if account == "222" {
				return nil, errors.New("role not exist")
			}
			return []string{"ins-1"}, nil
		},
		CVM: func(string) (*utilisation.TencentCVM, error) {
			return &utilisation.TencentCVM{API: &fakeMonitor{}}, nil
		},
	}
	err = job.Run(ctx, time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC))
	if err == nil {
		t.Error("the account that cannot be read should be reported")
	}
	var account string
	if err := s.InTenant(ctx, home, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT labels->>'account' FROM utilisation_daily WHERE resource_id = 'ins-1' AND metric = 'cpu_pct'`).Scan(&account)
	}); err != nil {
		t.Fatalf("no usage saved for the server: %v", err)
	}
	if account != "111" {
		t.Errorf("account %q, want 111", account)
	}
}
