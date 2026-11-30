package search

import "testing"

func TestBuildFilter_Random(t *testing.T) {
	plain, _ := BuildFilter(`album:"trip to park" rating:4`)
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
		filter, n := BuildFilter(c.search)
		if n != c.wantN {
			t.Errorf("%s: randomN = %d, want %d", c.name, n, c.wantN)
		}
		if c.name == "does not change logical" {
			withoutRandom, _ := BuildFilter(`l:or album:"trip to park" rating:4`)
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
	filter, n := BuildFilter(`random`)
	if n != 0 {
		t.Errorf("randomN = %d, want 0", n)
	}
	if filter == "" {
		t.Error("expected a text filter for the word random")
	}
}

func TestBuildFilter_NoRandom(t *testing.T) {
	if _, n := BuildFilter(`album:trip`); n != 0 {
		t.Errorf("randomN = %d, want 0", n)
	}
	if f, n := BuildFilter(``); f != "" || n != 0 {
		t.Errorf("empty search = (%q, %d)", f, n)
	}
}
