package emitted_test

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/hx-thanadej/keel/internal/controls"
	"github.com/hx-thanadej/keel/internal/findings"
	"github.com/hx-thanadej/keel/internal/pdpa"
)

// goldenPath is read by web/src/__tests__/labels.test.ts.
const goldenPath = "../../web/src/__tests__/emitted.json"

// Emitted is the shape of the golden file.
type Emitted struct {
	// ActivityTypes is every Activity type Keel records, with the types built at run time expanded.
	ActivityTypes []string `json:"activity_types"`
	// ActivityPatterns are Activity types built from a variable that this test does not expand.
	// The portal labels each by its shape, so one sentence rule covers every value.
	ActivityPatterns []string `json:"activity_patterns"`
	FindingKinds     []string `json:"finding_kinds"`
	Policies         []string `json:"policies"`
}

var (
	literalType = regexp.MustCompile(`^keel\.[a-z_]+(\.[a-z_]+)+$`)
	// An Activity type built as "keel.x." + variable, or "keel." + variable + ".y".
	builtType = regexp.MustCompile(`^keel\.[a-z_.*]*\*[a-z_.*]*$`)
)

// expansions lists the values of every Activity type built from a variable that
// takes a fixed set of values. A pattern found in the source with no entry here
// fails the test, so a new built type cannot slip past unlabelled.
var expansions = map[string][]string{
	// access.Service.end is called with "revoked" and "expired".
	"keel.access.grant_*": {"revoked", "expired"},
	// pdpa.State: a breach moves through its clock states and ends in one.
	"keel.pdpa.breach.*": {string(pdpa.Declared), string(pdpa.Warning), string(pdpa.Deadline), string(pdpa.Notified), string(pdpa.Closed)},
	// pdpa.Mode: what a retention run did.
	"keel.pdpa.retention.*": {string(pdpa.DryRun), string(pdpa.Deleted), string(pdpa.Held)},
	// rightsize.Service.decide is called with "accepted" and "dismissed".
	"keel.recommendation.*": {"accepted", "dismissed"},
	// exceptions.Service.decide is called with "approved" and "rejected".
	"keel.exception.*": {"approved", "rejected"},
}

// patterns are built types the portal labels by shape.
var patterns = map[string]bool{
	// catalog.deniedType: "keel.<action>.denied" for every authorised write.
	"keel.*.denied": true,
}

// scan returns the literal types and the built patterns in non-test Go source.
func scan(t *testing.T) (literals, built []string) {
	t.Helper()
	fset := token.NewFileSet()
	set := map[string]bool{}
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
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		f, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		ast.Inspect(f, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.BinaryExpr:
				if p := builtPattern(n); p != "" {
					set[p] = true
					return false
				}
			case *ast.BasicLit:
				if s, ok := unquote(n); ok && literalType.MatchString(s) {
					set[s] = true
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for s := range set {
		if builtType.MatchString(s) {
			built = append(built, s)
		} else {
			literals = append(literals, s)
		}
	}
	slices.Sort(literals)
	slices.Sort(built)
	return literals, built
}

func unquote(n *ast.BasicLit) (string, bool) {
	if n.Kind != token.STRING {
		return "", false
	}
	s, err := strconv.Unquote(n.Value)
	return s, err == nil
}

// builtPattern flattens "keel." + a + ".y" into "keel.*.y". It returns "" for any other expression.
func builtPattern(e *ast.BinaryExpr) string {
	var parts []ast.Expr
	var walk func(ast.Expr)
	walk = func(x ast.Expr) {
		if b, ok := x.(*ast.BinaryExpr); ok && b.Op == token.ADD {
			walk(b.X)
			walk(b.Y)
			return
		}
		parts = append(parts, x)
	}
	walk(e)
	var out strings.Builder
	dynamic := false
	for i, p := range parts {
		lit, ok := p.(*ast.BasicLit)
		if !ok && i == 0 {
			return ""
		}
		if !ok {
			// string(b.State) and friends are one variable.
			if !dynamic || !strings.HasSuffix(out.String(), "*") {
				out.WriteString("*")
			}
			dynamic = true
			continue
		}
		s, ok := unquote(lit)
		if !ok {
			return ""
		}
		if i == 0 && !strings.HasPrefix(s, "keel.") {
			return ""
		}
		out.WriteString(s)
	}
	if !dynamic {
		return ""
	}
	return out.String()
}

func expand(t *testing.T, literals, built []string) (types, pats []string) {
	t.Helper()
	types = slices.Clone(literals)
	seen := map[string]bool{}
	for _, b := range built {
		seen[b] = true
		switch vals, ok := expansions[b]; {
		case ok:
			for _, v := range vals {
				types = append(types, strings.Replace(b, "*", v, 1))
			}
		case patterns[b]:
			pats = append(pats, b)
		default:
			t.Errorf("source builds the Activity type %q from a variable; list its values in expansions, or in patterns if the portal should label it by shape", b)
		}
	}
	for b := range expansions {
		if !seen[b] {
			t.Errorf("expansions lists %q, which the source no longer builds; delete the entry", b)
		}
	}
	for b := range patterns {
		if !seen[b] {
			t.Errorf("patterns lists %q, which the source no longer builds; delete the entry", b)
		}
	}
	slices.Sort(types)
	types = slices.Compact(types)
	slices.Sort(pats)
	return types, pats
}

func current(t *testing.T) Emitted {
	t.Helper()
	literals, built := scan(t)
	if len(literals) < 80 {
		t.Fatalf("found only %d Activity types in the source; the scan no longer finds them", len(literals))
	}
	types, pats := expand(t, literals, built)
	reg, err := controls.Load()
	if err != nil {
		t.Fatal(err)
	}
	e := Emitted{ActivityTypes: types, ActivityPatterns: pats, FindingKinds: []string{}, Policies: []string{}}
	for _, k := range findings.Kinds {
		e.FindingKinds = append(e.FindingKinds, k.String())
	}
	for _, p := range reg.Policies {
		e.Policies = append(e.Policies, p.Name)
	}
	slices.Sort(e.FindingKinds)
	slices.Sort(e.Policies)
	return e
}

// TestPortalListIsCurrent keeps web/src/__tests__/emitted.json equal to what the
// Go code emits. The portal's labels.test.ts then fails for any entry with no
// label. Regenerate with UPDATE_EMITTED=1 go test ./internal/emitted/.
func TestPortalListIsCurrent(t *testing.T) {
	want, err := json.MarshalIndent(current(t), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("UPDATE_EMITTED") != "" {
		if err := os.WriteFile(goldenPath, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(goldenPath)
	if err != nil {
		t.Fatalf("%v; create it with UPDATE_EMITTED=1 go test ./internal/emitted/", err)
	}
	var a, b Emitted
	if err := json.Unmarshal(got, &a); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(want, &b); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("%s is out of date with the Go code. Run UPDATE_EMITTED=1 go test ./internal/emitted/, then add a label in web/src/labels.ts or web/src/activityLabels.ts for every new entry.\nwant:\n%s", goldenPath, want)
	}
}
