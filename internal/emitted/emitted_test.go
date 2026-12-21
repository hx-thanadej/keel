package emitted_test

import (
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"testing"

	"github.com/hx-thanadej/keel/internal/activity"
	"github.com/hx-thanadej/keel/internal/controls"
	"github.com/hx-thanadej/keel/internal/findings"
)

// goldenPath is read by web/src/__tests__/labels.test.ts.
const goldenPath = "../../web/src/__tests__/emitted.json"

// Emitted is the shape of the golden file.
type Emitted struct {
	// ActivityTypes is every Activity type in the activity.Types registry.
	ActivityTypes []string `json:"activity_types"`
	// ActivityPatterns are the Activity types built from an open set of values (activity.Patterns).
	// The portal labels each by its shape, so one sentence rule covers every value.
	ActivityPatterns []string `json:"activity_patterns"`
	FindingKinds     []string `json:"finding_kinds"`
	Policies         []string `json:"policies"`
}

func current(t *testing.T) Emitted {
	t.Helper()
	var types []string
	for _, at := range activity.Types {
		types = append(types, at.String())
	}
	slices.Sort(types)
	pats := slices.Clone(activity.Patterns)
	slices.Sort(pats)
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
