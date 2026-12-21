package activity_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/hx-thanadej/keel/internal/activity"
)

var wellFormed = regexp.MustCompile(`^keel\.[a-z0-9_]+(\.[a-z0-9_]+)+$`)

func TestRegistryNamesAreWellFormedAndUnique(t *testing.T) {
	if len(activity.Types) < 100 {
		t.Fatalf("only %d registered Activity types; the registry is incomplete", len(activity.Types))
	}
	seen := map[string]bool{}
	for _, at := range activity.Types {
		n := at.String()
		if !wellFormed.MatchString(n) {
			t.Errorf("%q is not keel.<noun>.<verb>", n)
		}
		if seen[n] {
			t.Errorf("%q is registered twice", n)
		}
		seen[n] = true
	}
}

func TestNamedAndLookupOnlyFindRegisteredTypes(t *testing.T) {
	got, ok := activity.Named("keel.project.created")
	if !ok || got != activity.ProjectCreated {
		t.Fatalf("Named(keel.project.created) = %v, %v", got, ok)
	}
	if _, ok := activity.Named("keel.project.invented"); ok {
		t.Fatal("an unregistered name was found")
	}
	if !activity.Lookup("keel.project.invented").IsZero() {
		t.Fatal("Lookup of an unregistered name must be the zero Type, which Validate refuses")
	}
}

func TestDeniedAndGitHubEventBuildTheirFamilies(t *testing.T) {
	if got := activity.Denied("project.create").String(); got != "keel.project.create.denied" {
		t.Fatalf("Denied = %q", got)
	}
	if got := activity.GitHubEvent("repository", "publicized").String(); got != "github.repository.publicized" {
		t.Fatalf("GitHubEvent = %q", got)
	}
	if got := activity.GitHubEvent("ping", "").String(); got != "github.ping" {
		t.Fatalf("GitHubEvent without action = %q", got)
	}
}

// ForTest makes any Type, so only tests may call it (#265).
func TestForTestIsOnlyCalledFromTests(t *testing.T) {
	fset := token.NewFileSet()
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if d.Name() == "node_modules" || d.Name() == ".git" || d.Name() == "web" {
				return fs.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || filepath.Base(filepath.Dir(path)) == "activity" && filepath.Base(path) == "types.go" {
			return nil
		}
		f, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if sel, ok := n.(*ast.SelectorExpr); ok && sel.Sel.Name == "ForTest" {
				t.Errorf("%s calls ForTest; production code records only registered Activity types", path)
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
