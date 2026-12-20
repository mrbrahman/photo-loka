package indexing

import (
	"database/sql"
	"time"

	"photo-loka/internal/database"
	"photo-loka/internal/media"
	"photo-loka/internal/utils"
)

// neighborWindow is how close in time (either side) a photo from the same
// camera must be to lend its UTC offset to a video that has no GPS timezone.
// Kept short so a flight or border crossing between the two is unlikely.
const neighborWindow = time.Hour

// ApplyNeighborOffset localizes a no-GPS video using the UTC offset of the
// nearest-in-time photo from the same make and model, if one is within
// neighborWindow. Videos store UTC with no offset, so without this their
// album date is the UTC date. It is a no-op for anything that is not a
// UTC-fallback video, or when no suitable photo exists (the UTC value stays).
func ApplyNeighborOffset(exif *media.ExifData) {
	if !exif.UTCFallback || exif.CapturedAt == nil || exif.Make == nil || exif.Model == nil {
		return
	}
	dt, ok := utils.ParseExifDate(*exif.CapturedAt)
	if !ok {
		return
	}
	off, found, err := nearestPhotoOffset(*exif.Make, *exif.Model, dt.Unix(), neighborWindow)
	if err != nil {
		idxLogger().Warn("neighbor offset lookup failed", "error", err)
		return
	}
	if !found {
		return
	}
	exif.ApplyUTCOffset(off)
}

// nearestPhotoOffset returns the UTC offset (minutes) of the image from the
// given make/model whose capture instant is closest to unix, within window.
// Only images with a recorded offset qualify.
func nearestPhotoOffset(camMake, camModel string, unix int64, window time.Duration) (int, bool, error) {
	// captured_at is local wall-clock text plus offset, so it can differ from
	// the UTC instant by up to 14h. Pre-filter by a text range wide enough to
	// cover that, then do the exact comparison on the parsed instant.
	pad := window + 15*time.Hour
	lo := time.Unix(unix, 0).UTC().Add(-pad).Format("2006-01-02T15:04:05")
	hi := time.Unix(unix, 0).UTC().Add(pad).Format("2006-01-02T15:04:05")

	var offset string
	err := database.DB.QueryRow(`
		SELECT capture_tz_offset FROM metadata
		WHERE mediatype = 'image'
		  AND make = ? AND model = ?
		  AND capture_tz_offset IS NOT NULL AND capture_tz_offset != ''
		  AND captured_at BETWEEN ? AND ?
		  AND abs(CAST(strftime('%s', captured_at) AS INTEGER) - ?) <= ?
		ORDER BY abs(CAST(strftime('%s', captured_at) AS INTEGER) - ?)
		LIMIT 1`,
		camMake, camModel, lo, hi, unix, int64(window.Seconds()), unix,
	).Scan(&offset)
	if err == sql.ErrNoRows {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	mins, ok := parseOffsetMinutes(offset)
	return mins, ok, nil
}

// parseOffsetMinutes parses "+05:30" / "-04:00" into signed minutes.
func parseOffsetMinutes(s string) (int, bool) {
	d, ok := utils.ParseExifDate("2000-01-01T00:00:00" + s)
	if !ok || d.TzOffsetMinutes == nil {
		return 0, false
	}
	return *d.TzOffsetMinutes, true
}
