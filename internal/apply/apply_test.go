package apply_test

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/hx-thanadej/keel/internal/activity"
	"github.com/hx-thanadej/keel/internal/apply"
	"github.com/hx-thanadej/keel/internal/apply/applytest"
	"github.com/hx-thanadej/keel/internal/rightsize"
)

// setup keeps the shape these tests were written with.
func setup(t *testing.T, files map[string]string, repo string) (apply.Applier, *applytest.FakeGitHub, string, string) {
	t.Helper()
	w := applytest.New(t, files, repo)
	return w.Applier, w.GH, w.Tenant, w.Rec
}

const deploy = applytest.Deploy

var by = activity.Actor{Type: activity.ActorHuman, UID: "user:lead@harmonyx.co"}

func TestApplyOpensPullRequestThenTracksMerge(t *testing.T) {
	a, gh, tat, id := setup(t, map[string]string{"k8s/prod/api.yaml": deploy, "README.md": "x", "k8s/prod/other.yaml": "kind: ConfigMap\n"}, "https://github.com/hx/tat-crm")
	ctx := context.Background()
	url, err := a.Apply(ctx, tat, id, by)
	if err != nil {
		t.Fatal(err)
	}
	if url != "https://github.com/hx/tat-crm/pull/1" || len(gh.PRs) != 1 {
		t.Fatalf("url %s prs %d", url, len(gh.PRs))
	}
	branch := "keel/rightsize-" + id[len(id)-8:]
	got := gh.Branches[branch]["k8s/prod/api.yaml"]
	if !strings.Contains(got, "cpu: 410m") || !strings.Contains(got, "memory: 1531Mi") {
		t.Fatalf("committed file:\n%s", got)
	}
	if body := gh.PRs[0]["body"].(string); !strings.Contains(body, "21516.00 THB/month") || gh.PRs[0]["base"] != "main" || gh.PRs[0]["head"] != branch {
		t.Fatalf("pr %+v", gh.PRs[0])
	}
	// Applying again returns the same PR.
	if again, _ := a.Apply(ctx, tat, id, by); again != url || len(gh.PRs) != 1 {
		t.Fatal("re-apply opened another PR")
	}
	r, _ := a.Recs.Get(ctx, tat, id)
	if r.State != "accepted" || r.PRURL == nil {
		t.Fatalf("state %s pr %v", r.State, r.PRURL)
	}
	// Merge → applied.
	gh.PRs[0]["merged"], gh.PRs[0]["state"] = true, "closed"
	res, err := a.Sync(ctx)
	if err != nil || res.Applied != 1 {
		t.Fatalf("sync %+v %v", res, err)
	}
	r, _ = a.Recs.Get(ctx, tat, id)
	if r.State != "applied" {
		t.Fatalf("state after merge %s", r.State)
	}
}

func TestClosedPullRequestReopens(t *testing.T) {
	a, gh, tat, id := setup(t, map[string]string{"api.yaml": deploy}, "https://github.com/hx/tat-crm")
	ctx := context.Background()
	if _, err := a.Apply(ctx, tat, id, by); err != nil {
		t.Fatal(err)
	}
	gh.PRs[0]["state"] = "closed"
	res, err := a.Sync(ctx)
	if err != nil || res.Reopened != 1 {
		t.Fatalf("sync %+v %v", res, err)
	}
	if r, _ := a.Recs.Get(ctx, tat, id); r.State != "open" || r.PRURL != nil {
		t.Fatalf("after close: %s %v", r.State, r.PRURL)
	}
}

func TestUnsupportedLayoutsSayApplyManually(t *testing.T) {
	ctx := context.Background()
	a, _, tat, id := setup(t, map[string]string{"api.yaml": deploy}, "")
	if _, err := a.Apply(ctx, tat, id, by); !errors.Is(err, apply.ErrUnsupported) || !strings.Contains(err.Error(), "catalog-info.yaml") {
		t.Fatalf("no service repo: %v", err)
	}
	helm := "replicaCount: 2\nresources:\n  requests:\n    cpu: {{ .Values.cpu }}\n"
	a, _, tat, id = setup(t, map[string]string{"chart/templates/deployment.yaml": "kind: Deployment\nmetadata:\n  name: {{ include \"api\" . }}\n", "values.yaml": helm}, "https://github.com/hx/tat-crm")
	if _, err := a.Apply(ctx, tat, id, by); !errors.Is(err, apply.ErrUnsupported) || !strings.Contains(err.Error(), "Helm") {
		t.Fatalf("helm repo: %v", err)
	}
}

