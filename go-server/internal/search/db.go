package search

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"

	"photo-loka/internal/database"
	"photo-loka/internal/ml"
)

// DayGroup represents a day with its grouped items for the timeline view.
type DayGroup struct {
	Day   string            `json:"day"`
	Items []json.RawMessage `json:"items"`
}

// FlatResult represents a single item with its album name (non-grouped view).
type FlatResult struct {
	Album string          `json:"album"`
	Item  json.RawMessage `json:"item"`
}

// DateRange constrains results to a date window: AfterDate < album_date <= UntilDate.
// Both are YYYY-MM-DD strings and must be validated by the caller. Empty means unbounded.
type DateRange struct {
	AfterDate string
	UntilDate string
}

// itemSelect is the json_object() SQL expression that produces the standard item JSON shape.
const itemSelect = `
    json_object(
      'albumDate', album_date,
      'albumName', coalesce(album_name, ''),
      'data', json_object(
        'ar', round(aspectratio, 2),
        'id', uuid,
        'type', mediatype,
        'rating', coalesce(rating,0),
        'dur',
          case
            when duration >= 3600 then
              cast(duration/3600 as int) || ':' || substr('0' || cast((duration % 3600)/60 as int), -2) || ':' || substr('0' || cast(duration % 60 as int), -2)
            when duration is not null then
              cast(duration/60 as int) || ':' || substr('0' || cast(duration % 60 as int), -2)
          end,
        'hasGps', case when gps_lat is not null then 1 else 0 end,
        'hasDesc', case when trim(coalesce(description,'')) not in ('', 'null') then 1 else 0 end,
        'hasTags', case when trim(coalesce(keywords,'')) not in ('', 'null', '[null]') then 1 else 0 end,
        'private', case when coalesce(is_private, 0) = 1 then 1 else 0 end,
        't', coalesce(unixepoch(captured_at), 0),
        'hasTime', case when capture_time is not null then 1 else 0 end,
        'localTime', capture_time,
        'tzOffset', capture_tz_offset,
        'tzName', capture_tz_name
      )
    )`

// aiLookup resolves a phrase to uuids through the ML service (CLIP text
// search). It is the AILookup that RunSearch hands to BuildFilter.
func aiLookup(term string) ([]string, error) {
	if !ml.Available() {
		return nil, ErrMLUnavailable
	}
	result, err := ml.SearchByText(term)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMLFailed, err)
	}
	var uuids []string
	if results, ok := result["results"].([]interface{}); ok {
		for _, r := range results {
			if m, ok := r.(map[string]interface{}); ok {
				if id, ok := m["image_id"].(string); ok {
					uuids = append(uuids, id)
				}
			}
		}
	}
	return uuids, nil
}

// searchWhere builds what a search reads: the WHERE clause for the rows to
// return (mainWhere), the "picked" CTE when the search asks for random:N
// ("" otherwise), and the bound args.
func searchWhere(collectionID *int64, searchStr string, trashed bool, dateRange *DateRange) (mainWhere, picked string, args []interface{}, err error) {
	var filters []string

	// Trashed filter
	trashedVal := 0
	if trashed {
		trashedVal = 1
	}
	filters = append(filters, fmt.Sprintf("coalesce(is_trashed, 0) = %d", trashedVal))

	// Default private filter: only apply if user hasn't explicitly searched for private items
	hasExplicitPrivateFilter := searchStr != "" && strings.Contains(strings.ToLower(searchStr), "private:")
	if !hasExplicitPrivateFilter {
		filters = append(filters, "coalesce(is_private, 0) = 0")
	}

	// Collection filter
	if collectionID != nil {
		filters = append(filters, fmt.Sprintf("collection_id = %d", *collectionID))
	}

	// Parse search string into FTS/SQL conditions. randomN > 0 means the search
	// asked for "random:N" (see BuildFilter).
	randomN := 0
	if searchStr != "" {
		parsedCondition, parsedArgs, n, err := BuildFilter(searchStr, aiLookup)
		if err != nil {
			return "", "", nil, err
		}
		randomN = n
		if parsedCondition != "" {
			filters = append(filters, parsedCondition)
			args = append(args, parsedArgs...)
		}
	}

	// Optional date-range filter (bound as named parameters)
	if dateRange != nil {
		if dateRange.AfterDate != "" {
			filters = append(filters, "album_date > @afterDate")
			args = append(args, sql.Named("afterDate", dateRange.AfterDate))
		}
		if dateRange.UntilDate != "" {
			filters = append(filters, "album_date <= @untilDate")
			args = append(args, sql.Named("untilDate", dateRange.UntilDate))
		}
	}

	whereClause := strings.Join(filters, " AND ")

	// Rows the main query reads. Normally that is every row matching the
	// filters. With random:N, a "picked" CTE first selects N random row ids
	// from the matches (the filters appear only there), and the main query
	// reads just those rows, so its ordering/grouping is unaffected and the
	// item JSON is built for N rows only, not for every match.
	mainWhere = whereClause + " AND mediatype IN ('image', 'video')"
	if randomN > 0 {
		picked = fmt.Sprintf(`picked AS (
				SELECT rowid AS rid
				FROM metadata
				WHERE %s
				AND mediatype IN ('image', 'video')
				ORDER BY random()
				LIMIT %d
			)`, whereClause, randomN)
		mainWhere = "rowid IN (SELECT rid FROM picked)"
	}

	return mainWhere, picked, args, nil
}

