// Package storetest gives each test a fresh, migrated Keel database, accessed
// through the real application role so row-level security is exercised.
package storetest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/url"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hx-thanadej/keel/internal/store"
)

// EnvURL names the env var holding an admin connection URL to a disposable
// Postgres server, e.g. postgres://postgres:postgres@localhost:5432/postgres.
const EnvURL = "KEEL_TEST_DATABASE_URL"

const (
	ownerRole = "keel_owner"
	appRole   = "keel_app"
	password  = "keel-test-only"
)

// New creates a database owned by keel_owner, migrates it, and returns a Store
// connected as keel_app. Skips the test if EnvURL is unset.
func New(t *testing.T) *store.Store {
	t.Helper()
	ctx := context.Background()
	adminURL, dbName := emptyDB(t)
	if err := store.Migrate(ctx, withUser(t, adminURL, ownerRole, dbName)); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	s := appStore(t, withUser(t, adminURL, appRole, dbName))
	superURLs.Store(s, superURL(t, adminURL, dbName))
	return s
}

// Replica is a second Store on s's database with its own pool, as a second
// keel-api replica would connect.
func Replica(t *testing.T, s *store.Store) *store.Store {
	t.Helper()
	u, ok := superURLs.Load(s)
	if !ok {
		t.Fatal("store not created by storetest.New")
	}
	parsed, err := url.Parse(u.(string))
	if err != nil {
		t.Fatal(err)
	}
	parsed.User = url.UserPassword(appRole, password)
	return appStore(t, parsed.String())
}

func appStore(t *testing.T, appURL string) *store.Store {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), appURL)
	if err != nil {
		t.Fatalf("app pool: %v", err)
	}
	t.Cleanup(pool.Close)
	return store.New(pool)
}

// Epoch is the start of every test service clock: years from wall time, so a
// timestamp written from the database's now() instead of the service clock
// lands far from the clock and any comparison between the two fails.
var Epoch = time.Date(2031, 1, 1, 0, 0, 0, 0, time.UTC)

// Clock returns a service clock that starts at Epoch and advances with wall
// time. Give it to every service whose timestamps it later compares.
func Clock() func() time.Time {
	start := time.Now()
	return func() time.Time { return Epoch.Add(time.Since(start)) }
}

// ClockedFindings fails t unless Findings of kind exist and every timestamp a
// writer sets on them (first_seen_at, resolved_at, overdue_at) is within a
// year before Epoch or later, so it came from the service clock (perhaps
// backdated by the test) and not the database's now().
func ClockedFindings(t *testing.T, s *store.Store, kind string) {
	t.Helper()
	rows, err := Superuser(t, s).Query(context.Background(), `SELECT fingerprint, status, first_seen_at, resolved_at, overdue_at FROM findings WHERE kind = $1`, kind)
	if err != nil {
		t.Fatal(err)
	}
	type finding struct {
		fingerprint, status string
		first               time.Time
		resolved, overdue   *time.Time
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (finding, error) {
		var f finding
		err := r.Scan(&f.fingerprint, &f.status, &f.first, &f.resolved, &f.overdue)
		return f, err
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(list) == 0 {
		t.Fatalf("no %s Findings to check", kind)
	}
	floor := Epoch.AddDate(-1, 0, 0)
	for _, f := range list {
		for col, at := range map[string]*time.Time{"first_seen_at": &f.first, "resolved_at": f.resolved, "overdue_at": f.overdue} {
			if at != nil && at.Before(floor) {
				t.Errorf("%s Finding %s (%s): %s %s is before the service clock", kind, f.fingerprint, f.status, col, at.UTC().Format(time.RFC3339))
			}
		}
	}
}

var superURLs sync.Map // *store.Store → superuser URL of its database

// Superuser connects to s's database as the admin (superuser) role, to
// simulate an attacker with full database access. Tests only.
func Superuser(t *testing.T, s *store.Store) *pgx.Conn {
	t.Helper()
	u, ok := superURLs.Load(s)
	if !ok {
		t.Fatal("store not created by storetest.New")
	}
	c, err := pgx.Connect(context.Background(), u.(string))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close(context.Background()) })
	return c
}

