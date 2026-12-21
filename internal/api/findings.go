package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/activity"
	"github.com/hx-thanadej/keel/internal/auth"
	"github.com/hx-thanadej/keel/internal/authz"
	"github.com/hx-thanadej/keel/internal/catalog"
)

// Finding is one item in a Tenant's Findings inbox.
type Finding struct {
	ID            string          `json:"id"`
	Kind          string          `json:"kind"`
	Severity      string          `json:"severity"`
	Status        string          `json:"status"`
	Title         string          `json:"title"`
	Detail        json.RawMessage `json:"detail"`
	ProjectID     *string         `json:"project_id"`
	EnvironmentID *string         `json:"environment_id"`
	OwnerTeamID   *string         `json:"owner_team_id"`
	FirstSeenAt   time.Time       `json:"first_seen_at"`
	LastSeenAt    time.Time       `json:"last_seen_at"`
	ResolvedAt    *time.Time      `json:"resolved_at"`
	Resolution    *string         `json:"resolution"`
	DueAt         *time.Time      `json:"due_at"`
	OverdueAt     *time.Time      `json:"overdue_at"`
}

const findingCols = `id::text, kind, severity, status, title, detail, project_id::text, environment_id::text, owner_team_id::text, first_seen_at, last_seen_at, resolved_at, resolution, due_at, overdue_at`

var (
	findingSeverities = []string{"critical", "high", "medium", "low"}
	findingSorts      = []string{"", "urgent", "severity", "age", "due"}
)

// findingQuery is the validated query string of the Findings inbox.
type findingQuery struct {
	status, kind, owner, severity, sort string
	overdue                             bool
	limit, offset                       int
}

func parseFindingQuery(q url.Values) (findingQuery, error) {
	fq := findingQuery{status: q.Get("status"), kind: q.Get("kind"), owner: q.Get("owner"), severity: q.Get("severity"), sort: q.Get("sort"),
		overdue: q.Get("overdue") == "true", limit: maxPage}
	if fq.status == "" {
		fq.status = "open"
	}
	if fq.status != "open" && fq.status != "resolved" && fq.status != "all" {
		return fq, errors.Join(catalog.ErrInvalid, errors.New("status is open, resolved or all"))
	}
	if fq.owner != "" && !catalog.ValidID(fq.owner) {
		return fq, errors.Join(catalog.ErrInvalid, errors.New("owner must be a team uuid"))
	}
	if fq.severity != "" && !slices.Contains(findingSeverities, fq.severity) {
		return fq, errors.Join(catalog.ErrInvalid, errors.New("severity is critical, high, medium or low"))
	}
	if !slices.Contains(findingSorts, fq.sort) {
		return fq, errors.Join(catalog.ErrInvalid, errors.New("sort is urgent, severity, age or due"))
	}
	var err error
	if fq.limit, fq.offset, err = pageParams(q, maxPage); err != nil {
		return fq, err
	}
	return fq, nil
}

// findingCounts says how many Findings each choice would show. Each count ignores its own filter and obeys the
// others, so the severity counts add up to what the kind, status and overdue filters leave, and picking a
// severity never changes the numbers next to it.
type findingCounts struct {
	Severity map[string]int `json:"severity"`
	Kind     map[string]int `json:"kind"`
	Status   map[string]int `json:"status"`
}

// findingPage is one page of the inbox with the true size of the whole: Total is every Finding that passes the
// filters, however many fit in Items.
type findingPage struct {
	Items  []Finding     `json:"items"`
	Total  int           `json:"total"`
	Limit  int           `json:"limit"`
	Offset int           `json:"offset"`
	Counts findingCounts `json:"counts"`
}

// Parameters: $1 status ('all' for any), $2 kind, $3 owner team, $4 overdue only, $5 the service clock, $6 severity.
const findingWhere = `($1 = 'all' OR status = $1) AND ($2 = '' OR kind = $2) AND ($3 = '' OR owner_team_id::text = $3)
	AND (NOT $4 OR (status = 'open' AND due_at < $5)) AND ($6 = '' OR severity = $6)`

