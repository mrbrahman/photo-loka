package search

import (
	"fmt"

	"photo-loka/internal/database"
)

// Suggestions for the search box: the people and places to offer in its panel.
//
// Both lists are ranked the same way: the ones with photos in the recent
// window (by album date, which is more reliable than capture time for
// photos received from others) come first, by how many recent photos they
// are in. The rest of the list is topped up with the ones in the most photos
// overall, so familiar people and places stay on the list between visits.
// Trashed and private items are not counted.

const (
	suggestionLimit = 20
	// SQLite date modifier for the start of the recent window.
	suggestionRecentWindow = "-2 months"
)

// PersonSuggestion is a named person with one of their faces, for showing a
// thumbnail (served by /getFaceThumbnail?uuid=&cluster_id=).
type PersonSuggestion struct {
	Name      string `json:"name"`
	UUID      string `json:"uuid"`
	ClusterID string `json:"cluster_id"`
}

// PlaceSuggestion is a city from the reverse-geocoded locations.
type PlaceSuggestion struct {
	Name string `json:"name"`
}

// Suggestions is the response of /getSearchSuggestions.
type Suggestions struct {
	People []PersonSuggestion `json:"people"`
	Places []PlaceSuggestion  `json:"places"`
}

// GetSuggestions returns the people and places to suggest for a collection
// (nil: across all collections).
func GetSuggestions(collectionID *int64) (*Suggestions, error) {
	people, err := suggestPeople(collectionID)
	if err != nil {
		return nil, err
	}
	places, err := suggestPlaces(collectionID)
	if err != nil {
		return nil, err
	}
	return &Suggestions{People: people, Places: places}, nil
}

// suggestPeople returns named people. Each comes with their most confident
// face as the sample for the thumbnail. Only named people are suggested:
// search matches people by name (the faces column), so an unnamed face could
// not be searched for.
func suggestPeople(collectionID *int64) ([]PersonSuggestion, error) {
	rows, err := database.DB.Query(`
		WITH faces AS (
			SELECT fr.person_name AS name, fr.uuid, fr.cluster_id, fr.confidence, m.album_date
			FROM face_recognition fr
			JOIN metadata m ON m.uuid = fr.uuid
			WHERE fr.person_name IS NOT NULL AND trim(fr.person_name) <> ''
			  AND fr.cluster_id IS NOT NULL
			  AND (? IS NULL OR m.collection_id = ?)
			  AND coalesce(m.is_trashed, 0) = 0
			  AND coalesce(m.is_private, 0) = 0
		),
		ranked AS (
			SELECT name,
			       count(DISTINCT CASE WHEN album_date >= date('now', 'localtime', ?) THEN uuid END) AS recent,
			       count(DISTINCT uuid) AS total
			FROM faces
			GROUP BY name
		),
		sample AS (
			SELECT name, uuid, cluster_id,
			       row_number() OVER (PARTITION BY name ORDER BY confidence DESC, uuid) AS rn
			FROM faces
		)
		SELECT r.name, s.uuid, s.cluster_id
		FROM ranked r
		JOIN sample s ON s.name = r.name AND s.rn = 1
		ORDER BY r.recent > 0 DESC, r.recent DESC, r.total DESC, r.name
		LIMIT ?`,
		collectionID, collectionID, suggestionRecentWindow, suggestionLimit)
	if err != nil {
		return nil, fmt.Errorf("querying people suggestions: %w", err)
	}
	defer rows.Close()

	people := []PersonSuggestion{}
	for rows.Next() {
		var p PersonSuggestion
		if err := rows.Scan(&p.Name, &p.UUID, &p.ClusterID); err != nil {
			return nil, fmt.Errorf("scanning people suggestion: %w", err)
		}
		people = append(people, p)
	}
	return people, rows.Err()
}

// suggestPlaces returns cities (geo_city). The search box searches for them
// as location: terms, which match the address (geo_address) that holds the
// city.
func suggestPlaces(collectionID *int64) ([]PlaceSuggestion, error) {
	rows, err := database.DB.Query(`
		SELECT geo_city
		FROM metadata
		WHERE geo_city IS NOT NULL AND trim(geo_city) <> ''
		  AND (? IS NULL OR collection_id = ?)
		  AND coalesce(is_trashed, 0) = 0
		  AND coalesce(is_private, 0) = 0
		GROUP BY geo_city
		ORDER BY sum(album_date >= date('now', 'localtime', ?)) > 0 DESC,
		         sum(album_date >= date('now', 'localtime', ?)) DESC,
		         count(*) DESC, geo_city
		LIMIT ?`,
		collectionID, collectionID, suggestionRecentWindow, suggestionRecentWindow, suggestionLimit)
	if err != nil {
		return nil, fmt.Errorf("querying place suggestions: %w", err)
	}
	defer rows.Close()

	places := []PlaceSuggestion{}
	for rows.Next() {
		var p PlaceSuggestion
		if err := rows.Scan(&p.Name); err != nil {
			return nil, fmt.Errorf("scanning place suggestion: %w", err)
		}
		places = append(places, p)
	}
	return places, rows.Err()
}