// RunSearch builds and executes a search query, returning either day-grouped or flat results.
func RunSearch(collectionID *int64, searchStr string, trashed bool, groupByDay bool, orderBy string, dateRange *DateRange) (interface{}, error) {
	mainWhere, picked, args, err := searchWhere(collectionID, searchStr, trashed, dateRange)
	if err != nil {
		return nil, err
	}

	var sqlQuery string
	if groupByDay {
		// Day grouping: items within a day ordered by captured_at DESC,
		// album_name ASC, filename ASC as tiebreakers.
		withClause := "WITH"
		if picked != "" {
			withClause = "WITH " + picked + ","
		}
		sqlQuery = fmt.Sprintf(`
			%s t AS (
				SELECT
					album_date AS day,
					%s AS item
				FROM metadata
				WHERE %s
				ORDER BY album_date DESC,
						 coalesce(unixepoch(captured_at), 0) DESC,
						 album_name ASC, filename ASC
			)
			SELECT day, json_group_array(json(item)) AS items
			FROM t
			GROUP BY day
			ORDER BY day DESC
		`, withClause, itemSelect, mainWhere)
	} else {
		withClause := ""
		if picked != "" {
			withClause = "WITH " + picked
		}
		sqlQuery = fmt.Sprintf(`
			%s
			SELECT album_name, %s AS item
			FROM metadata
			WHERE %s
			%s
		`, withClause, itemSelect, mainWhere, orderByClause(orderBy))
	}

	rows, err := database.DB.Query(sqlQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("executing search query: %w", err)
	}
	defer rows.Close()

	if groupByDay {
		return scanDayGrouped(rows)
	}
	return scanFlat(rows)
}

// Preview is a search's match count plus its first items (newest first).
type Preview struct {
	Total int64             `json:"total"`
	Items []json.RawMessage `json:"items"`
}

// PreviewSearch returns how many items a search matches and the first
// `limit` of them, without building the item JSON for every match. It is for
// a quick look at a search (the frame setup), not for the gallery.
func PreviewSearch(collectionID *int64, searchStr string, limit int) (*Preview, error) {
	mainWhere, picked, args, err := searchWhere(collectionID, searchStr, false, nil)
	if err != nil {
		return nil, err
	}
	withClause := ""
	if picked != "" {
		withClause = "WITH " + picked
	}

	var total int64
	countQuery := fmt.Sprintf(`%s SELECT count(*) FROM metadata WHERE %s`, withClause, mainWhere)
	if err := database.DB.QueryRow(countQuery, args...).Scan(&total); err != nil {
		return nil, fmt.Errorf("counting search matches: %w", err)
	}

	itemsQuery := fmt.Sprintf(`
		%s
		SELECT %s AS item
		FROM metadata
		WHERE %s
		ORDER BY album_date DESC, coalesce(unixepoch(captured_at), 0) DESC, album_name ASC, filename ASC
		LIMIT %d
	`, withClause, itemSelect, mainWhere, limit)
	rows, err := database.DB.Query(itemsQuery, args...)
	if err != nil {
		return nil, fmt.Errorf("executing search preview: %w", err)
	}
	defer rows.Close()

	preview := &Preview{Total: total, Items: []json.RawMessage{}}
	for rows.Next() {
		var item string
		if err := rows.Scan(&item); err != nil {
			return nil, fmt.Errorf("scanning search preview: %w", err)
		}
		preview.Items = append(preview.Items, json.RawMessage(item))
	}
	return preview, rows.Err()
}

// scanDayGrouped reads day-grouped query results.
func scanDayGrouped(rows *sql.Rows) ([]DayGroup, error) {
	var results []DayGroup
	for rows.Next() {
		var day string
		var itemsJSON string
		if err := rows.Scan(&day, &itemsJSON); err != nil {
			return nil, fmt.Errorf("scanning day group: %w", err)
		}

		var items []json.RawMessage
		if err := json.Unmarshal([]byte(itemsJSON), &items); err != nil {
			return nil, fmt.Errorf("parsing items JSON for day %s: %w", day, err)
		}

		results = append(results, DayGroup{Day: day, Items: items})
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterating day groups: %w", err)
	}

	if results == nil {
		results = []DayGroup{}
	}
	return results, nil
}

// scanFlat reads flat (non-grouped) query results.
func scanFlat(rows *sql.Rows) ([]FlatResult, error) {
	var results []FlatResult
	for rows.Next() {
		var albumName sql.NullString
		var itemJSON string
		if err := rows.Scan(&albumName, &itemJSON); err != nil {
			return nil, fmt.Errorf("scanning flat result: %w", err)
		}

		album := ""
		if albumName.Valid {
			album = albumName.String
		}

		results = append(results, FlatResult{
			Album: album,
			Item:  json.RawMessage(itemJSON),
		})
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterating flat results: %w", err)
	}

	if results == nil {
		results = []FlatResult{}
	}
	return results, nil
}

