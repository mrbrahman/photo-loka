package media

import "testing"

func TestIsVideoExt(t *testing.T) {
	yes := []string{"a.mp4", "/x/y/A.MOV", "clip.Mov", ".mkv", "a.b.3gp", "IMG_1.M4V"}
	no := []string{"a.jpg", "a.HEIC", "a.mp3", "mov", "", "/x/mp4"}
	for _, f := range yes {
		if !IsVideoExt(f) {
			t.Errorf("IsVideoExt(%q) = false, want true", f)
		}
	}
	for _, f := range no {
		if IsVideoExt(f) {
			t.Errorf("IsVideoExt(%q) = true, want false", f)
		}
	}
}

func TestApplyUTCOffset(t *testing.T) {
	// 2026-09-03 02:00 UTC is still 09-02 in UTC-4 (cross-midnight).
	at := "2026-09-03T02:00:00Z"
	ref := "2026-09-03T02:00:00Z"
	tz := "UTC"
	d := &ExifData{
		UTCFallback:       true,
		CapturedAt:        &at,
		ExifCreateDateRef: &ref,
		CaptureTzName:     &tz,
		CaptureDateTime:   &CaptureDateTime{Year: 2026, Month: 9, Day: 3, Hour: 2},
	}
	d.ApplyUTCOffset(-240)

	if *d.CapturedAt != "2026-09-02T22:00:00-04:00" {
		t.Errorf("CapturedAt = %s", *d.CapturedAt)
	}
	if *d.ExifCreateDateRef != "2026-09-02T22:00:00-04:00" {
		t.Errorf("ExifCreateDateRef = %s", *d.ExifCreateDateRef)
	}
	c := d.CaptureDateTime
	if c.Year != 2026 || c.Month != 9 || c.Day != 2 || c.Hour != 22 || *c.TzOffsetMinutes != -240 {
		t.Errorf("CaptureDateTime = %+v", c)
	}
	if d.CaptureTzName != nil {
		t.Errorf("CaptureTzName = %v, want nil", *d.CaptureTzName)
	}
	if d.UTCFallback {
		t.Error("UTCFallback should be cleared")
	}
}

func TestApplyUTCOffset_NoOpWithoutFallback(t *testing.T) {
	at := "2026-09-03T02:00:00Z"
	d := &ExifData{CapturedAt: &at}
	d.ApplyUTCOffset(-240)
	if *d.CapturedAt != at {
		t.Errorf("CapturedAt changed to %s", *d.CapturedAt)
	}
}