func superURL(t *testing.T, base, db string) string {
	t.Helper()
	u, err := url.Parse(base)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + db
	return u.String()
}

func withUser(t *testing.T, base, user, db string) string {
	t.Helper()
	u, err := url.Parse(base)
	if err != nil {
		t.Fatalf("parse %s: %v", EnvURL, err)
	}
	u.User = url.UserPassword(user, password)
	u.Path = "/" + db
	return u.String()
}

func randomHex(t *testing.T) string {
	t.Helper()
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b)
}

// Concurrent tests can race on CREATE ROLE despite IF NOT EXISTS.
func isDuplicateRole(err error) bool {
	return err != nil && (contains(err.Error(), "already exists") || contains(err.Error(), "23505"))
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// EmptyDB creates a database owned by keel_owner with no migrations applied
// and returns keel_owner's URL to it, for tests of the migrator itself.
// Skips the test if EnvURL is unset.
func EmptyDB(t *testing.T) string {
	t.Helper()
	adminURL, dbName := emptyDB(t)
	return withUser(t, adminURL, ownerRole, dbName)
}

func emptyDB(t *testing.T) (adminURL, dbName string) {
	t.Helper()
	adminURL = os.Getenv(EnvURL)
	if adminURL == "" {
		t.Skipf("%s not set; skipping database test", EnvURL)
	}
	ctx := context.Background()

	admin, err := pgx.Connect(ctx, adminURL)
	if err != nil {
		t.Fatalf("connect admin: %v", err)
	}
	defer func() { _ = admin.Close(ctx) }()

	// Roles are cluster-wide; create once, reuse across tests. Mirrors db/roles.sql.
	for _, stmt := range []string{
		`DO $$ BEGIN
		   IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '` + ownerRole + `') THEN
		     CREATE ROLE ` + ownerRole + ` LOGIN PASSWORD '` + password + `';
		   END IF;
		   IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '` + appRole + `') THEN
		     CREATE ROLE ` + appRole + ` LOGIN PASSWORD '` + password + `' NOSUPERUSER NOBYPASSRLS;
		   END IF;
		   IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keel_lookup') THEN
		     CREATE ROLE keel_lookup NOLOGIN BYPASSRLS;
		   END IF;
		   GRANT keel_lookup TO ` + ownerRole + `;
		 END $$`,
	} {
		if _, err := admin.Exec(ctx, stmt); err != nil && !isDuplicateRole(err) {
			t.Fatalf("bootstrap roles: %v", err)
		}
	}

	dbName = "keel_test_" + randomHex(t)
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+dbName+" OWNER "+ownerRole); err != nil {
		t.Fatalf("create database: %v", err)
	}
	t.Cleanup(func() {
		c, err := pgx.Connect(context.Background(), adminURL)
		if err != nil {
			t.Logf("cleanup connect: %v", err)
			return
		}
		defer func() { _ = c.Close(context.Background()) }()
		if _, err := c.Exec(context.Background(), "DROP DATABASE IF EXISTS "+dbName+" WITH (FORCE)"); err != nil {
			t.Logf("drop %s: %v", dbName, err)
		}
	})

	return adminURL, dbName
}

// ProveClientPayer registers account as its Tenant's client payer and stamps
// that Keel assumed its role, as the first successful client bill sync does
// (#261): until a Tenant has proved one, nothing is attributed to its
// client-owned accounts. The account's provider is aws or tencent.
func ProveClientPayer(t *testing.T, s *store.Store, tenant, account, provider string) {
	t.Helper()
	delivery := map[string][3]string{"tencent": {"ap-bangkok", "per-day", "focus/"}, "aws": {"us-east-1", "export-folder", "focus"}}[provider]
	if err := s.InTenant(context.Background(), tenant, func(tx pgx.Tx) error {
		if _, err := tx.Exec(context.Background(), `INSERT INTO client_payers (cloud_account_id, tenant_id, provider, region, mode, prefix) VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (cloud_account_id) DO NOTHING`, account, tenant, provider, delivery[0], delivery[1], delivery[2]); err != nil {
			return err
		}
		_, err := tx.Exec(context.Background(), `UPDATE client_payers SET last_assumed_at = now() WHERE cloud_account_id = $1`, account)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