func TestApplyScheduleAddsScaledObjectBesideDeployment(t *testing.T) {
	ctx := context.Background()
	dev := strings.Replace(deploy, "tat-crm-prod", "tat-crm", 1)
	a, gh, tat, resize := setup(t, map[string]string{"k8s/dev/api.yaml": dev, "k8s/dev/other.yaml": "kind: ConfigMap\n"}, "https://github.com/hx/tat-crm")
	project := mustGet(t, a, tat, resize).ProjectID
	r := scheduleRec(t, a, tat, project, environment(t, a, tat, *project, "dev"), "tat-crm")
	url, err := a.Apply(ctx, tat, r.ID, by)
	if err != nil {
		t.Fatal(err)
	}
	branch := gh.Branches["keel/offhours-"+r.ID[len(r.ID)-8:]]
	if url == "" || len(branch) != 1 {
		t.Fatalf("url %q branch files %v", url, branch)
	}
	if _, touched := branch["k8s/dev/api.yaml"]; touched {
		t.Fatal("the Deployment manifest was changed")
	}
	want := `apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: api-offhours
  namespace: tat-crm
spec:
  scaleTargetRef:
    name: api
  minReplicaCount: 0
  triggers:
    - type: cron
      metadata:
        timezone: Asia/Bangkok
        start: 0 8 * * 1-5
        end: 0 18 * * 1-5
        desiredReplicas: "2"
`
	if got := branch["k8s/dev/keda-offhours-api.yaml"]; got != want {
		t.Fatalf("ScaledObject:\n%s", got)
	}
	body := gh.PRs[0]["body"].(string)
	if !strings.Contains(body, "KEDA installed in the cluster") || !strings.Contains(body, "only if node autoscaling") || !strings.Contains(body, "100.00 THB/month") {
		t.Fatalf("pr body:\n%s", body)
	}
	if got, _ := a.Recs.Get(ctx, tat, r.ID); got.State != "accepted" || got.PRURL == nil || *got.PRURL != url {
		t.Fatalf("state %s pr %v", got.State, got.PRURL)
	}
}

func TestScaledObjectRunsToMidnight(t *testing.T) {
	out, err := apply.ScaledObject(apply.Schedule{Workload: "worker", Kind: "StatefulSet", TimeZone: "Asia/Bangkok", Days: "Daily", Start: 7, Stop: 24, Replicas: 1})
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{"start: 0 7 * * *", "end: 59 23 * * *", "kind: StatefulSet", "desiredReplicas: \"1\""} {
		if !strings.Contains(string(out), s) {
			t.Fatalf("missing %q in:\n%s", s, out)
		}
	}
}

func mustGet(t *testing.T, a apply.Applier, tenant, id string) rightsize.Recommendation {
	t.Helper()
	r, err := a.Recs.Get(context.Background(), tenant, id)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestApplyTargetsTheRecommendationsNamespace(t *testing.T) {
	ctx := context.Background()
	staging := strings.Replace(deploy, "tat-crm-prod", "tat-crm-staging", 1)
	repo := map[string]string{"deploy/prod/api.yaml": deploy, "deploy/staging/api.yaml": staging}

	a, gh, tat, resize := setup(t, repo, "https://github.com/hx/tat-crm")
	project := mustGet(t, a, tat, resize).ProjectID
	r := scheduleRec(t, a, tat, project, environment(t, a, tat, *project, "staging"), "tat-crm-staging")
	if _, err := a.Apply(ctx, tat, r.ID, by); err != nil {
		t.Fatal(err)
	}
	branch := gh.Branches["keel/offhours-"+r.ID[len(r.ID)-8:]]
	got, ok := branch["deploy/staging/keda-offhours-api.yaml"]
	if len(branch) != 1 || !ok || !strings.Contains(got, "namespace: tat-crm-staging\n") {
		t.Fatalf("schedule wrote %v:\n%s", slices.Collect(maps.Keys(branch)), got)
	}

	// The resize recommendation is for tat-crm-prod; flip the repo so the
	// prod manifest sorts last and first-match would pick staging.
	a, gh, tat, resize = setup(t, map[string]string{"deploy/a/api.yaml": staging, "deploy/b/api.yaml": deploy}, "https://github.com/hx/tat-crm")
	if _, err := a.Apply(ctx, tat, resize, by); err != nil {
		t.Fatal(err)
	}
	branch = gh.Branches["keel/rightsize-"+resize[len(resize)-8:]]
	if _, ok := branch["deploy/b/api.yaml"]; len(branch) != 1 || !ok {
		t.Fatalf("resize wrote %v", slices.Collect(maps.Keys(branch)))
	}
}

func TestApplyRefusesUnsafeTargets(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, env, want string
		files           map[string]string
	}{
		{"manifest without namespace", "dev", "no metadata.namespace", map[string]string{"k8s/api.yaml": strings.Replace(deploy, "  namespace: tat-crm-prod\n", "", 1)}},
		{"two matching manifests", "dev", "declared more than once", map[string]string{"k8s/a/api.yaml": deploy, "k8s/b/api.yaml": deploy}},
		{"production Environment", "prod", "never schedules production", map[string]string{"k8s/api.yaml": deploy}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, gh, tat, resize := setup(t, tc.files, "https://github.com/hx/tat-crm")
			project := mustGet(t, a, tat, resize).ProjectID
			r := scheduleRec(t, a, tat, project, environment(t, a, tat, *project, tc.env), "tat-crm-prod")
			if _, err := a.Apply(ctx, tat, r.ID, by); !errors.Is(err, apply.ErrUnsupported) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err %v, want %q", err, tc.want)
			}
			if len(gh.PRs) != 0 || mustGet(t, a, tat, r.ID).State != "open" {
				t.Fatal("refused recommendation still opened a PR or was accepted")
			}
		})
	}
}

