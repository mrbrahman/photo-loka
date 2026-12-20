# Date/Time Handling

How capture date/time and timezone are derived from media metadata, and why
videos need explicit handling. It is the reference for the `exifdate` helper in
package `utils` and the date logic in package `media`.

## Why this is needed

The core problem is a difference between how images and videos record their
capture time:

- **Images (JPEG/HEIC)** store the capture time in EXIF `DateTimeOriginal`, and
  modern devices also record the UTC offset (`OffsetTimeOriginal`, e.g.
  `-04:00`). So an image's timestamp is unambiguous -- it carries the local time
  and its offset.
- **Videos (MP4/QuickTime)** store the capture time in `QuickTime:CreateDate`,
  which by container specification is in **UTC** and has **no timezone field**.
  exiftool therefore reports it as a naive string like `2026:09:03 11:10:23`
  with no offset.

This means a video timestamp, taken at face value, is ambiguous and (if treated
as local time) simply wrong -- it is really UTC. To place a video in the correct
day/album and show the correct local capture time, we must:

1. know that a naive video timestamp is UTC, and
2. convert it to the capture location's timezone when we can determine it (from
   the video's GPS coordinates).

Neither step is done by exiftool automatically (see
[What exiftool does and does NOT do](#what-exiftool-the-tool-does-and-does-not-do)),
so the application has to handle it.

## The exiftool wrapper is thin

The server uses `barasher/go-exiftool`, a thin wrapper over a persistent
exiftool process. It returns tags as raw strings. It has no date type, no
timezone resolution and no policies, so all date parsing, UTC handling and zone
conversion is done in our own code.

## exiftool's raw date formats (what go-exiftool hands us)

All exiftool datetimes use colon date separators and are **not** valid SQLite
datetimes as-is:

| Field | Example | Notes |
|-------|---------|-------|
| `EXIF:DateTimeOriginal` / `EXIF:CreateDate` | `2025:09:11 18:02:17` | no subseconds, no tz |
| `Composite:SubSecDateTimeOriginal` / `SubSecCreateDate` | `2025:09:11 18:02:17.774-04:00` | subseconds + tz (images with offset/GPS) |
| `File:FileModifyDate` | `2025:09:15 11:33:32-04:00` | local + tz, no subseconds |
| `QuickTime:CreateDate` (video) | `2026:08:24 16:25:17` | **UTC by convention, but reported naive (no offset)** |
| `GPSDateTime` | `2025:09:11 22:01:39Z` | UTC |

`SubSec*` composites are exiftool combining the base EXIF date with
`OffsetTimeOriginal` or a GPS-derived offset. Videos typically have **no**
`SubSec*` composite.

## What exiftool (the tool) does and does NOT do

Tested with exiftool 13.59 and confirmed against the exiftool author's forum:

- `-api geolocation=1` **derives** `GeolocationTimeZone` (e.g. `Asia/Kolkata`)
  from GPS coordinates -- a lookup only. It does **NOT** apply that zone to any
  timestamp; QuickTime dates stay naive.
- `-api QuickTimeUTC=1` makes exiftool assume QuickTime dates are UTC and convert
  them to **the computer's local time zone** -- not the capture location's zone.
- To convert to a *specific* zone you must pass it explicitly
  (`-api TimeZone=Asia/Kolkata`), or an offset.
- There is **no** exiftool option (in 13.59 or newer) that automatically feeds
  the GPS-derived `GeolocationTimeZone` into the QuickTimeUTC conversion. It is a
  repeatedly-requested but unimplemented feature. (See exiftool forum: "Update
  Timestamps based on 'Geolocation Time Zone'", "Determine Time Zone
  automatically?" -- both open requests.)

Quotes from the exiftool author's forum:

> "by default ExifTool does not assume a time zone for these values. However, if
> the QuickTimeUTC API option is set, then ExifTool will assume these values are
> properly stored as UTC, and will convert them to local time when extracting."

> "This will work correctly as long as the video was taken in the same time zone
> as the computer you are currently using. If not, you will have to add the time
> zone..."

**Conclusion:** the "video -> capture-local time" behavior is *not* something
exiftool provides in a single pass. We read `GeolocationTimeZone` and construct
the date in that zone ourselves.

## Design

### The `exifdate` helper (package `utils`)

A minimal, dependency-free date type for exiftool values. It does not re-implement timezone rules (that is delegated to Go's stdlib `time`
and the OS tzdata) or GPS-to-zone lookup (that stays in exiftool).

```go
type ExifDateTime struct {
    Year, Month, Day, Hour, Minute, Second int
    Nanosecond      int
    HasSubsec       bool
    TzOffsetMinutes *int   // nil = no timezone in the source (floating)
}

ParseExifDate(s string) (ExifDateTime, bool)   // one parser for all exiftool formats
(d) ToISO() string            // 2025-09-11T18:02:17.774-04:00 (subsec/tz only when present)
(d) ToSQLiteLocal() string    // 2025-09-11 18:02:17 (drops tz/subsec; matches datetime('now','localtime'))
(d) Unix() int64
(d) AsUTC() ExifDateTime      // stamp a naive value as UTC (offset 0), no shift
(d) In(loc *time.Location) ExifDateTime  // convert the instant into loc, recompute components + offset
(d) DateString()/TimeString()/TzOffsetString()
```

This one helper is used for **every** date field: `captured_at`, `capture_*`, `exif_*_ref`,
`file_modified_at`/`trashed_at`, and mtime parsing for change detection.

**UTC rendering:** `ToISO()` renders a zero offset as `Z` (e.g.
`2026-09-03T11:10:23Z`); non-zero
offsets use `+HH:MM`/`-HH:MM`. The separate `capture_tz_offset` column is
rendered via `TzOffsetString()` and intentionally stays `+00:00` for UTC.

### Field derivation (package `media`)

1. **`captured_at` / `CaptureDateTime`**: prefer `Composite:SubSecDateTimeOriginal`
   -> `SubSecCreateDate` (tz-aware), falling back to plain `EXIF`/`QuickTime`
   dates. Parsed via `ParseExifDate`, rendered ISO for `captured_at`.

2. **`exif_datetime_original_ref` / `exif_create_date_ref`**: sourced from the
   **Composite SubSec** fields (falling back to plain EXIF), rendered ISO
   (subseconds + tz).

3. **Video timezone** -- for
   `mediatype == "video"` only:
   - If the parsed capture value has **no** offset (naive), treat it as UTC
     (`AsUTC`).
   - If `ExifTool:GeolocationTimeZone` is present (GPS-derived), shift the UTC
     instant into that IANA zone via `In(time.LoadLocation(zone))`, so
     `captured_at`, `capture_*`, and (critically) `album_date` reflect the
     **local capture date/time**.
   - Otherwise (no own offset, no GPS zone) the value is a UTC guess and the
     video is flagged `UTCFallback`. The indexer then tries to borrow an offset
     from a nearby photo (see
     [No-GPS videos](#no-gps-videos-borrow-an-offset-from-nearby-photos)).
   - If that finds nothing, keep it UTC: `captured_at`/`exif_*_ref` render as
     `...Z`, `capture_tz_offset = "+00:00"`, `capture_tz_name = "UTC"`.
   - A video that already carries an explicit offset, and all still-images, are
     left untouched.

   Implemented in `resolveVideoDate(dt, isVideo, geoTZ)` and applied to both
   `captured_at`/`CaptureDateTime` and the `exif_*_ref` fields.

### Why not push the conversion into exiftool?

The only exiftool-side alternative is a **second pass per video** with
`-api QuickTimeUTC=1 -api TimeZone=<derived zone>`. That requires an extra
exiftool invocation (the persistent `stay_open` process is initialized with a
fixed set of `-api` flags), for the same result Go's stdlib `time.In()` produces
in-process from data we already have. So the in-code conversion is the simpler,
faster choice.

### `album_date` and the local-timezone requirement

`album_date` (intake folder placement) is derived from the
`CaptureDateTime.Year/Month/Day` wall-clock. Because of the video handling above:

- **GPS video** -> wall-clock is the capture-local time -> `album_date` is the
  local date (verified with a Bengaluru video: UTC `16:25` -> IST `21:55+05:30`,
  and a US video: UTC `12:14` -> EDT `08:14-04:00`).
- **No-GPS video** -> the offset of a nearby same-camera photo is used if there
  is one (next section); otherwise the UTC wall-clock is used, because assuming
  the server's local zone would be wrong for travel videos.
- Cross-midnight correctness is covered by unit tests (UTC `02:00` on the 3rd ->
  local `22:00` on the 2nd in EDT).

### No-GPS videos: borrow an offset from nearby photos

Photos carry `OffsetTimeOriginal` even without GPS, so a camera's photos can
tell us the local offset a no-GPS video was shot in. For a `UTCFallback` video
(`ApplyNeighborOffset` in package `indexing`, run by both the entry stage and a
metadata refresh):

1. Find the image with the same `make` and `model` whose capture instant is
   closest to the video's, within `neighborWindow` (1 hour either side), that
   has a recorded `capture_tz_offset`. The window is short on purpose: a longer
   one could span a flight or border crossing.
2. If found, re-express the video's instant in that offset
   (`ExifData.ApplyUTCOffset`). `captured_at`, `capture_*`, `exif_*_ref` and
   `album_date` follow it. Only the offset is known, not a zone, so
   `capture_tz_name` is left empty (the UI then shows `GMT+05:30` rather than an
   abbreviation).
3. If not found (or the video has no make/model), keep UTC as before.

Order of evidence for a video: its own offset, then GPS timezone, then a
neighbouring photo, then UTC.

The lookup reads the DB, so the neighbouring photos must be committed first. The
pipeline therefore enqueues videos at Low priority on the entry stage and
intake submits a whole scan atomically (see `indexing-pipeline.md`). Photos
already in the library are found regardless. A video dropped in alone by the
folder watcher uses only what is already indexed.

Videos indexed before this existed are not corrected automatically; a one-off
script can recompute them.

## Tests

The timezone-conversion cases (GPS and no-GPS videos, cross-midnight dates) are
unit tests in package `utils`. Real device videos were used to check a no-GPS
video, a US GPS video and an India GPS video.
