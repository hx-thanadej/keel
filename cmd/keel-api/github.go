package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/hx-thanadej/keel/internal/ghapi"
	"github.com/hx-thanadej/keel/internal/githubgov"
	"github.com/hx-thanadej/keel/internal/store"
	"github.com/hx-thanadej/keel/internal/templates"
)

// startWebhookCatchup redelivers failed organisation webhook deliveries
// every 15 minutes, looking back 24 hours (#226), with an installation
// token carrying only organisation webhooks write (ADR-0020).
func startWebhookCatchup(ctx context.Context, st *store.Store, org string, tokens *ghapi.TokenSource, httpc *http.Client) error {
	hookID := os.Getenv("KEEL_GITHUB_WEBHOOK_HOOK_ID")
	if hookID == "" {
		slog.Warn("github webhook catch-up disabled: KEEL_GITHUB_WEBHOOK_HOOK_ID is unset, so failed deliveries are not redelivered")
		return nil
	}
	hook, err := strconv.ParseInt(hookID, 10, 64)
	if err != nil {
		return fmt.Errorf("KEEL_GITHUB_WEBHOOK_HOOK_ID: %w", err)
	}
	job := githubgov.Catchup{Store: st, Org: org, HookID: hook, Window: 24 * time.Hour, Pause: time.Second, HTTP: httpc, Token: tokens.Token}
	go every(ctx, 15*time.Minute, "github webhook catch-up", func(ctx context.Context) error {
		res, err := job.Run(ctx)
		slog.Info("github webhook catch-up", "attempts", res.Attempts, "missed", res.Missed, "redelivered", res.Redelivered)
		return err
	})
	return nil
}

// githubApp reads the Keel GitHub App, through which every GitHub
// integration authenticates (ADR-0020). It returns nil when no integration
// is configured, and an error naming what is missing when one is but the
// App is not, so Keel never starts with a GitHub integration silently off.
func githubApp(httpc *http.Client) (*ghapi.App, error) {
	var set, missing []string
	for _, k := range []string{"KEEL_GITHUB_APP_ID", "KEEL_GITHUB_APP_INSTALLATION_ID", "KEEL_GITHUB_APP_PRIVATE_KEY"} {
		if os.Getenv(k) == "" {
			missing = append(missing, k)
		} else {
			set = append(set, k)
		}
	}
	var enabledBy []string
	for _, k := range []string{"KEEL_GITHUB_OWNER", "KEEL_GITHUB_WEBHOOK_SECRET", "KEEL_TEMPLATES"} {
		if os.Getenv(k) != "" {
			enabledBy = append(enabledBy, k)
		}
	}
	var legacy []string
	for _, k := range []string{"KEEL_GITHUB_ADMIN_TOKEN", "KEEL_GITHUB_WRITE_TOKEN", "KEEL_GITHUB_TOKEN"} {
		if os.Getenv(k) != "" {
			legacy = append(legacy, k)
		}
	}
	owner := os.Getenv("KEEL_GITHUB_OWNER")
	switch {
	case len(set) == 0 && len(legacy) > 0:
		return nil, fmt.Errorf("%s no longer enable GitHub integrations (#231): configure the GitHub App (KEEL_GITHUB_APP_ID, KEEL_GITHUB_APP_INSTALLATION_ID, KEEL_GITHUB_APP_PRIVATE_KEY, KEEL_GITHUB_OWNER) and remove the token", strings.Join(legacy, ", "))
	case len(set) == 0 && len(enabledBy) == 0:
		return nil, nil
	case len(missing) > 0:
		return nil, fmt.Errorf("github integration (%s) needs the GitHub App: set %s", strings.Join(append(enabledBy, set...), ", "), strings.Join(missing, ", "))
	case owner == "":
		return nil, errors.New("the GitHub App needs KEEL_GITHUB_OWNER, the account its installation must be on")
	}
	for _, k := range legacy {
		slog.Warn("ignored GitHub personal access token is still set; revoke it and remove it from the environment", "variable", k, "runbook", "docs/runbooks/delivery.md#moving-from-personal-access-tokens")
	}
	inst, err := strconv.ParseInt(os.Getenv("KEEL_GITHUB_APP_INSTALLATION_ID"), 10, 64)
	if err != nil {
		return nil, fmt.Errorf("KEEL_GITHUB_APP_INSTALLATION_ID: %w", err)
	}
	key, err := ghapi.ParseAppKey([]byte(os.Getenv("KEEL_GITHUB_APP_PRIVATE_KEY")))
	if err != nil {
		return nil, fmt.Errorf("KEEL_GITHUB_APP_PRIVATE_KEY: %w", err)
	}
	return &ghapi.App{ID: os.Getenv("KEEL_GITHUB_APP_ID"), Installation: inst, Owner: owner, Key: key, HTTP: httpc}, nil
}