func environment(t *testing.T, a apply.Applier, tenant, project, name string) string {
	t.Helper()
	var id string
	if err := a.Recs.Store.InTenant(context.Background(), tenant, func(tx pgx.Tx) error {
		return tx.QueryRow(context.Background(), `INSERT INTO environments (tenant_id, project_id, name) VALUES ($1, $2, $3) RETURNING id`, tenant, project, name).Scan(&id)
	}); err != nil {
		t.Fatal(err)
	}
	return id
}

func scheduleRec(t *testing.T, a apply.Applier, tenant string, project *string, env, namespace string) rightsize.Recommendation {
	t.Helper()
	r, _, err := a.Recs.Upsert(context.Background(), tenant, rightsize.Recommendation{Source: "engine:k8s-offhours", Provider: "k8s", ResourceID: "tke/" + namespace + "/api", ResourceType: "k8s_workload",
		ProjectID: project, EnvironmentID: &env, Action: "schedule", Current: map[string]any{"replicas": 2},
		Recommended:    map[string]any{"schedule": map[string]any{"text": "Mon–Fri 08:00–18:00 Asia/Bangkok, off at weekends", "start": "08:00", "stop": "18:00", "days": "Mon–Fri", "weekends_off": true, "timezone": "Asia/Bangkok"}},
		Evidence:       map[string]any{"workload": "api", "namespace": namespace, "lookback_days": 14, "off_hours_per_week": 118, "replicas": 2, "conditional_on": "cluster autoscaler removes idle nodes"},
		MonthlySavings: "100.00", Currency: "THB", Confidence: 1})
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func TestOneUnreadablePullRequestDoesNotBlockTheOthers(t *testing.T) {
	ctx := context.Background()
	dev := strings.Replace(deploy, "tat-crm-prod", "tat-crm", 1)
	a, gh, tat, resize := setup(t, map[string]string{"k8s/prod/api.yaml": deploy, "k8s/dev/api.yaml": dev}, "https://github.com/hx/tat-crm")
	project := mustGet(t, a, tat, resize).ProjectID
	second := scheduleRec(t, a, tat, project, environment(t, a, tat, *project, "dev"), "tat-crm")
	for _, id := range []string{resize, second.ID} {
		if _, err := a.Apply(ctx, tat, id, by); err != nil {
			t.Fatal(err)
		}
	}
	for _, pr := range gh.PRs {
		pr["merged"], pr["state"] = true, "closed"
	}
	list, err := a.Recs.List(ctx, tat, rightsize.Filter{State: "accepted"})
	if err != nil || len(list) != 2 {
		t.Fatalf("accepted %d %v", len(list), err)
	}
	// The first one looked at now points at something that cannot be read as a pull request.
	if err := a.Recs.Store.InTenant(ctx, tat, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE recommendations SET pr_url = 'https://github.com/hx/tat-crm/issues/1' WHERE id = $1`, list[0].ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	res, err := a.Sync(ctx)
	if err == nil || !strings.Contains(err.Error(), list[0].ID) {
		t.Fatalf("err = %v, want one naming recommendation %s", err, list[0].ID)
	}
	if res.Applied != 1 {
		t.Fatalf("applied %d, want the other one", res.Applied)
	}
}
