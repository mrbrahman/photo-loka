# Searching

Photo-Loka search is sensible but not Google-grade. It uses SQLite FTS5 with a
`key:value` syntax, plus optional AI search from CLIP embeddings (needs the ML
service). The search box in the app, a frame's search query and saved
searches all use the same syntax.

## The search box

You do not need to know the syntax to use the search box in the app.

- Click it to open a panel with quick filters, suggested people and places,
  your recent searches, and a "How search works" help with examples. Recent
  searches are kept in this browser only. The quick filters are on two lines:
  dates (Last year, This week in past years, Pick dates...), then 5 stars,
  Videos, Portrait and Landscape.
- **People** is a row of faces (the name shows on hover) and **Places** a row
  of cities, for the collection you are viewing. Each lists up to 20: the ones
  in photos from the last 2 months (by album date) first, then the ones in the
  most photos overall, so familiar faces stay on the list. Only named people
  are shown, and trashed and private items are not counted. The rows scroll
  sideways (with arrows on wider screens). Picking a face adds a
  `people:"Name"` chip, shown as the face, and picking a place adds
  `location:"City"`. Typing `people:` or `location:` suggests from the same
  lists.
- Nothing in the panel searches by itself: a quick filter, a person, a
  place, a date range or a help example is added to the box as a chip, and a
  recent search replaces the chips in the box (Escape brings back the ones you
  had). Press Enter to search, or the arrow button that shows at the end of
  the box while something is waiting to be searched.
- Start typing a key (`al`) to get field suggestions, and `type:` or
  `rating:` to get value suggestions. Use Up/Down and Enter, or click.
  Picking a key such as `album` puts `album:""` in the box with the cursor
  between the quotes, so spaces inside the value just work. Typing the colon
  after such a key (`album:`, or an alias like `tags:`) does the same. Typing
  the quotes yourself still works: the opening quote is absorbed and the
  closing quote steps over the one already there.
- A space outside quotes finishes a term and turns it into a chip. These new
  chips are not searched yet. Press Enter to search: it runs the search that
  is already showing plus the new chips and anything still typed. Backspace in
  an empty box turns the last new chip back into text, with the cursor inside
  the quotes when the value is quoted, so you can edit it. Empty terms
  (`album:""`) are dropped.
- To change any chip, click it (tap it on a phone). It turns into text right
  where it was, between its neighbours, and a term you finish there with a
  space becomes a chip in that spot. Backspace in an empty box does the same
  for the chip just before the cursor. The results stay as they are until you
  press Enter, which searches all the chips in their order (with the box
  empty, it searches without the chip you took out). Escape puts the chip back
  unchanged. On a phone the text is edited in the box above the chip row.
- The chips are shown inside the box (on a phone, in a row under the header).
  Remove a term with the x on its chip (removing a chip from the running
  search runs the search again). When there are many chips
  they scroll sideways inside the box. The x at the end of the box clears what
  you typed, then the new chips, then puts back any chip taken out to edit,
  then clears the whole search. Recents replace the
  whole search.
- With two or more terms, the box's panel has a "Match: all terms | any term"
  row that switches between AND and OR (Enter searches). While OR is on, an "Any of" chip shows
  in front of the chips; click it to go back to AND. On a phone the AND/OR
  switch sits in the chip row.
- A chip gets a red outline when the server would ignore the term or not
  understand it (unknown key, missing value, bad rating or date). The message
  shows at the top of the panel when you open the box (under the chips on a
  phone).

Portrait and Landscape are `raw:"aspectratio < 1"` and `raw:"aspectratio > 1"`.
`aspectratio` is width divided by height after rotation, so a phone photo that
is stored sideways still counts as portrait. Items with no dimensions, such as
audio, match neither.

The frame setup (Admin > Frames) uses the same search box for a frame's query,
with the same chips and suggestions; there, Enter only turns what you typed
into chips, and nothing is searched (see [Frames](frames.md)).

The date quick filters are `raw:` terms on `album_date` that use SQLite's
`date('now', ...)`, so they stay current when saved in a frame or search.
"Pick dates..." builds a fixed range
(`raw:"album_date >= '2025-06-01' and album_date <= '2025-06-15'"`). The chips
show these as friendly labels.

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

The search box is `pl-search-bar` and `pl-search-terms` in `web/js/components`,
with the client-side syntax helpers in `web/js/search-query.mjs`. The parser is [`query_builder.go`](../go-server/internal/search/query_builder.go)
and the query runner is [`db.go`](../go-server/internal/search/db.go), both in
`go-server/internal/search`.
