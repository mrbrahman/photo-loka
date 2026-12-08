package search

import (
	"fmt"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"photo-loka/internal/database"
)

// suggestionItem is one photo in the suggestions fixture.
type suggestionItem struct {
	daysAgo    int      // album date, relative to today
	collection int64    // collection_id
	city       string   // geo_city ("" = none)
	people     []string // named faces in the photo ("" = an unnamed face)
	trashed    bool
	private    bool
}

// openSuggestionsDB opens a fresh migrated DB holding the given photos. Each
// face gets its own cluster and a confidence that falls with its position.
func openSuggestionsDB(t *testing.T, items []suggestionItem) {
	t.Helper()
	if err := database.Open(filepath.Join(t.TempDir(), "test.sqlite")); err != nil {
		t.Fatalf("opening db: %v", err)
	}
	t.Cleanup(func() { database.Close() })

	for i, it := range items {
		uuid := fmt.Sprintf("u%03d", i)
		date := time.Now().AddDate(0, 0, -it.daysAgo).Format("2006-01-02")
		var city any
		if it.city != "" {
			city = it.city
		}
		_, err := database.DB.Exec(`INSERT INTO metadata
			(collection_id, uuid, album_date, filename, mediatype, geo_city, is_trashed, is_private)
			VALUES (?,?,?,?,?,?,?,?)`,
			it.collection, uuid, date, uuid+".jpg", "image", city, it.trashed, it.private)
		if err != nil {
			t.Fatal(err)
		}
		for j, name := range it.people {
			var person any
			if name != "" {
				person = name
			}
			_, err := database.DB.Exec(`INSERT INTO face_recognition
				(uuid, face_idx, person_name, confidence, cluster_id) VALUES (?,?,?,?,?)`,
				uuid, j, person, 0.9-float64(i)/1000, fmt.Sprintf("c-%s-%d", uuid, j))
			if err != nil {
				t.Fatal(err)
			}
		}
	}
}

func ptr(n int64) *int64 { return &n }

func names[T any](list []T, name func(T) string) []string {
	out := []string{}
	for _, x := range list {
		out = append(out, name(x))
	}
	return out
}

func TestGetSuggestions_RecentFirstThenTopUpByTotal(t *testing.T) {
	old := 400 // days ago: outside the 2-month window
	openSuggestionsDB(t, []suggestionItem{
		// Grandma: in many old photos, none recent
		{daysAgo: old, collection: 1, city: "Pune", people: []string{"Grandma"}},
		{daysAgo: old, collection: 1, city: "Pune", people: []string{"Grandma"}},
		{daysAgo: old, collection: 1, city: "Pune", people: []string{"Grandma"}},
		// Bob: one old photo
		{daysAgo: old, collection: 1, city: "Goa", people: []string{"Bob"}},
		// Alice: two recent photos; Zoe: one recent photo
		{daysAgo: 10, collection: 1, city: "Boston", people: []string{"Alice", "Zoe"}},
		{daysAgo: 20, collection: 1, city: "Boston", people: []string{"Alice"}},
		{daysAgo: 30, collection: 1, city: "Salem", people: []string{""}}, // unnamed face
	})

	s, err := GetSuggestions(ptr(1))
	if err != nil {
		t.Fatal(err)
	}
	gotPeople := names(s.People, func(p PersonSuggestion) string { return p.Name })
	if want := []string{"Alice", "Zoe", "Grandma", "Bob"}; !reflect.DeepEqual(gotPeople, want) {
		t.Errorf("people = %v, want %v (recent first, then by total; no unnamed faces)", gotPeople, want)
	}
	gotPlaces := names(s.Places, func(p PlaceSuggestion) string { return p.Name })
	if want := []string{"Boston", "Salem", "Pune", "Goa"}; !reflect.DeepEqual(gotPlaces, want) {
		t.Errorf("places = %v, want %v", gotPlaces, want)
	}
}

func TestGetSuggestions_SampleFaceIsTheMostConfident(t *testing.T) {
	openSuggestionsDB(t, []suggestionItem{
		{daysAgo: 5, collection: 1, people: []string{"Alice"}}, // u000: confidence 0.900
		{daysAgo: 5, collection: 1, people: []string{"Alice"}}, // u001: confidence 0.899
	})
	s, err := GetSuggestions(ptr(1))
	if err != nil {
		t.Fatal(err)
	}
	want := []PersonSuggestion{{Name: "Alice", UUID: "u000", ClusterID: "c-u000-0"}}
	if !reflect.DeepEqual(s.People, want) {
		t.Errorf("people = %+v, want %+v", s.People, want)
	}
}

func TestGetSuggestions_SkipsOtherCollectionsTrashedAndPrivate(t *testing.T) {
	openSuggestionsDB(t, []suggestionItem{
		{daysAgo: 5, collection: 1, city: "Pune", people: []string{"Alice"}},
		{daysAgo: 5, collection: 2, city: "Goa", people: []string{"Bob"}},
		{daysAgo: 5, collection: 1, city: "Salem", people: []string{"Carol"}, trashed: true},
		{daysAgo: 5, collection: 1, city: "Delhi", people: []string{"Dan"}, private: true},
	})
	s, err := GetSuggestions(ptr(1))
	if err != nil {
		t.Fatal(err)
	}
	if got := names(s.People, func(p PersonSuggestion) string { return p.Name }); !reflect.DeepEqual(got, []string{"Alice"}) {
		t.Errorf("people = %v, want [Alice]", got)
	}
	if got := names(s.Places, func(p PlaceSuggestion) string { return p.Name }); !reflect.DeepEqual(got, []string{"Pune"}) {
		t.Errorf("places = %v, want [Pune]", got)
	}
}

func TestGetSuggestions_LimitAndEmpty(t *testing.T) {
	var items []suggestionItem
	for i := 0; i < suggestionLimit+5; i++ {
		items = append(items, suggestionItem{daysAgo: 5, collection: 1,
			city: fmt.Sprintf("City %02d", i), people: []string{fmt.Sprintf("Person %02d", i)}})
	}
	openSuggestionsDB(t, items)

	s, err := GetSuggestions(ptr(1))
	if err != nil {
		t.Fatal(err)
	}
	if len(s.People) != suggestionLimit || len(s.Places) != suggestionLimit {
		t.Errorf("got %d people, %d places; want %d each", len(s.People), len(s.Places), suggestionLimit)
	}

	// A collection with nothing gives empty lists (not null), for the JSON.
	s, err = GetSuggestions(ptr(9))
	if err != nil {
		t.Fatal(err)
	}
	if s.People == nil || s.Places == nil || len(s.People)+len(s.Places) != 0 {
		t.Errorf("empty collection: got %+v, want empty lists", s)
	}
}

func TestGetSuggestions_AllCollections(t *testing.T) {
	openSuggestionsDB(t, []suggestionItem{
		{daysAgo: 5, collection: 1, city: "Pune", people: []string{"Alice"}},
		{daysAgo: 5, collection: 2, city: "Goa", people: []string{"Bob"}},
		{daysAgo: 5, collection: 2, city: "Goa", people: []string{"Bob"}},
	})
	s, err := GetSuggestions(nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := names(s.People, func(p PersonSuggestion) string { return p.Name }); !reflect.DeepEqual(got, []string{"Bob", "Alice"}) {
		t.Errorf("people = %v, want [Bob Alice]", got)
	}
	if got := names(s.Places, func(p PlaceSuggestion) string { return p.Name }); !reflect.DeepEqual(got, []string{"Goa", "Pune"}) {
		t.Errorf("places = %v, want [Goa Pune]", got)
	}
}
