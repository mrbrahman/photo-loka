package indexing

import (
	"path/filepath"
	"testing"
	"time"

	"photo-loka/internal/database"
	"photo-loka/internal/media"
)

func openTestDB(t *testing.T) {
	t.Helper()
	if err := database.Open(filepath.Join(t.TempDir(), "test.sqlite")); err != nil {
		t.Fatalf("opening db: %v", err)
	}
	t.Cleanup(func() { database.Close() })
}

func addPhoto(t *testing.T, uuid, mk, model, capturedAt, offset, mediatype string) {
	t.Helper()
	var off any
	if offset != "" {
		off = offset
	}
	_, err := database.DB.Exec(`INSERT INTO metadata
		(collection_id, uuid, album_date, album_name, filename, mediatype, make, model, captured_at, capture_tz_offset)
		VALUES (1, ?, '2026-09-02', 'x', ?, ?, ?, ?, ?, ?)`,
		uuid, uuid+".jpg", mediatype, mk, model, capturedAt, off)
	if err != nil {
		t.Fatal(err)
	}
}

func str(s string) *string { return &s }

func TestApplyNeighborOffset(t *testing.T) {
	openTestDB(t)
	// Video instant: 2026-09-03 02:00 UTC = 2026-09-02 22:00 in UTC-4.
	vid := func() *media.ExifData {
		return &media.ExifData{
			UTCFallback: true, Make: str("Apple"), Model: str("iPhone 15"),
			CapturedAt:      str("2026-09-03T02:00:00Z"),
			CaptureDateTime: &media.CaptureDateTime{Year: 2026, Month: 9, Day: 3, Hour: 2},
		}
	}

	// A photo 20 min before the video (21:40 local = 01:40 UTC), UTC-4.
	addPhoto(t, "p1", "Apple", "iPhone 15", "2026-09-02T21:40:00.500-04:00", "-04:00", "image")
	// Decoys: other model, outside window, no offset, a video row, farther photo.
	addPhoto(t, "p2", "Apple", "iPhone 11", "2026-09-02T21:59:00+05:30", "+05:30", "image")
	addPhoto(t, "p3", "Apple", "iPhone 15", "2026-09-02T18:00:00+09:00", "+09:00", "image")
	addPhoto(t, "p4", "Apple", "iPhone 15", "2026-09-02T21:59:00", "", "image")
	addPhoto(t, "p5", "Apple", "iPhone 15", "2026-09-02T21:59:00+01:00", "+01:00", "video")
	addPhoto(t, "p6", "Apple", "iPhone 15", "2026-09-02T21:10:00-04:00", "-04:00", "image")

	d := vid()
	ApplyNeighborOffset(d)
	if *d.CapturedAt != "2026-09-02T22:00:00-04:00" {
		t.Errorf("CapturedAt = %s, want local -04:00", *d.CapturedAt)
	}
	if d.CaptureDateTime.Day != 2 {
		t.Errorf("album day = %d, want 2", d.CaptureDateTime.Day)
	}

	// Nearest wins: add a closer photo in a different offset.
	addPhoto(t, "p7", "Apple", "iPhone 15", "2026-09-02T22:59:00-03:00", "-03:00", "image") // 01:59 UTC
	d = vid()
	ApplyNeighborOffset(d)
	if *d.CapturedAt != "2026-09-02T23:00:00-03:00" {
		t.Errorf("CapturedAt = %s, want nearest photo's -03:00", *d.CapturedAt)
	}
}

func TestApplyNeighborOffset_NoMatchKeepsUTC(t *testing.T) {
	openTestDB(t)
	addPhoto(t, "far", "Apple", "iPhone 15", "2026-09-02T15:00:00-04:00", "-04:00", "image")
	d := &media.ExifData{
		UTCFallback: true, Make: str("Apple"), Model: str("iPhone 15"),
		CapturedAt: str("2026-09-03T02:00:00Z"),
	}
	ApplyNeighborOffset(d)
	if *d.CapturedAt != "2026-09-03T02:00:00Z" || !d.UTCFallback {
		t.Errorf("expected UTC kept, got %s fallback=%v", *d.CapturedAt, d.UTCFallback)
	}
}

func TestApplyNeighborOffset_SkipsWithoutCameraOrFlag(t *testing.T) {
	openTestDB(t)
	addPhoto(t, "p", "Apple", "iPhone 15", "2026-09-02T21:59:00-04:00", "-04:00", "image")
	noModel := &media.ExifData{UTCFallback: true, Make: str("Apple"), CapturedAt: str("2026-09-03T02:00:00Z")}
	ApplyNeighborOffset(noModel)
	if *noModel.CapturedAt != "2026-09-03T02:00:00Z" {
		t.Error("video without a model must not be localized")
	}
	notFallback := &media.ExifData{Make: str("Apple"), Model: str("iPhone 15"), CapturedAt: str("2026-09-03T02:00:00Z")}
	ApplyNeighborOffset(notFallback)
	if *notFallback.CapturedAt != "2026-09-03T02:00:00Z" {
		t.Error("non-fallback video must be left alone")
	}
}

func TestNearestPhotoOffset_WindowEdge(t *testing.T) {
	openTestDB(t)
	// Exactly 61 minutes before 02:00 UTC is outside the 1h window.
	addPhoto(t, "edge", "A", "B", "2026-09-02T20:59:00-04:00", "-04:00", "image")
	_, found, err := nearestPhotoOffset("A", "B", time.Date(2026, 9, 3, 2, 0, 0, 0, time.UTC).Unix(), time.Hour)
	if err != nil || found {
		t.Errorf("found=%v err=%v, want not found", found, err)
	}
}