const (
	byUrgency  = `(status = 'open' AND due_at < $5) DESC, array_position(ARRAY['critical','high','medium','low'], severity), due_at NULLS LAST, last_seen_at DESC`
	bySeverity = `array_position(ARRAY['critical','high','medium','low'], severity), (status = 'open' AND due_at < $5) DESC, due_at NULLS LAST, last_seen_at DESC`
)

// findingOrder always ends in the id, so the order is total: a page never repeats or skips a Finding.
var findingOrder = map[string]string{
	"":         byUrgency + ", id",
	"urgent":   byUrgency + ", id",
	"severity": bySeverity + ", id",
	"age":      "first_seen_at, " + byUrgency + ", id",
	"due":      "due_at NULLS LAST, " + byUrgency + ", id",
}

// findingOrderReverse is each findingOrder turned inside out: every term flipped, with NULLS LAST becoming NULLS
// FIRST. The order stays total, so reading a list backwards from its end gives the same rows as reading it forwards.
var findingOrderReverse = map[string]string{
	"":         reverseUrgency + ", id DESC",
	"urgent":   reverseUrgency + ", id DESC",
	"severity": reverseSeverity + ", id DESC",
	"age":      "first_seen_at DESC, " + reverseUrgency + ", id DESC",
	"due":      "due_at DESC NULLS FIRST, " + reverseUrgency + ", id DESC",
}

const (
	reverseUrgency  = `(status = 'open' AND due_at < $5) ASC, array_position(ARRAY['critical','high','medium','low'], severity) DESC, due_at DESC NULLS FIRST, last_seen_at ASC`
	reverseSeverity = `array_position(ARRAY['critical','high','medium','low'], severity) DESC, (status = 'open' AND due_at < $5) ASC, due_at DESC NULLS FIRST, last_seen_at ASC`
)

func queryFindings(ctx context.Context, tx pgx.Tx, fq findingQuery, now time.Time) (findingPage, error) {
	page := findingPage{Limit: fq.limit, Offset: fq.offset, Counts: findingCounts{
		Severity: map[string]int{"critical": 0, "high": 0, "medium": 0, "low": 0}, Kind: map[string]int{}, Status: map[string]int{"open": 0, "resolved": 0}}}
	// One scan counts every facet. Each facet ignores its own filter and obeys the others, so the table is grouped by
	// all three and the facets are added up from the groups, which is a few dozen rows however many Findings there are.
	rows, err := tx.Query(ctx, `SELECT severity, kind, status, count(*) FROM findings WHERE `+findingWhere+` GROUP BY 1, 2, 3`, "all", "", fq.owner, fq.overdue, now, "")
	if err != nil {
		return page, err
	}
	for rows.Next() {
		var severity, kind, status string
		var n int
		if err := rows.Scan(&severity, &kind, &status, &n); err != nil {
			rows.Close()
			return page, err
		}
		okStatus, okKind, okSeverity := fq.status == "all" || status == fq.status, fq.kind == "" || kind == fq.kind, fq.severity == "" || severity == fq.severity
		if okStatus && okKind {
			page.Counts.Severity[severity] += n
		}
		if okStatus && okSeverity {
			page.Counts.Kind[kind] += n
		}
		if okKind && okSeverity {
			page.Counts.Status[status] += n
		}
		if okStatus && okKind && okSeverity {
			page.Total += n
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return page, err
	}
	// Past the middle of the list a page is cheaper read from the end: skipping 49,980 rows means sorting all of
	// them, while taking 20 from the far end keeps only 20 in memory.
	order, limit, offset, backwards := findingOrder[fq.sort], fq.limit, fq.offset, false
	if fq.offset > page.Total/2 && fq.offset < page.Total {
		backwards = true
		order = findingOrderReverse[fq.sort]
		limit = min(fq.limit, page.Total-fq.offset)
		offset = page.Total - fq.offset - limit
	}
	rows, err = tx.Query(ctx, `SELECT `+findingCols+` FROM findings WHERE `+findingWhere+` ORDER BY `+order+` LIMIT $7 OFFSET $8`,
		fq.status, fq.kind, fq.owner, fq.overdue, now, fq.severity, limit, offset)
	if err != nil {
		return page, err
	}
	if page.Items, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Finding]); err != nil {
		return page, err
	}
	if backwards {
		slices.Reverse(page.Items)
	}
	if page.Items == nil {
		page.Items = []Finding{}
	}
	return page, nil
}

