# Searching

Photo-Loka search is sensible but not Google-grade. It uses SQLite FTS5 with a
`key:value` syntax, plus optional AI search from CLIP embeddings (needs the ML
service). The search box in the app, a frame's search query and saved
searches all use the same syntax.

## Terms

A search is a list of terms separated by spaces. Quote a value that contains
spaces: `album:"trip to park"`.

- **`key:value`** matches one column, e.g. `album:trip camera:samsung type:video`.
- **Un-prefixed** terms (e.g. `beach`, `"watching sunset"`) match all
  search-enabled columns. Each term is matched on its own.

Matching is by word: `trip` finds "Trip to park" and "trips". Text columns
(album name, description, keywords) are stemmed. The other columns match by
prefix, so `samsung` also finds "Samsung Galaxy".

## Columns

| Column | Aliases | Notes |
|---|---|---|
| `album_name` | `album` | stemmed |
| `description` | `desc` | stemmed |
| `keywords` | `tags` | stemmed |
| `filename` | | prefix match |
| `mimetype` | | prefix match |
| `mediatype` | `type` | `image`, `video` |
| `faces` | `people`, `name`, `face` | recognized person names |
| `make` | | camera make |
| `model` | `camera` | camera model |
| `geo_address` | `loc`, `location`, `address` | |
| `album_date` | `date` | `YYYY-MM-DD` |

Other keys:

| Key | Meaning |
|---|---|
| `rating:N` | items with that star rating |
| `private:true` | private items. Private items are hidden unless this is used |
| `uuid:ID` | one item by id |
| `logical:and` / `l:or` | how terms combine (see below) |
| `random:N` | N random items from the matches (see below) |
| `ai:"phrase"` | AI-only term (see below) |
| `ai+` | also match un-prefixed terms by AI (see below) |
| `raw:"sql"` | advanced, raw SQL (see below) |

Unknown keys are ignored.

## Combining terms

Terms are AND-ed by default. `logical:or` (or `l:or`) switches to OR.
It applies to the whole search, so `album:trip camera:samsung l:or` means
trip OR samsung.

Un-prefixed terms are matched one by one. `beach f0002` finds an item whose
album is "Beach holiday" and whose filename starts with `f0002`, even though
the two words match different columns.

## AI search

AI search finds items that look like a phrase, using CLIP embeddings from the
ML service. It is opt-in: nothing calls the ML service unless the search
contains `ai:` or `ai+`.

- `ai:"sunset on a beach"` is an AI-only term: it matches by image content,
  with no text match. It combines with other terms like any other term, and
  can be repeated, e.g. `ai:"playing at the beach" ai:"watching sunset" l:or`.
  Each `ai:` term is one call to the ML service.
- `ai+` adds an AI match to every un-prefixed term. In
  `date:2021 beach "watching sunset" ai+`, each of `beach` and
  `"watching sunset"` matches by text OR by AI. `ai+` does not affect
  prefixed terms such as `date:2021`.

If the ML service is not configured or the call fails, a search that uses
`ai:` or `ai+` returns an error. Results are ordered by date, not by AI score.

## Random

`random:N` returns N random items out of whatever the other terms match, e.g.
`album:trip random:100`, or just `random:200` for 200 random items from the
whole library. `random:` with no number (or an invalid one) means 5000. It
does not change how the other terms combine, and the picked items are shown
in the usual order. Every search picks a new set. A plain word "random" (no
colon) is a normal text search.

## Raw SQL

For advanced needs, including columns that are not search-enabled such as
`capture_time`, `raw:"..."` is added to the filter as-is. It can be combined
with other terms.

- `raw:"metadata match '{album_name}: (states* AND trip*)'"`
- `raw:"strftime('%W',capture_time)=strftime('%W',date()) and strftime('%Y',capture_time) != strftime('%Y',date())"`
  (all past photos from the current week)

`raw:` is real SQL, so only use it in searches you write yourself.

## Where it lives

The parser is [`query_builder.go`](../go-server/internal/search/query_builder.go)
and the query runner is [`db.go`](../go-server/internal/search/db.go), both in
`go-server/internal/search`.