// GetItemInfo returns full metadata for a single item by UUID, including face details.
func GetItemInfo(uuid string) (map[string]interface{}, error) {
	query := `
		SELECT
			uuid, album_date, album_name, filename,
			description, filesize, ext, mimetype, mediatype,
			keywords, faces, rating,
			image_width, image_height, duration,
			make, model,
			gps_lat, gps_lng, gps_alt, geo_address,
			captured_at, file_modified_at,
			capture_date, capture_time, capture_tz_offset, capture_tz_name,
			indexed_at, trashed_at,
			(SELECT json_group_array(json_object(
				'face_idx', fr.face_idx,
				'cluster_id', fr.cluster_id,
				'person_name', fr.person_name,
				'confidence', fr.confidence,
				'gender', fr.gender,
				'age', fr.age
			)) FROM face_recognition fr WHERE fr.uuid = metadata.uuid
				AND fr.cluster_id NOT IN (SELECT cluster_id FROM face_dismissed_clusters)
			) AS face_details
		FROM metadata
		WHERE uuid = ?`

	rows, err := database.DB.Query(query, uuid)
	if err != nil {
		return nil, fmt.Errorf("querying item info for %s: %w", uuid, err)
	}
	defer rows.Close()

	if !rows.Next() {
		return nil, nil
	}

	// Get column names
	cols, err := rows.Columns()
	if err != nil {
		return nil, fmt.Errorf("getting columns: %w", err)
	}

	// Create a slice of interface{} to hold each column value
	values := make([]interface{}, len(cols))
	valuePtrs := make([]interface{}, len(cols))
	for i := range values {
		valuePtrs[i] = &values[i]
	}

	if err := rows.Scan(valuePtrs...); err != nil {
		return nil, fmt.Errorf("scanning item info: %w", err)
	}

	// Build result map
	result := make(map[string]interface{}, len(cols))
	for i, col := range cols {
		val := values[i]
		// Convert []byte to string for JSON compatibility
		if b, ok := val.([]byte); ok {
			strVal := string(b)
			// Try to parse as JSON if it looks like JSON
			if strings.HasPrefix(strVal, "[") || strings.HasPrefix(strVal, "{") {
				var jsonVal interface{}
				if err := json.Unmarshal(b, &jsonVal); err == nil {
					result[col] = jsonVal
					continue
				}
			}
			result[col] = strVal
		} else {
			result[col] = val
		}
	}

	return result, nil
}

// GetGpsCoordinates returns rounded GPS coordinates with item counts for map clustering.
func GetGpsCoordinates(collectionID *int64) ([]map[string]interface{}, error) {
	collectionFilter := ""
	if collectionID != nil {
		collectionFilter = fmt.Sprintf("AND collection_id = %d", *collectionID)
	}

	query := fmt.Sprintf(`
		SELECT
			round(gps_lat, 4) AS lat,
			round(gps_lng, 4) AS lng,
			count(*) AS count
		FROM metadata
		WHERE gps_lat IS NOT NULL
		AND gps_lng IS NOT NULL
		AND coalesce(is_trashed, 0) = 0
		AND coalesce(is_private, 0) = 0
		AND mediatype IN ('image', 'video')
		%s
		GROUP BY 1, 2
	`, collectionFilter)

	rows, err := database.DB.Query(query)
	if err != nil {
		return nil, fmt.Errorf("querying GPS coordinates: %w", err)
	}
	defer rows.Close()

	var results []map[string]interface{}
	for rows.Next() {
		var lat, lng float64
		var count int64
		if err := rows.Scan(&lat, &lng, &count); err != nil {
			return nil, fmt.Errorf("scanning GPS coordinate: %w", err)
		}
		results = append(results, map[string]interface{}{
			"lat":   lat,
			"lng":   lng,
			"count": count,
		})
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterating GPS coordinates: %w", err)
	}

	if results == nil {
		results = []map[string]interface{}{}
	}
	return results, nil
}

// SearchByGps searches for items within GPS bounding box coordinates.
func SearchByGps(collectionID *int64, swLat, swLng, neLat, neLng float64) (interface{}, error) {
	searchStr := fmt.Sprintf(`raw:"round(gps_lat, 4) between %f and %f and round(gps_lng, 4) between %f and %f"`, swLat, neLat, swLng, neLng)
	return RunSearch(collectionID, searchStr, false, true, "", nil)
}

// orderByClause returns the ORDER BY clause for flat (non-grouped) queries.
func orderByClause(inp string) string {
	defaultClause := "ORDER BY album_date DESC, datetime(captured_at) DESC"
	if inp == "" {
		return defaultClause
	}

	switch strings.ToLower(inp) {
	case "asc":
		return "ORDER BY datetime(captured_at) ASC"
	case "desc":
		return "ORDER BY datetime(captured_at) DESC"
	case "random":
		return "ORDER BY random()"
	default:
		return defaultClause
	}
}
