package main

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/hx-thanadej/keel/internal/ghapi"
	"github.com/hx-thanadej/keel/internal/ghapi/ghapitest"
	"github.com/hx-thanadej/keel/internal/templates"
)

// The permission each caller needs, from GitHub's "Permissions required for
// GitHub Apps" for every endpoint the caller uses (ADR-0020's table).
var (
	pullRequestWriter = ghapi.Permissions{"contents": "write", "pull_requests": "write", "metadata": "read"}
	wantPermissions   = map[string]ghapi.Permissions{
		"rightsizing": pullRequestWriter,
		"admission":   pullRequestWriter,
		"promotion":   pullRequestWriter,
		"alerts":      {"security_events": "read", "vulnerability_alerts": "read", "secret_scanning_alerts": "read"},
		"leaks":       {"secret_scanning_alerts": "read"},
		"templates":   {"administration": "write", "contents": "write", "metadata": "read", "organization_custom_properties": "write", "members": "read"},
		"decisions":   {"contents": "read"},
		"catalog":     {"contents": "read", "metadata": "read"},
		"catchup":     {"organization_hooks": "write"},
	}
	workflowsWrite = ghapi.Permissions{"administration": "write", "contents": "write", "metadata": "read", "organization_custom_properties": "write", "members": "read", "workflows": "write"}
	wantGovernance = map[[2]bool]ghapi.Permissions{ // [org, remediate]
		{true, false}:  {"organization_administration": "write", "organization_custom_properties": "read", "organization_plan": "read", "metadata": "read"},
		{true, true}:   {"organization_administration": "write", "organization_custom_properties": "admin", "organization_plan": "read", "administration": "write", "metadata": "read"},
		{false, false}: {"metadata": "read"},
		{false, true}:  {"administration": "write", "metadata": "read"},
	}
)

func TestEachGitHubCallerAsksOnlyForItsPermissions(t *testing.T) {
	for _, workflows := range []bool{false, true} {
		testEachCaller(t, workflows)
	}
}

func testEachCaller(t *testing.T, workflows bool) {
	for mode, wantGov := range wantGovernance {
		org, remediate := mode[0], mode[1]
		gh := ghapitest.NewServer(t, "acme", http.NotFoundHandler())
		tokens := newGitHubTokens(gh.App(), org, remediate, workflows)
		sources := map[string]*ghapi.TokenSource{
			"rightsizing": tokens.rightsizing, "admission": tokens.admission, "promotion": tokens.promotion,
			"governance": tokens.governance, "alerts": tokens.alerts, "leaks": tokens.leaks, "templates": tokens.templates,
			"decisions": tokens.decisions, "catalog": tokens.catalog, "catchup": tokens.catchup,
		}
		want := maps.Clone(wantPermissions)
		want["governance"] = wantGov
		if workflows {
			want["templates"] = workflowsWrite
		}
		if len(sources) != len(want) {
			t.Fatalf("%d token sources, %d expected", len(sources), len(want))
		}
		for name, src := range sources {
			before := len(gh.Asked())
			if _, err := src.Token(t.Context()); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			asked := gh.Asked()
			if len(asked) != before+1 {
				t.Fatalf("%s: %d mints, want 1", name, len(asked)-before)
			}
			if got := asked[len(asked)-1]; !maps.Equal(got, want[name]) {
				t.Errorf("org=%v remediate=%v workflows=%v %s asked %v, want exactly %v", org, remediate, workflows, name, got, want[name])
			}
		}
	}
}

