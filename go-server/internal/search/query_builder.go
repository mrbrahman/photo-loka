package search

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// defaultRandomCount is how many items "random:" returns when it has no valid
// number.
const defaultRandomCount = 5000

// Columns indexed in the porter FTS table (stemmed, NLP-style search)
var textCols = []string{"album_name", "description", "keywords"}

// Columns indexed in the unicode FTS table (exact token match)
var metaCols = []string{"filename", "mimetype", "mediatype", "faces", "make", "model", "geo_address", "album_date"}

// All FTS-searchable columns (union of both tables)
var restrictSearchCols = append(append([]string{}, textCols...), metaCols...)

// aliases maps shorthand/alternate column names to their canonical column.
var aliases = map[string]string{
	"tags":     "keywords",
	"people":   "faces",
	"name":     "faces",
	"face":     "faces",
	"loc":      "geo_address",
	"location": "geo_address",
	"address":  "geo_address",
	"camera":   "model",
	"type":     "mediatype",
	"desc":     "description",
	"album":    "album_name",
	"date":     "album_date",
	"l":        "logical",
}

const (
	ftsPorterTable  = "metadata_fts_porter"
	ftsUnicodeTable = "metadata_fts_unicode"
)

// getColTable determines which FTS table a column belongs to.
func getColTable(col string) string {
	for _, c := range textCols {
		if c == col {
			return "text"
		}
	}
	for _, c := range metaCols {
		if c == col {
			return "meta"
		}
	}
	return ""
}

// isRestrictedCol checks if a column is in the FTS-searchable set.
func isRestrictedCol(col string) bool {
	for _, c := range restrictSearchCols {
		if c == col {
			return true
		}
	}
	return false
}

// ErrMLUnavailable is returned when a search needs the ML service (ai: or
// ai+) but it is not configured. ErrMLFailed wraps a failed ML call.
var (
	ErrMLUnavailable = errors.New("ML service not configured")
	ErrMLFailed      = errors.New("AI search failed")
)

// AILookup resolves a phrase to the uuids that the ML service finds similar
// (CLIP text search). It is a seam so the query builder stays free of the ML
// client and can be tested with a fake.
type AILookup func(term string) ([]string, error)

// sqlBuilder collects the named arguments bound while a filter is built, so
// user-supplied values are never interpolated into the SQL text.
type sqlBuilder struct {
	args []interface{}
}

// bind registers v as a named argument and returns its "@name" placeholder.
func (b *sqlBuilder) bind(v interface{}) string {
	name := fmt.Sprintf("f%d", len(b.args))
	b.args = append(b.args, sql.Named(name, v))
	return "@" + name
}

// ftsPhrase quotes s as an FTS5 phrase, doubling any embedded double quote.
func ftsPhrase(s string) string {
	return `"` + strings.ReplaceAll(s, `"`, `""`) + `"`
}

