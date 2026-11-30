package search

import (
	"errors"
	"strings"
	"testing"
)

func TestBuildFilter_Random(t *testing.T) {
	plain, _, _, _ := BuildFilter(`album:"trip to park" rating:4`, nil)
	if plain == "" {
		t.Fatal("expected a filter for the plain search")
	}

	cases := []struct {
		name       string
		search     string
		wantFilter string // "" or plain
		wantN      int
	}{
		{"number", `random:100`, "", 100},
		{"no number", `random:`, "", defaultRandomCount},
		{"not a number", `random:abc`, "", defaultRandomCount},
		{"zero", `random:0`, "", defaultRandomCount},
		{"negative", `random:-5`, "", defaultRandomCount},
		{"case-insensitive", `RANDOM:7`, "", 7},
		{"last one wins", `random:5 random:9`, "", 9},
		{"does not change other filters", `album:"trip to park" rating:4 random:10`, plain, 10},
		{"first in the string", `random:10 album:"trip to park" rating:4`, plain, 10},
		{"does not change logical", `l:or random:3 album:"trip to park" rating:4`, "", 3}, // compared below
	}
	for _, c := range cases {
		filter, _, n, _ := BuildFilter(c.search, nil)
		if n != c.wantN {
			t.Errorf("%s: randomN = %d, want %d", c.name, n, c.wantN)
		}
		if c.name == "does not change logical" {
			withoutRandom, _, _, _ := BuildFilter(`l:or album:"trip to park" rating:4`, nil)
			if filter != withoutRandom {
				t.Errorf("%s: filter = %q, want %q", c.name, filter, withoutRandom)
			}
			continue
		}
		if filter != c.wantFilter {
			t.Errorf("%s: filter = %q, want %q", c.name, filter, c.wantFilter)
		}
	}
}

// A bare word "random" (no colon) is an ordinary text search term.
func TestBuildFilter_BareRandomIsAWord(t *testing.T) {
	filter, _, n, _ := BuildFilter(`random`, nil)
	if n != 0 {
		t.Errorf("randomN = %d, want 0", n)
	}
	if filter == "" {
		t.Error("expected a text filter for the word random")
	}
}

func TestBuildFilter_NoRandom(t *testing.T) {
	if _, _, n, _ := BuildFilter(`album:trip`, nil); n != 0 {
		t.Errorf("randomN = %d, want 0", n)
	}
	if f, _, n, _ := BuildFilter(``, nil); f != "" || n != 0 {
		t.Errorf("empty search = (%q, %d)", f, n)
	}
}

// fakeLookup records the phrases it is asked for and returns canned uuids.
type fakeLookup struct {
	calls []string
	hits  map[string][]string
	err   error
}

func (f *fakeLookup) lookup(term string) ([]string, error) {
	f.calls = append(f.calls, term)
	return f.hits[term], f.err
}

// Without ai+ or ai:, the ML service is never called.
func TestBuildFilter_NoAIByDefault(t *testing.T) {
	f := &fakeLookup{}
	filter, _, _, err := BuildFilter(`beach "watching sunset" album:trip`, f.lookup)
	if err != nil || filter == "" {
		t.Fatalf("filter=%q err=%v", filter, err)
	}
	if len(f.calls) != 0 {
		t.Errorf("ML called for %v", f.calls)
	}
	if strings.Contains(filter, "json_each") {
		t.Errorf("unexpected AI branch: %s", filter)
	}
}

// ai+ sends each un-prefixed term to ML, but not column-prefixed ones.
func TestBuildFilter_AIPlus(t *testing.T) {
	f := &fakeLookup{hits: map[string][]string{"beach": {"u1"}}}
	filter, args, _, err := BuildFilter(`album:trip beach "watching sunset" ai+`, f.lookup)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(f.calls, "|"); got != "beach|watching sunset" {
		t.Errorf("lookup calls = %q", got)
	}
	if n := strings.Count(filter, "json_each"); n != 2 {
		t.Errorf("json_each count = %d, want 2 in %s", n, filter)
	}
	if len(args) == 0 {
		t.Error("expected bound args")
	}
}

// ai:"phrase" is AI-only (no FTS), repeatable, and joined by logical.
func TestBuildFilter_AIExplicit(t *testing.T) {
	f := &fakeLookup{}
	filter, _, _, err := BuildFilter(`ai:"playing at the beach" ai:"watching sunset at beach" l:or`, f.lookup)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(f.calls, "|"); got != "playing at the beach|watching sunset at beach" {
		t.Errorf("lookup calls = %q", got)
	}
	if strings.Contains(filter, "metadata_fts") {
		t.Errorf("explicit ai: must not use FTS: %s", filter)
	}
	if !strings.Contains(filter, " OR ") {
		t.Errorf("expected terms joined by OR: %s", filter)
	}
}

func TestBuildFilter_AIErrors(t *testing.T) {
	if _, _, _, err := BuildFilter(`ai:sunset`, nil); !errors.Is(err, ErrMLUnavailable) {
		t.Errorf("nil lookup: err = %v", err)
	}
	f := &fakeLookup{err: ErrMLFailed}
	if _, _, _, err := BuildFilter(`beach ai+`, f.lookup); !errors.Is(err, ErrMLFailed) {
		t.Errorf("failed lookup: err = %v", err)
	}
}

// User values are bound, never interpolated into the SQL text.
func TestBuildFilter_BoundValues(t *testing.T) {
	for _, s := range []string{`it's`, `uuid:a'b`, `album:o'brien`, `rating:1' OR '1'='1`, `l:"1=1 --" x`} {
		filter, _, _, err := BuildFilter(s, nil)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(filter, "'") || strings.Contains(filter, "1=1") {
			t.Errorf("%q leaked into SQL: %s", s, filter)
		}
	}
}