func mountFindings(mux Mux, a auth.Authenticator, c *catalog.Service, az catalog.Authorizer) {
	allow := func(r *http.Request, p auth.Principal, action, tenant string) error {
		d, err := az.Decide(r.Context(), authz.Request{Principal: p, Action: action, Resource: authz.Resource{Type: "finding", TenantID: tenant}})
		if err != nil {
			return err
		}
		if !d.Allow {
			return catalog.ErrForbidden
		}
		return nil
	}
	mux.Handle("GET /v1/tenants/{tenant}/findings", authed(a, []string{"tenant"}, func(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
		tenant := r.PathValue("tenant")
		if err := allow(r, p, "finding.read", tenant); err != nil {
			return err
		}
		fq, err := parseFindingQuery(r.URL.Query())
		if err != nil {
			return err
		}
		var page findingPage
		err = c.Store().InTenant(r.Context(), tenant, func(tx pgx.Tx) error {
			page, err = queryFindings(r.Context(), tx, fq, c.Now())
			return err
		})
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, page)
		return nil
	}))
	mux.Handle("GET /v1/tenants/{tenant}/findings/{finding}", authed(a, []string{"tenant", "finding"}, func(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
		tenant, id := r.PathValue("tenant"), r.PathValue("finding")
		if err := allow(r, p, "finding.read", tenant); err != nil {
			return err
		}
		var f []Finding
		err := c.Store().InTenant(r.Context(), tenant, func(tx pgx.Tx) error {
			rows, err := tx.Query(r.Context(), `SELECT `+findingCols+` FROM findings WHERE id = $1`, id)
			if err != nil {
				return err
			}
			f, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Finding])
			return err
		})
		if err != nil {
			return err
		}
		if len(f) == 0 {
			return catalog.ErrNotFound
		}
		writeJSON(w, http.StatusOK, f[0])
		return nil
	}))
	mux.Handle("POST /v1/tenants/{tenant}/findings/{finding}/resolve", authed(a, []string{"tenant", "finding"}, func(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
		tenant, id := r.PathValue("tenant"), r.PathValue("finding")
		if err := allow(r, p, "finding.resolve", tenant); err != nil {
			return err
		}
		var in struct{ Resolution string }
		if err := decode(r, &in); err != nil {
			return err
		}
		if in.Resolution == "" {
			return errors.Join(catalog.ErrInvalid, errors.New("resolution is required"))
		}
		var f Finding
		err := c.Store().InTenant(r.Context(), tenant, func(tx pgx.Tx) error {
			err := tx.QueryRow(r.Context(), `UPDATE findings SET status = 'resolved', resolved_at = $3, resolution = $2
				WHERE id = $1 AND status = 'open' RETURNING `+findingCols, id, in.Resolution, c.Now()).
				Scan(&f.ID, &f.Kind, &f.Severity, &f.Status, &f.Title, &f.Detail, &f.ProjectID, &f.EnvironmentID, &f.OwnerTeamID, &f.FirstSeenAt, &f.LastSeenAt, &f.ResolvedAt, &f.Resolution, &f.DueAt, &f.OverdueAt)
			if err != nil {
				return err
			}
			_, err = activity.Record(r.Context(), tx, activity.Activity{TenantID: tenant, Source: "keel/findings", Type: activity.FindingResolved,
				Subject: "finding/" + id, Operation: "ResolveFinding", Kind: activity.Update, Actor: actor(p), Outcome: activity.Success,
				Resources: []activity.Resource{{Type: "finding", UID: id}}, Why: activity.Why{Reason: in.Resolution}})
			return err
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return catalog.ErrNotFound
		}
		if err != nil {
			return err
		}
		writeJSON(w, http.StatusOK, f)
		return nil
	}))
}