func TestGitHubAppConfig(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	pemKey := string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)}))
	app := map[string]string{"KEEL_GITHUB_APP_ID": "123", "KEEL_GITHUB_APP_INSTALLATION_ID": "77", "KEEL_GITHUB_APP_PRIVATE_KEY": pemKey}
	for _, c := range []struct {
		name    string
		env     map[string]string
		enabled bool
		errHas  string
	}{
		{"leftover admin token", map[string]string{"KEEL_GITHUB_ADMIN_TOKEN": "ghp_x"}, false, "KEEL_GITHUB_ADMIN_TOKEN"},
		{"leftover write token", map[string]string{"KEEL_GITHUB_WRITE_TOKEN": "ghp_x"}, false, "KEEL_GITHUB_WRITE_TOKEN"},
		{"leftover token", map[string]string{"KEEL_GITHUB_TOKEN": "ghp_x"}, false, "KEEL_GITHUB_APP_ID"},
		{"leftover token beside the app", merge(app, map[string]string{"KEEL_GITHUB_OWNER": "acme", "KEEL_GITHUB_TOKEN": "ghp_x"}), true, ""},
		{"no github integration", nil, false, ""},
		{"owner without the app", map[string]string{"KEEL_GITHUB_OWNER": "acme"}, false, "KEEL_GITHUB_APP_ID"},
		{"webhook without the app", map[string]string{"KEEL_GITHUB_WEBHOOK_SECRET": "s"}, false, "KEEL_GITHUB_APP_PRIVATE_KEY"},
		{"templates without the app", map[string]string{"KEEL_TEMPLATES": "svc=acme/tpl@abc"}, false, "KEEL_GITHUB_APP_INSTALLATION_ID"},
		{"app without an owner", app, false, "KEEL_GITHUB_OWNER"},
		{"partial app", map[string]string{"KEEL_GITHUB_OWNER": "acme", "KEEL_GITHUB_APP_ID": "123"}, false, "KEEL_GITHUB_APP_PRIVATE_KEY"},
		{"bad installation id", merge(app, map[string]string{"KEEL_GITHUB_OWNER": "acme", "KEEL_GITHUB_APP_INSTALLATION_ID": "x"}), false, "KEEL_GITHUB_APP_INSTALLATION_ID"},
		{"bad key", merge(app, map[string]string{"KEEL_GITHUB_OWNER": "acme", "KEEL_GITHUB_APP_PRIVATE_KEY": "nope"}), false, "KEEL_GITHUB_APP_PRIVATE_KEY"},
		{"configured", merge(app, map[string]string{"KEEL_GITHUB_OWNER": "acme"}), true, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			for _, k := range []string{"KEEL_GITHUB_OWNER", "KEEL_GITHUB_WEBHOOK_SECRET", "KEEL_TEMPLATES", "KEEL_GITHUB_APP_ID", "KEEL_GITHUB_APP_INSTALLATION_ID", "KEEL_GITHUB_APP_PRIVATE_KEY", "KEEL_GITHUB_ADMIN_TOKEN", "KEEL_GITHUB_WRITE_TOKEN", "KEEL_GITHUB_TOKEN"} {
				t.Setenv(k, c.env[k])
			}
			got, err := githubApp(nil)
			if c.errHas != "" {
				if err == nil || !strings.Contains(err.Error(), c.errHas) {
					t.Fatalf("error %v, want one naming %s", err, c.errHas)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if (got != nil) != c.enabled {
				t.Fatalf("app %+v, want enabled=%v", got, c.enabled)
			}
			if c.enabled && (got.ID != "123" || got.Installation != 77 || got.Owner != "acme" || got.Key == nil) {
				t.Fatalf("app %+v", got)
			}
		})
	}
}

func TestLeftoverGitHubTokensWarnWithoutLeakingValues(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"KEEL_GITHUB_APP_ID": "123", "KEEL_GITHUB_APP_INSTALLATION_ID": "77", "KEEL_GITHUB_OWNER": "acme",
		"KEEL_GITHUB_APP_PRIVATE_KEY": string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})),
		"KEEL_GITHUB_ADMIN_TOKEN":     "ghp_secret_admin", "KEEL_GITHUB_WRITE_TOKEN": "ghp_secret_write", "KEEL_GITHUB_TOKEN": "ghp_secret_read",
	}
	for k, v := range env {
		t.Setenv(k, v)
	}
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	if _, err := githubApp(nil); err != nil {
		t.Fatal(err)
	}
	out := logs.String()
	for _, name := range []string{"KEEL_GITHUB_ADMIN_TOKEN", "KEEL_GITHUB_WRITE_TOKEN", "KEEL_GITHUB_TOKEN"} {
		var found bool
		for _, line := range strings.Split(out, "\n") {
			if strings.Contains(line, "level=WARN") && strings.Contains(line, "variable="+name+" ") && strings.Contains(line, "docs/runbooks/delivery.md") {
				found = true
			}
		}
		if !found {
			t.Errorf("no warning naming %s and docs/runbooks/delivery.md in logs:\n%s", name, out)
		}
	}
	for _, v := range []string{"ghp_secret_admin", "ghp_secret_write", "ghp_secret_read"} {
		if strings.Contains(out, v) {
			t.Errorf("logs contain the token value %s", v)
		}
	}
}

func merge(a, b map[string]string) map[string]string {
	out := maps.Clone(a)
	maps.Copy(out, b)
	return out
}

// No personal access token is read, configured or documented as config.
// ADR-0020 and the delivery runbook name them only for their revocation.
func TestNoGitHubPersonalAccessTokenRemains(t *testing.T) {
	names := []string{"KEEL_GITHUB_" + "ADMIN_TOKEN", "KEEL_GITHUB_" + "WRITE_TOKEN", "KEEL_GITHUB_" + "TOKEN"}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	allowed := map[string]bool{"docs/adr/0020-github-app-key-exception.md": true, "docs/runbooks/delivery.md": true, "cmd/keel-api/github.go": true, "cmd/keel-api/github_test.go": true}
	scanned := 0
	err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		if d.IsDir() {
			if d.Name() == ".git" || d.Name() == "node_modules" {
				return filepath.SkipDir
			}
			return nil
		}
		if allowed[filepath.ToSlash(rel)] {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		scanned++
		for _, n := range names {
			if strings.Contains(string(b), n) {
				t.Errorf("%s mentions %s", rel, n)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if scanned < 100 {
		t.Fatalf("scanned %d files under %s; the walk missed the repository", scanned, root)
	}
}

func TestTemplatesTokenCanWriteTheReusableWorkflow(t *testing.T) {
	gh := ghapitest.NewServer(t, "acme", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte("{}"))
	}))
	tokens := newGitHubTokens(gh.App(), true, false, true)
	git := templates.GitHub{Client: ghapi.Client{BaseURL: gh.URL, HTTP: tokens.templates.Client(gh.Server.Client())}}
	if _, err := git.PutFile(t.Context(), "acme/svc", "main", ".github/workflows/keel.yml", "ci", []byte("x")); err != nil {
		t.Fatalf("writing .github/workflows/keel.yml: %v", err)
	}
}
