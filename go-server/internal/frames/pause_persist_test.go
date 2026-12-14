package frames

import (
	"testing"
	"time"

	"photo-loka/internal/scheduler"
)

// "Restarting" the server is rebuilding the in-memory state from the database,
// which is what startup does.
func restart(t *testing.T) {
	t.Helper()
	if err := LoadAllFrames(); err != nil {
		t.Fatalf("LoadAllFrames: %v", err)
	}
}

func boolPtr(b bool) *bool { return &b }

// dailyRange returns an HH:mm-HH:mm range from startOffset to endOffset around
// now, e.g. (-1h, +1h) is a range that contains the current time.
func dailyRange(startOffset, endOffset time.Duration) string {
	now := time.Now()
	return now.Add(startOffset).Format("15:04") + "-" + now.Add(endOffset).Format("15:04")
}

func setDailyRange(t *testing.T, frameID int64, r string) {
	t.Helper()
	f, err := GetByID(frameID)
	if err != nil || f == nil {
		t.Fatalf("GetByID: %v", err)
	}
	f.DailyPauseRange = &r
	if err := Update(frameID, f); err != nil {
		t.Fatal(err)
	}
}

func storedPause(t *testing.T, frameID int64) string {
	t.Helper()
	f, err := GetByID(frameID)
	if err != nil || f == nil {
		t.Fatalf("GetByID: %v", err)
	}
	if f.ManualPause == nil {
		return ""
	}
	return *f.ManualPause
}

func isPaused(frameID int64) bool {
	_, err := GetNextItem(frameID)
	return err == ErrFramePaused
}

// A pause until resumed survives a restart; resuming clears it for good.
func TestManualPause_SurvivesRestart(t *testing.T) {
	setup(t)
	frameID, _ := pairFully(t, "10.0.0.5")

	if err := PauseFrame(frameID, boolPtr(false)); err != nil {
		t.Fatal(err)
	}
	if got := storedPause(t, frameID); got != "manual" {
		t.Fatalf("stored pause = %q, want manual", got)
	}
	restart(t)
	if !isPaused(frameID) {
		t.Error("a manually paused frame is playing again after a restart")
	}
	framesMu.RLock()
	mp := frameStates[frameID].ManualPause
	framesMu.RUnlock()
	if !mp.Paused || mp.ResumeAtSchedule == nil || *mp.ResumeAtSchedule {
		t.Errorf("restored state = %+v, want paused, not resuming at the schedule", mp)
	}

	if err := ResumeFrame(frameID); err != nil {
		t.Fatal(err)
	}
	if got := storedPause(t, frameID); got != "" {
		t.Errorf("stored pause after resume = %q, want none", got)
	}
	restart(t)
	if isPaused(frameID) {
		t.Error("a resumed frame is paused after a restart")
	}
}

// Without a body saying otherwise a pause is "until resumed".
func TestManualPause_DefaultIsUntilResumed(t *testing.T) {
	setup(t)
	frameID, _ := pairFully(t, "10.0.0.5")
	if err := PauseFrame(frameID, nil); err != nil {
		t.Fatal(err)
	}
	if got := storedPause(t, frameID); got != "manual" {
		t.Errorf("stored pause = %q, want manual", got)
	}
}

// A pause set to end with the daily range lasts while that range is in effect,
// and is over once the range has ended, also if that happened while down.
func TestManualPause_UntilScheduleAcrossRestart(t *testing.T) {
	setup(t)
	frameID, _ := pairFully(t, "10.0.0.5")
	setDailyRange(t, frameID, dailyRange(-time.Hour, time.Hour)) // in effect now

	if err := PauseFrame(frameID, boolPtr(true)); err != nil {
		t.Fatal(err)
	}
	if got := storedPause(t, frameID); got != "schedule" {
		t.Fatalf("stored pause = %q, want schedule", got)
	}
	restart(t)
	if !isPaused(frameID) {
		t.Error("restart inside the daily range ended the pause early")
	}

	// The range ended while the server was down.
	setDailyRange(t, frameID, dailyRange(2*time.Hour, 3*time.Hour))
	restart(t)
	if isPaused(frameID) {
		t.Error("a pause that was to end with the daily range is still on after the range ended")
	}
	if got := storedPause(t, frameID); got != "" {
		t.Errorf("stored pause = %q, want it cleared", got)
	}
}

// The end of the daily range, at runtime, clears a pause set to end with it and
// the stored value with it.
func TestManualPause_EndOfRangeClearsStoredPause(t *testing.T) {
	setup(t)
	frameID, _ := pairFully(t, "10.0.0.5")
	setDailyRange(t, frameID, dailyRange(-time.Hour, time.Hour))
	if err := PauseFrame(frameID, boolPtr(true)); err != nil {
		t.Fatal(err)
	}

	if err := SetAutoPause(frameID, false); err != nil { // the range ends
		t.Fatal(err)
	}
	if isPaused(frameID) {
		t.Error("the frame is still paused after the range ended")
	}
	if got := storedPause(t, frameID); got != "" {
		t.Errorf("stored pause = %q, want it cleared", got)
	}

	// A pause until resumed is not touched by the end of the range.
	if err := PauseFrame(frameID, boolPtr(false)); err != nil {
		t.Fatal(err)
	}
	if err := SetAutoPause(frameID, false); err != nil {
		t.Fatal(err)
	}
	if !isPaused(frameID) || storedPause(t, frameID) != "manual" {
		t.Error("the end of the range ended a pause that was to last until resumed")
	}
}

// Saving a frame's settings keeps its pause; removing its daily range turns a
// pause that was to end with it into a plain manual pause, which nothing else
// would end.
func TestManualPause_SettingsSave(t *testing.T) {
	setup(t)
	// Saving a frame with a daily range schedules its pause and resume jobs.
	scheduler.Init()
	t.Cleanup(func() { scheduler.DeleteAllJobs(); scheduler.Stop() })
	frameID, _ := pairFully(t, "10.0.0.5")
	r := dailyRange(-time.Hour, time.Hour)
	setDailyRange(t, frameID, r)
	if err := PauseFrame(frameID, boolPtr(true)); err != nil {
		t.Fatal(err)
	}

	// Saved with the same range: still paused until the schedule.
	if err := UpdateFrame(frameID, &Frame{FrameName: "same", SearchStr: "", DailyPauseRange: &r}); err != nil {
		t.Fatal(err)
	}
	if !isPaused(frameID) || storedPause(t, frameID) != "schedule" {
		t.Errorf("a settings save changed the pause: paused=%v stored=%q", isPaused(frameID), storedPause(t, frameID))
	}

	// Saved without a range.
	if err := UpdateFrame(frameID, &Frame{FrameName: "no range", SearchStr: ""}); err != nil {
		t.Fatal(err)
	}
	if got := storedPause(t, frameID); got != "manual" {
		t.Errorf("stored pause after removing the range = %q, want manual", got)
	}
	restart(t)
	if !isPaused(frameID) {
		t.Error("the frame resumed after its range was removed and the server restarted")
	}
}

// Deleting a frame takes its pause with it.
func TestManualPause_DeleteForgetsIt(t *testing.T) {
	setup(t)
	frameID, _ := pairFully(t, "10.0.0.5")
	if err := PauseFrame(frameID, nil); err != nil {
		t.Fatal(err)
	}
	if err := DeleteFrame(frameID); err != nil {
		t.Fatal(err)
	}
	restart(t)
	if f, _ := GetByID(frameID); f != nil {
		t.Errorf("frame still exists: %+v", f)
	}
}