// githubTokens is one installation token source per GitHub caller (#231).
// Each asks only for the permissions its endpoints need, per GitHub's
// "Permissions required for GitHub Apps"; ADR-0020 maps them to endpoints.
type githubTokens struct {
	rightsizing, admission, promotion *ghapi.TokenSource
	governance, alerts, leaks         *ghapi.TokenSource
	templates, decisions, catalog     *ghapi.TokenSource
	catchup                           *ghapi.TokenSource
}

// workflows is true when Service Templates write .github/workflows/*
// (KEEL_REUSABLE_WORKFLOW set), which GitHub gates behind Workflows: write.
func newGitHubTokens(app ghapi.App, org, remediate, workflows bool) *githubTokens {
	pullRequests := ghapi.Permissions{"contents": "write", "pull_requests": "write", "metadata": "read"}
	governance := ghapi.Permissions{"metadata": "read"}
	if org {
		// GitHub lists organisation rulesets only to administration write.
		governance["organization_administration"] = "write"
		governance["organization_custom_properties"] = "read"
		governance["organization_plan"] = "read"
	}
	if remediate {
		governance["administration"] = "write"
		if org {
			governance["organization_custom_properties"] = "admin"
		}
	}
	templates := ghapi.Permissions{"administration": "write", "contents": "write", "metadata": "read",
		"organization_custom_properties": "write", "members": "read"}
	if workflows {
		templates["workflows"] = "write"
	}
	return &githubTokens{
		rightsizing: app.Source(pullRequests),
		admission:   app.Source(pullRequests),
		promotion:   app.Source(pullRequests),
		governance:  app.Source(governance),
		alerts:      app.Source(ghapi.Permissions{"security_events": "read", "vulnerability_alerts": "read", "secret_scanning_alerts": "read"}),
		leaks:       app.Source(ghapi.Permissions{"secret_scanning_alerts": "read"}),
		templates:   app.Source(templates),
		decisions:   app.Source(ghapi.Permissions{"contents": "read"}),
		catalog:     app.Source(ghapi.Permissions{"contents": "read", "metadata": "read"}),
		catchup:     app.Source(ghapi.Permissions{"organization_hooks": "write"}),
	}
}

// githubPolicy is keel-github@1 with KEEL_GITHUB_REQUIRED_CHECKS and
// KEEL_GITHUB_ALLOWED_ACTIONS.
func githubPolicy() githubgov.Policy {
	var checks []string
	for _, c := range strings.Split(os.Getenv("KEEL_GITHUB_REQUIRED_CHECKS"), ",") {
		if c = strings.TrimSpace(c); c != "" {
			checks = append(checks, c)
		}
	}
	policy := githubgov.Default(checks)
	for _, p := range strings.Split(os.Getenv("KEEL_GITHUB_ALLOWED_ACTIONS"), ",") {
		if p = strings.TrimSpace(p); p != "" {
			policy.Actions.AllowedPatterns = append(policy.Actions.AllowedPatterns, p)
		}
	}
	return policy
}

// templateCreator configures Service Templates (#92) from
// KEEL_TEMPLATES="name=owner/repo@sha,..." in the KEEL_GITHUB_OWNER org.
func templateCreator(st *store.Store, gh *githubTokens, httpc *http.Client) (*templates.Creator, error) {
	raw := os.Getenv("KEEL_TEMPLATES")
	if raw == "" || gh == nil {
		return nil, nil
	}
	c := &templates.Creator{Store: st, Git: templates.GitHub{Client: ghapi.Client{HTTP: gh.templates.Client(httpc)}}, Org: os.Getenv("KEEL_GITHUB_OWNER"),
		ReusableWorkflow: os.Getenv("KEEL_REUSABLE_WORKFLOW"), KeelURL: os.Getenv("KEEL_BASE_URL"), Templates: map[string]templates.Template{},
		AgeProd: os.Getenv("KEEL_SOPS_AGE_PROD"), AgeNonProd: os.Getenv("KEEL_SOPS_AGE_NONPROD")}
	for _, kv := range strings.Split(raw, ",") {
		name, rest, ok := strings.Cut(strings.TrimSpace(kv), "=")
		repo, ref, _ := strings.Cut(rest, "@")
		if !ok || name == "" || !strings.Contains(repo, "/") {
			return nil, fmt.Errorf("KEEL_TEMPLATES entry %q is not name=owner/repo@sha", kv)
		}
		c.Templates[name] = templates.Template{Name: name, Repo: repo, Ref: ref}
	}
	return c, nil
}
