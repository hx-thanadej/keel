// Package applytest builds a Keel store, a right-sizing recommendation and an
// Applier in front of a fake GitHub, so the apply path is tested the way it
// runs: through the GitHub App, not around it.
package applytest

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/apply"
	"github.com/hx-thanadej/keel/internal/ghapi"
	"github.com/hx-thanadej/keel/internal/ghapi/ghapitest"
	"github.com/hx-thanadej/keel/internal/rightsize"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/store/storetest"
)

// FakeGitHub keeps one repo "hx/tat-crm" in memory.
type FakeGitHub struct {
	mu       sync.Mutex
	Files    map[string]string // path → content on main
	Branches map[string]map[string]string
	PRs      []map[string]any
}

// Handler serves the repository over the GitHub API.
func (f *FakeGitHub) Handler(t *testing.T) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /repos/hx/tat-crm", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"default_branch": "main"})
	})
	mux.HandleFunc("GET /repos/hx/tat-crm/git/trees/main", func(w http.ResponseWriter, _ *http.Request) {
		var tree []map[string]string
		for _, p := range slices.Sorted(maps.Keys(f.Files)) { // GitHub returns trees path-sorted
			tree = append(tree, map[string]string{"path": p, "type": "blob"})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"tree": tree})
	})
	mux.HandleFunc("GET /repos/hx/tat-crm/contents/{path...}", func(w http.ResponseWriter, r *http.Request) {
		c, ok := f.Files[r.PathValue("path")]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"content": base64.StdEncoding.EncodeToString([]byte(c)), "encoding": "base64", "sha": "sha-" + r.PathValue("path")})
	})
	mux.HandleFunc("GET /repos/hx/tat-crm/git/ref/heads/main", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"object": map[string]string{"sha": "main-sha"}})
	})
	mux.HandleFunc("POST /repos/hx/tat-crm/git/refs", func(w http.ResponseWriter, r *http.Request) {
		var in map[string]string
		_ = json.NewDecoder(r.Body).Decode(&in)
		f.mu.Lock()
		f.Branches[strings.TrimPrefix(in["ref"], "refs/heads/")] = map[string]string{}
		f.mu.Unlock()
		w.WriteHeader(http.StatusCreated)
	})
	mux.HandleFunc("PUT /repos/hx/tat-crm/contents/{path...}", func(w http.ResponseWriter, r *http.Request) {
		var in map[string]string
		_ = json.NewDecoder(r.Body).Decode(&in)
		b, _ := base64.StdEncoding.DecodeString(in["content"])
		_, onMain := f.Files[r.PathValue("path")]
		if in["sha"] != "sha-"+r.PathValue("path") && (onMain || in["sha"] != "") { // no sha creates a file
			http.Error(w, "sha mismatch", http.StatusConflict)
			return
		}
		f.mu.Lock()
		f.Branches[in["branch"]][r.PathValue("path")] = string(b)
		f.mu.Unlock()
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("POST /repos/hx/tat-crm/pulls", func(w http.ResponseWriter, r *http.Request) {
		var in map[string]any
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &in)
		f.mu.Lock()
		in["number"] = len(f.PRs) + 1
		in["html_url"] = "https://github.com/hx/tat-crm/pull/" + string(rune('0'+len(f.PRs)+1))
		in["state"], in["merged"] = "open", false
		f.PRs = append(f.PRs, in)
		f.mu.Unlock()
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(in)
	})
	mux.HandleFunc("GET /repos/hx/tat-crm/pulls/{n}", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		_ = json.NewEncoder(w).Encode(f.PRs[0])
	})
	return mux
}

// Deploy is a Deployment manifest the right-sizing PR can patch.
const Deploy = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: tat-crm-prod
spec:
  template:
    spec:
      containers:
        - name: app
          image: api
          resources:
            requests:
              cpu: 2000m
              memory: 4096Mi
`

// World is a Keel store with one Tenant, one right-sizing recommendation and an Applier wired to a fake GitHub.
type World struct {
	Store   *store.Store
	Applier apply.Applier
	GH      *FakeGitHub
	Tenant  string
	Rec     string // the recommendation's id
}

// New builds the world. repo is the Service's repository URL, empty for none.
func New(t *testing.T, files map[string]string, repo string) World {
	t.Helper()
	ctx := context.Background()
	s := storetest.New(t)
	home, _ := s.CreateTenant(ctx, "harmonyx", "HarmonyX", true)
	tat, _ := s.CreateTenant(ctx, "tat", "TAT", false)
	var team, project string
	_ = s.InTenant(ctx, home, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `INSERT INTO teams (tenant_id, slug, name) VALUES ($1, 'crm', 'CRM') RETURNING id`, home).Scan(&team)
	})
	if err := s.InTenant(ctx, tat, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO projects (tenant_id, team_id, slug, name) VALUES ($1, $2, 'tat-crm', 'TAT CRM') RETURNING id`, tat, team).Scan(&project); err != nil {
			return err
		}
		if repo == "" {
			return nil
		}
		_, err := tx.Exec(ctx, `INSERT INTO services (tenant_id, project_id, team_id, slug, name, repository) VALUES ($1, $2, $3, 'api', 'API', $4)`, tat, project, team, repo)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	gh := &FakeGitHub{Files: files, Branches: map[string]map[string]string{}}
	srv := ghapitest.NewServer(t, "acme", gh.Handler(t))
	recs := rightsize.Service{Store: s}
	r, _, err := recs.Upsert(ctx, tat, rightsize.Recommendation{Source: "engine:k8s", Provider: "k8s", ResourceID: "tke/tat-crm-prod/api/app", ResourceType: "k8s_workload",
		ProjectID: &project, Action: "resize_requests", Current: map[string]any{"cpu": "2000m", "memory": "4096Mi"}, Recommended: map[string]any{"cpu": "410m", "memory": "1531Mi"},
		Evidence: map[string]any{"workload": "api", "namespace": "tat-crm-prod", "container": "app", "lookback_days": 21, "replicas": 2}, MonthlySavings: "21516.00", Currency: "THB", Confidence: 0.9})
	if err != nil {
		t.Fatal(err)
	}
	return World{Store: s, Applier: apply.Applier{Recs: recs, Git: apply.GitHub{BaseURL: srv.URL, Client: srv.Client(ghapi.Permissions{"contents": "write", "pull_requests": "write", "metadata": "read"})}}, GH: gh, Tenant: tat, Rec: r.ID}
}
