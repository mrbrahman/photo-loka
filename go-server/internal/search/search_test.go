package search

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"sort"
	"testing"

	"photo-loka/internal/database"
)

// openTestDB opens a fresh migrated DB with 400 varied items: two collections,
// four albums, images and videos, ratings 0-5, some trashed or private, some
// with GPS. Needs the fts5 build tag (as build.sh uses).
func openTestDB(t *testing.T) {
	t.Helper()
	if err := database.Open(filepath.Join(t.TempDir(), "test.sqlite")); err != nil {
		t.Fatalf("opening db: %v", err)
	}
	t.Cleanup(func() { database.Close() })

	albums := []string{"Trip to park", "Birthday party", "Beach holiday", "School day"}
	makes := []string{"Canon", "Samsung", "Apple"}
	for i := 0; i < 400; i++ {
		media := "image"
		if i%5 == 0 {
			media = "video"
		}
		trashed, private := 0, 0
		if i%17 == 0 {
			trashed = 1
		}
		if i%13 == 0 {
			private = 1
		}
		var lat any
		if i%3 == 0 {
			lat = 12.5
		}
		day := fmt.Sprintf("2024-%02d-%02d", 1+i%12, 1+i%28)
		_, err := database.DB.Exec(`INSERT INTO metadata
			(collection_id, uuid, album_date, album_name, filename, mimetype, mediatype, description, keywords,
			 faces, rating, make, model, gps_lat, captured_at, is_trashed, is_private)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			1+i%2, fmt.Sprintf("u%04d", i), day, albums[i%4], fmt.Sprintf("f%04d.jpg", i), media+"/x", media,
			[]string{"sunny day outing", "cake and balloons", "walking dogs", ""}[i%4],
			[]string{"family", "friends", "kids"}[i%3], []string{"alice", "bob", ""}[i%3],
			i%6, makes[i%3], makes[i%3]+" X", lat,
			fmt.Sprintf("%s %02d:%02d:00", day, i%24, i%60), trashed, private)
		if err != nil {
			t.Fatal(err)
		}
	}
}

// itemsOf returns the uuid and capture time of every item in a search result.
func itemsOf(t *testing.T, res interface{}) (ids []string, times []int64) {
	t.Helper()
	add := func(raw json.RawMessage) {
		var it struct {
			Data struct {
				ID string `json:"id"`
				T  int64  `json:"t"`
			} `json:"data"`
		}
		if err := json.Unmarshal(raw, &it); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, it.Data.ID)
		times = append(times, it.Data.T)
	}
	switch r := res.(type) {
	case []FlatResult:
		for _, x := range r {
			add(x.Item)
		}
	case []DayGroup:
		for _, g := range r {
			for _, x := range g.Items {
				add(x)
			}
		}
	default:
		t.Fatalf("unexpected result type %T", res)
	}
	return
}

// TestRunSearch_Random checks, for many kinds of filter, in both the flat and
// the day-grouped query, that "random:N" returns exactly min(N, matches) items,
// all of which the same search without random would return, and that the picked
// set changes between runs.
func TestRunSearch_Random(t *testing.T) {
	openTestDB(t)
	one := int64(1)

	cases := []struct {
		name   string
		col    *int64
		search string // without the random: term
		n      int
		dr     *DateRange
	}{
		{"porter album", nil, `album:trip`, 20, nil},
		{"porter stemmed (walking~walk)", nil, `desc:walk`, 15, nil},
		{"rating", nil, `rating:5`, 10, nil},
		{"unicode type+camera", nil, `type:video camera:canon`, 8, nil},
		{"un-prefixed term", nil, `birthday`, 25, nil},
		{"logical or", nil, `album:trip rating:5 l:or`, 30, nil},
		{"raw", nil, `raw:"gps_lat is not null"`, 40, nil},
		{"raw with another filter", nil, `album:beach raw:"gps_lat is not null"`, 12, nil},
		{"explicit private", nil, `private:true`, 5, nil},
		{"quoted multi-word", nil, `album:"birthday party" people:alice`, 9, nil},
		{"collection", &one, `type:image`, 50, nil},
		{"date range", nil, `rating:3`, 10, &DateRange{AfterDate: "2024-03-01", UntilDate: "2024-09-30"}},
		{"no other filter", nil, ``, 100, nil},
		{"N above matches", nil, `album:trip rating:4`, 5000, nil},
		{"no matches", nil, `album:nonexistentxyz`, 10, nil},
	}

	for _, c := range cases {
		for _, grouped := range []bool{false, true} {
			name := fmt.Sprintf("%s/grouped=%v", c.name, grouped)

			base, err := RunSearch(c.col, c.search, false, grouped, "asc", c.dr)
			if err != nil {
				t.Fatalf("%s: baseline: %v", name, err)
			}
			baseIDs, _ := itemsOf(t, base)
			baseSet := map[string]bool{}
			for _, id := range baseIDs {
				baseSet[id] = true
			}

			search := fmt.Sprintf("%s random:%d", c.search, c.n)
			res, err := RunSearch(c.col, search, false, grouped, "asc", c.dr)
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			ids, times := itemsOf(t, res)

			want := c.n
			if len(baseIDs) < want {
				want = len(baseIDs)
			}
			if len(ids) != want {
				t.Errorf("%s: got %d items, want %d (matches %d)", name, len(ids), want, len(baseIDs))
			}
			for _, id := range ids {
				if !baseSet[id] {
					t.Errorf("%s: %s is not in the plain search's results", name, id)
				}
			}
			if !grouped && !sort.SliceIsSorted(times, func(i, j int) bool { return times[i] < times[j] }) {
				t.Errorf("%s: flat results not in the requested ASC order", name)
			}

			// With plenty of matches left over, a second run picks a different set.
			if len(baseIDs) > c.n*2 {
				res2, err := RunSearch(c.col, search, false, grouped, "asc", c.dr)
				if err != nil {
					t.Fatal(err)
				}
				ids2, _ := itemsOf(t, res2)
				if sameSet(ids, ids2) {
					t.Errorf("%s: two runs returned the identical set", name)
				}
			}
		}
	}
}

// "random:" alone (no number) uses the default count, which is above the 400
// items here, so it returns every visible item: the same set as the search
// without it, which never includes trashed or private items.
func TestRunSearch_RandomAloneExcludesTrashedAndPrivate(t *testing.T) {
	openTestDB(t)

	res, err := RunSearch(nil, "random:", false, false, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	ids, _ := itemsOf(t, res)

	plain, err := RunSearch(nil, "", false, false, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	plainIDs, _ := itemsOf(t, plain)

	if !sameSet(ids, plainIDs) {
		t.Errorf("random: returned %d items, plain search %d; want the same set", len(ids), len(plainIDs))
	}
	if len(ids) >= 400 {
		t.Errorf("got %d items: trashed or private ones were not excluded", len(ids))
	}
}

// A random: search can still be sorted by the caller: orders other than ASC work.
func TestRunSearch_RandomKeepsRequestedOrder(t *testing.T) {
	openTestDB(t)
	res, err := RunSearch(nil, "rating:2 random:30", false, false, "desc", nil)
	if err != nil {
		t.Fatal(err)
	}
	_, times := itemsOf(t, res)
	if len(times) != 30 || !sort.SliceIsSorted(times, func(i, j int) bool { return times[i] > times[j] }) {
		t.Errorf("got %d items, sorted DESC = %v", len(times),
			sort.SliceIsSorted(times, func(i, j int) bool { return times[i] > times[j] }))
	}
}

func sameSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	x, y := append([]string{}, a...), append([]string{}, b...)
	sort.Strings(x)
	sort.Strings(y)
	for i := range x {
		if x[i] != y[i] {
			return false
		}
	}
	return true
}

// countMatches runs a search string through BuildFilter (with lookup) against
// the test DB and returns the number of matching rows.
func countMatches(t *testing.T, search string, lookup AILookup) int {
	t.Helper()
	filter, args, _, err := BuildFilter(search, lookup)
	if err != nil {
		t.Fatal(err)
	}
	var n int
	if err := database.DB.QueryRow("SELECT count(*) FROM metadata WHERE "+filter, args...).Scan(&n); err != nil {
		t.Fatalf("%q: %v", search, err)
	}
	return n
}

func TestBuildFilter_ExecutesAgainstDB(t *testing.T) {
	openTestDB(t)

	// A term and a term from different FTS tables (album_name is porter,
	// filename is unicode) must still match together.
	if n := countMatches(t, `beach f0002`, nil); n != 1 {
		t.Errorf("cross-table terms matched %d, want 1", n)
	}
	// Quotes in values are data, not SQL.
	if n := countMatches(t, `it's`, nil); n != 0 {
		t.Errorf("quote term matched %d, want 0", n)
	}
	if n := countMatches(t, `uuid:"u0001' OR '1'='1"`, nil); n != 0 {
		t.Errorf("injection matched %d, want 0", n)
	}

	fake := &fakeLookup{hits: map[string][]string{
		"zzz": {"u0001", "u0002", "u0003"}, "qqq": {"u0002", "u0003", "u0004"},
	}}
	if n := countMatches(t, `ai:zzz`, fake.lookup); n != 3 {
		t.Errorf("ai:zzz matched %d, want 3", n)
	}
	if n := countMatches(t, `ai:zzz ai:qqq`, fake.lookup); n != 2 {
		t.Errorf("AND of ai terms matched %d, want 2", n)
	}
	if n := countMatches(t, `ai:zzz ai:qqq l:or`, fake.lookup); n != 4 {
		t.Errorf("OR of ai terms matched %d, want 4", n)
	}
	// Without ai+ a bare term never reaches the lookup; with it, AI hits add to FTS hits.
	if n := countMatches(t, `zzz`, fake.lookup); n != 0 {
		t.Errorf("bare zzz matched %d, want 0", n)
	}
	if n := countMatches(t, `zzz ai+`, fake.lookup); n != 3 {
		t.Errorf("zzz ai+ matched %d, want 3", n)
	}
}

// previewIDs returns the ids of a preview's items.
func previewIDs(t *testing.T, p *Preview) []string {
	t.Helper()
	var ids []string
	for _, raw := range p.Items {
		var it struct {
			Data struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.Unmarshal(raw, &it); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, it.Data.ID)
	}
	return ids
}

func TestPreviewSearch_CountsAllAndReturnsTheFirstN(t *testing.T) {
	openTestDB(t)
	cid := int64(1)
	full, err := RunSearch(&cid, "album:trip", false, false, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	want := len(full.([]FlatResult))

	p, err := PreviewSearch(&cid, "album:trip", 5)
	if err != nil {
		t.Fatal(err)
	}
	if p.Total != int64(want) {
		t.Errorf("total = %d, want %d (every match, not just the first 5)", p.Total, want)
	}
	if len(p.Items) != 5 {
		t.Fatalf("got %d items, want 5", len(p.Items))
	}

	// newest first: the first items are the latest album dates
	var latest string
	if err := database.DB.QueryRow(`SELECT max(album_date) FROM metadata WHERE collection_id = 1
		AND album_name = 'Trip to park' AND coalesce(is_trashed,0) = 0 AND coalesce(is_private,0) = 0`).Scan(&latest); err != nil {
		t.Fatal(err)
	}
	var first string
	if err := database.DB.QueryRow(`SELECT album_date FROM metadata WHERE uuid = ?`, previewIDs(t, p)[0]).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if first != latest {
		t.Errorf("first item's album date = %s, want the latest (%s)", first, latest)
	}
}

func TestPreviewSearch_FewerMatchesThanTheLimit(t *testing.T) {
	openTestDB(t)
	p, err := PreviewSearch(nil, "uuid:u0001", 30)
	if err != nil {
		t.Fatal(err)
	}
	if p.Total != 1 || !reflect.DeepEqual(previewIDs(t, p), []string{"u0001"}) {
		t.Errorf("got total %d, items %v; want 1, [u0001]", p.Total, previewIDs(t, p))
	}

	p, err = PreviewSearch(nil, "album:nosuchalbum", 30)
	if err != nil {
		t.Fatal(err)
	}
	if p.Total != 0 || p.Items == nil || len(p.Items) != 0 {
		t.Errorf("no matches: got %+v, want total 0 and an empty (not null) list", p)
	}
}

func TestPreviewSearch_RandomCountsThePickedSet(t *testing.T) {
	openTestDB(t)
	p, err := PreviewSearch(nil, "random:7", 3)
	if err != nil {
		t.Fatal(err)
	}
	if p.Total != 7 || len(p.Items) != 3 {
		t.Errorf("got total %d, %d items; want 7 and 3", p.Total, len(p.Items))
	}
}