// BuildFilter converts a search string into a SQL WHERE clause fragment and
// the named arguments it references. It parses key:value pairs, resolves
// aliases, and routes terms to the appropriate FTS tables or direct SQL
// conditions. Every user-supplied value is bound as an argument, except the
// deliberate "raw:" filter, which is SQL by design.
//
// Un-prefixed terms are matched per term on both FTS tables, and the terms
// are combined with "logical" (AND by default). The bare token "ai+" is a
// flag: it adds an AI (CLIP) match to every un-prefixed term, so each term
// becomes (porter OR unicode OR ai). "ai:phrase" is an AI-only term that may
// be repeated; each is combined with the other filters by "logical". AI
// matches are resolved through lookup (nil means ML is unavailable); a lookup
// failure fails the whole build.
//
// "random:N" is not a filter but a modifier: it asks for N random items out of
// whatever the filters match. It is returned separately as randomN (0 when
// absent) for the caller to apply, and does not change the filter or the
// "logical" combination. A missing, non-numeric or non-positive N means
// defaultRandomCount. A bare word "random" (no colon) is an ordinary text term.
// If "random:" is given more than once, the last one wins.
func BuildFilter(searchStr string, lookup AILookup) (filter string, args []interface{}, randomN int, err error) {
	if strings.TrimSpace(searchStr) == "" {
		return "", nil, 0, nil
	}

	b := &sqlBuilder{}

	// aiSet returns the SQL condition matching the uuids found for term.
	aiCache := map[string]string{}
	aiSet := func(term string) (string, error) {
		if cond, ok := aiCache[term]; ok {
			return cond, nil
		}
		if lookup == nil {
			return "", ErrMLUnavailable
		}
		ids, err := lookup(term)
		if err != nil {
			return "", err
		}
		if ids == nil {
			ids = []string{}
		}
		js, err := json.Marshal(ids)
		if err != nil {
			return "", err
		}
		cond := fmt.Sprintf("uuid IN (SELECT value FROM json_each(%s))", b.bind(string(js)))
		aiCache[term] = cond
		return cond, nil
	}

	// Split respecting quoted strings
	filterItems := splitRespectingQuotes(searchStr)

	logical := "AND"
	aiPlus := false
	var textFilters []string
	var metaFilters []string
	var broadTerms []string
	var aiTerms []string
	var otherFilters []string

	for _, item := range filterItems {
		// Split by first colon to get key:value
		key, value, hasColon := splitKeyValue(item)

		if !hasColon {
			if strings.EqualFold(item, "ai+") {
				aiPlus = true
				continue
			}
			// Un-prefixed: search across all columns in both FTS tables
			term := stripQuotes(item)
			if term != "" {
				broadTerms = append(broadTerms, term)
			}
			continue
		}

		// Resolve alias
		col := strings.ToLower(key)
		if alias, ok := aliases[col]; ok {
			col = alias
		}

		filterStr := stripQuotes(value)

		switch col {
		case "logical":
			// Interpolated into SQL below, so accept only the two operators.
			switch up := strings.ToUpper(filterStr); up {
			case "AND", "OR":
				logical = up
			}
		case "random":
			randomN = defaultRandomCount
			if n, err := strconv.Atoi(filterStr); err == nil && n > 0 {
				randomN = n
			}
		case "ai":
			if filterStr != "" {
				aiTerms = append(aiTerms, filterStr)
			}
		case "rating":
			if n, err := strconv.Atoi(filterStr); err == nil {
				otherFilters = append(otherFilters, "rating = "+b.bind(n))
			} else {
				otherFilters = append(otherFilters, "rating = "+b.bind(filterStr))
			}
		case "private":
			val := 0
			if strings.EqualFold(filterStr, "true") || filterStr == "1" {
				val = 1
			}
			otherFilters = append(otherFilters, fmt.Sprintf("coalesce(is_private, 0) = %d", val))
		case "uuid":
			otherFilters = append(otherFilters, "uuid = "+b.bind(filterStr))
		case "raw":
			otherFilters = append(otherFilters, filterStr)
		default:
			if isRestrictedCol(col) {
				table := getColTable(col)
				if table == "text" {
					textFilters = append(textFilters, fmt.Sprintf(`{%s} : ( %s )`, col, ftsPhrase(filterStr)))
				} else if table == "meta" {
					metaFilters = append(metaFilters, fmt.Sprintf(`{%s} : ( %s* )`, col, ftsPhrase(filterStr)))
				}
			}
			// Ignore unknown columns
		}
	}

	var parts []string

	// Un-prefixed terms: each is its own (porter OR unicode [OR ai]) group.
	for _, term := range broadTerms {
		textMatch := fmt.Sprintf("rowid IN (SELECT rowid FROM %s WHERE %s MATCH %s)", ftsPorterTable, ftsPorterTable, b.bind(ftsPhrase(term)))
		metaMatch := fmt.Sprintf("rowid IN (SELECT rowid FROM %s WHERE %s MATCH %s)", ftsUnicodeTable, ftsUnicodeTable, b.bind(ftsPhrase(term)+"*"))
		group := textMatch + " OR " + metaMatch
		if aiPlus {
			cond, err := aiSet(term)
			if err != nil {
				return "", nil, 0, err
			}
			group += " OR " + cond
		}
		parts = append(parts, "("+group+")")
	}

	// Column-prefixed terms routed to porter FTS
	if len(textFilters) > 0 {
		matchExpr := strings.Join(textFilters, " "+logical+" ")
		parts = append(parts, fmt.Sprintf("rowid IN (SELECT rowid FROM %s WHERE %s MATCH %s)", ftsPorterTable, ftsPorterTable, b.bind(matchExpr)))
	}

	// Column-prefixed terms routed to unicode FTS
	if len(metaFilters) > 0 {
		matchExpr := strings.Join(metaFilters, " "+logical+" ")
		parts = append(parts, fmt.Sprintf("rowid IN (SELECT rowid FROM %s WHERE %s MATCH %s)", ftsUnicodeTable, ftsUnicodeTable, b.bind(matchExpr)))
	}

	// Explicit AI-only terms
	for _, term := range aiTerms {
		cond, err := aiSet(term)
		if err != nil {
			return "", nil, 0, err
		}
		parts = append(parts, cond)
	}

	parts = append(parts, otherFilters...)

	if len(parts) == 0 {
		return "", nil, randomN, nil
	}

	return "( " + strings.Join(parts, " "+logical+" ") + " )", b.args, randomN, nil
}

// splitRespectingQuotes splits a string by whitespace but keeps quoted
// segments (including the content after a colon) together.
// E.g. `album:"trip to park" type:video` -> ["album:trip to park", "type:video"]
func splitRespectingQuotes(s string) []string {
	var result []string
	var current strings.Builder
	inQuote := false

	for i := 0; i < len(s); i++ {
		ch := s[i]
		switch {
		case ch == '"':
			inQuote = !inQuote
			// Don't include the quote character in output
		case ch == ' ' && !inQuote:
			if current.Len() > 0 {
				result = append(result, current.String())
				current.Reset()
			}
		default:
			current.WriteByte(ch)
		}
	}

	if current.Len() > 0 {
		result = append(result, current.String())
	}

	return result
}

// splitKeyValue splits a token by the first colon into key and value.
func splitKeyValue(token string) (key, value string, hasColon bool) {
	idx := strings.Index(token, ":")
	if idx < 0 {
		return token, "", false
	}
	return token[:idx], token[idx+1:], true
}

// stripQuotes removes leading and trailing double quotes from a string.
func stripQuotes(s string) string {
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		return s[1 : len(s)-1]
	}
	return s
}
