package utilisation

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/catalog"
)

// Cluster is a Kubernetes cluster to collect from. DefaultScope
// ("<tenant>/<project>/<env>") attributes namespaces that have no explicit
// mapping (a dedicated cluster); shared clusters rely on namespace mappings.
type Cluster struct {
	Prometheus   Prometheus
	DefaultScope string
}

// Job collects yesterday's utilisation everywhere, daily.
type Job struct {
	Store    Store
	Clusters []Cluster
	// CVM returns a collector for a member account (nil = skip CVM), Instances the instances running there.
	CVM       func(account string) (*TencentCVM, error)
	Instances func(ctx context.Context, account string) ([]string, error)
}

type scope struct {
	tenant       string
	project, env *string
}

// Run collects the given UTC day.
func (j Job) Run(ctx context.Context, day time.Time) error {
	day = time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC)
	var errs []error
	for _, c := range j.Clusters {
		if err := j.cluster(ctx, c, day); err != nil {
			errs = append(errs, fmt.Errorf("cluster %s: %w", c.Prometheus.Cluster, err))
		}
	}
	if j.CVM != nil && j.Instances != nil {
		if err := j.cvm(ctx, day); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (j Job) home(ctx context.Context) (string, error) {
	var home *string
	if err := j.Store.Store.AppPool().QueryRow(ctx, `SELECT home_tenant_id()::text`).Scan(&home); err != nil || home == nil {
		return "", errors.New("utilisation: no home tenant")
	}
	return *home, nil
}

func (j Job) cluster(ctx context.Context, c Cluster, day time.Time) error {
	sums, err := c.Prometheus.Day(ctx, day)
	if err != nil {
		return err
	}
	home, err := j.home(ctx)
	if err != nil {
		return err
	}
	// Namespace → scope from the shared-cost mappings (#35).
	mapped := map[string]scope{}
	err = j.Store.Store.InTenant(ctx, home, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT namespace, target_tenant_id::text, project_id::text, environment_id::text FROM k8s_namespace_scopes WHERE cluster = $1`, c.Prometheus.Cluster)
		if err != nil {
			return err
		}
		for rows.Next() {
			var ns string
			var s scope
			if err := rows.Scan(&ns, &s.tenant, &s.project, &s.env); err != nil {
				rows.Close()
				return err
			}
			mapped[ns] = s
		}
		rows.Close()
		return nil
	})
	if err != nil {
		return err
	}
	var def *scope
	if c.DefaultScope != "" {
		parts := strings.SplitN(c.DefaultScope, "/", 3)
		if len(parts) == 3 {
			var s scope
			if err := j.Store.Store.AppPool().QueryRow(ctx, `SELECT tenant_id::text, project_id::text, environment_id::text FROM scope_by_path($1, $2, $3)`,
				parts[0], parts[1], parts[2]).Scan(&s.tenant, &s.project, &s.env); err == nil {
				def = &s
			}
		}
	}
	type group struct {
		s    scope
		sums []Summary
	}
	groups := map[string]*group{}
	for _, x := range sums {
		s, ok := mapped[x.Namespace]
		if !ok && def != nil {
			s, ok = *def, true
		}
		if !ok {
			s = scope{tenant: home} // unattributed: kept in the home Tenant
		}
		k := s.tenant + "|" + deref(s.project) + "|" + deref(s.env)
		if groups[k] == nil {
			groups[k] = &group{s: s}
		}
		groups[k].sums = append(groups[k].sums, x)
	}
	for _, g := range groups {
		if err := j.Store.Save(ctx, g.s.tenant, g.s.project, g.s.env, g.sums); err != nil {
			return err
		}
	}
	return nil
}

// cvm collects every CVM instance each platform-owned account is running, listed from the account itself: not every
// bill names its resources. Client-owned accounts are read through the client's role (#182), never Keel's member role.
func (j Job) cvm(ctx context.Context, day time.Time) error {
	return j.Store.Store.EachTenant(ctx, func(t string) error {
		type account struct {
			id           string
			project, env *string
		}
		var accounts []account
		if err := j.Store.Store.InTenant(ctx, t, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT a.external_id, e.project_id::text, e.id::text FROM cloud_accounts a
				LEFT JOIN environments e ON e.id = a.environment_id WHERE a.provider = 'tencent' AND a.archived_at IS NULL ORDER BY a.external_id`)
			if err != nil {
				return err
			}
			accounts, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (account, error) {
				var a account
				err := r.Scan(&a.id, &a.project, &a.env)
				return a, err
			})
			return err
		}); err != nil {
			return err
		}
		ids := make([]string, len(accounts))
		for i, a := range accounts {
			ids[i] = a.id
		}
		clients, err := catalog.ClientOwned(ctx, j.Store.Store, "tencent", ids)
		if err != nil {
			return err
		}
		var errs []error
		for _, a := range accounts {
			if clients[a.id] {
				continue
			}
			if err := j.account(ctx, t, a.id, a.project, a.env, day); err != nil {
				errs = append(errs, fmt.Errorf("account %s: %w", a.id, err))
			}
		}
		return errors.Join(errs...)
	})
}

// account saves one account's instances' usage for day.
func (j Job) account(ctx context.Context, tenant, account string, project, env *string, day time.Time) error {
	ids, err := j.Instances(ctx, account)
	if err != nil || len(ids) == 0 {
		return err
	}
	col, err := j.CVM(account)
	if err != nil {
		return err
	}
	sums, err := col.Day(ctx, ids, day)
	if err != nil {
		return err
	}
	for i := range sums {
		sums[i].Account = account
	}
	return j.Store.Save(ctx, tenant, project, env, sums)
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
