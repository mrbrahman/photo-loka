package frames

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"photo-loka/internal/scheduler"
	"photo-loka/internal/search"
)

// ErrFramePaused is returned when a frame is paused and cannot advance.
var ErrFramePaused = errors.New("Frame is paused")

// PauseState represents the automatic pause state of a frame.
type PauseState struct {
	Paused       bool    `json:"paused"`
	PauseEndTime *string `json:"pauseEndTime"`
}

// ManualPauseState represents a user-initiated pause on a frame.
type ManualPauseState struct {
	Paused           bool  `json:"paused"`
	ResumeAtSchedule *bool `json:"resumeAtSchedule"`
}

// FrameState holds the in-memory runtime state for a single frame. Of it only
// the manual pause is stored (see below); a restart rebuilds the rest from the
// DB and the clock (LoadAllFrames).
//
// The playlist and the position in it live here, on the server, not in the
// browser. Whichever browser holds the frame's token advances the same
// CurrIdx, so the position survives a page reload, and an admin's edit or the
// reset schedule can replace the playlist without the page knowing.
//
// A frame is paused when either pause state is set (GetNextItem answers
// ErrFramePaused):
//   - AutoPause follows the frame's daily pause range: cron jobs set it at the
//     start of the range and clear it at the end (SetAutoPause).
//   - ManualPause is set by an admin (PauseFrame). With ResumeAtSchedule it is
//     cleared together with AutoPause at the end of the daily range;
//     otherwise only an admin's ResumeFrame clears it. It is also stored
//     (frames.manual_pause) so that it survives a restart; LoadAllFrames
//     restores it (see restoreManualPause).
type FrameState struct {
	Items       []interface{} // playlist: the frame's search results, in display order
	CurrIdx     int           // position of the item last returned; -1 before the first
	Current     Photo         // the item last returned (zero before the first): what the frame is showing, give or take a moment
	AutoPause   PauseState
	ManualPause ManualPauseState
	LastSeen    time.Time // last request from the frame's browser (zero = never since startup)
}

// Frame management is package-level (single instance): in-memory frame states,
// SSE clients, token index and cron scheduling. State is keyed by frame_id (a
// frame is identified by its token, not its address). The maps have separate
// guards: framesMu covers frameStates and tokenIndex, sseMu covers sseClients.
var (
	framesMu    sync.RWMutex
	frameStates = make(map[int64]*FrameState) // frame_id -> state
	tokenIndex  = make(map[string]int64)      // token hash -> frame_id (paired frames only)
	sseClients  = make(map[int64]chan string) // frame_id -> SSE channel
	sseMu       sync.Mutex
)

// frLogger resolves the current default handler at call time. Do not snapshot
// it into a package var: package-var init runs before main installs the tint
// handler, so a snapshot would capture the wrong (stdlib) handler.
func frLogger() *slog.Logger { return slog.Default().With("component", "frame-manager") }

// LoadAllFrames loads all frames from DB and initializes in-memory state.
// Cron jobs are scheduled separately via ScheduleAllFrameJobs.
func LoadAllFrames() error {
	dbFrames, err := GetAll()
	if err != nil {
		return fmt.Errorf("loading frames from DB: %w", err)
	}

	// Rebuild the in-memory state and token index from scratch so frames
	// deleted from the DB do not linger.
	framesMu.Lock()
	frameStates = make(map[int64]*FrameState, len(dbFrames))
	tokenIndex = make(map[string]int64, len(dbFrames))
	var ended []int64 // "until the schedule" pauses whose time passed while down
	for i := range dbFrames {
		f := &dbFrames[i]
		state := &FrameState{
			Items:   make([]interface{}, 0),
			CurrIdx: -1,
		}
		pause, expired := restoreManualPause(f)
		state.ManualPause = pause
		if expired {
			ended = append(ended, f.FrameID)
		}
		frameStates[f.FrameID] = state
		if f.TokenHash != nil {
			tokenIndex[*f.TokenHash] = f.FrameID
		}
	}
	framesMu.Unlock()

	for _, id := range ended {
		if err := setManualPause(id, nil); err != nil {
			frLogger().Warn("failed to clear an ended pause", "frame_id", id, "error", err)
		}
	}

	for i := range dbFrames {
		frame := &dbFrames[i]

		// Load items for this frame
		if err := ReloadItemsForFrame(frame); err != nil {
			frLogger().Warn("failed to load items for frame",
				"frame_id", frame.FrameID,
				"error", err,
			)
		}

		// Note: cron jobs are scheduled separately via ScheduleAllFrameJobs
		// so that state-loading and job-scheduling are distinct concerns.

		// Check if currently in pause window
		if frame.DailyPauseRange != nil && *frame.DailyPauseRange != "" {
			if isInPauseWindow(*frame.DailyPauseRange) {
				framesMu.Lock()
				if state, ok := frameStates[frame.FrameID]; ok {
					state.AutoPause.Paused = true
				}
				framesMu.Unlock()
			}
		}
	}

	frLogger().Info("all frames loaded", "count", len(dbFrames))
	return nil
}

// restoreManualPause rebuilds a frame's manual pause from its stored value. A
// pause set to end with the daily range (manualPauseUntilSchedule) is over, and
// reported as expired so its stored value is cleared, when the daily range is
// not in effect now: its end passed while the server was down, or the range was
// removed.
func restoreManualPause(f *Frame) (state ManualPauseState, expired bool) {
	if f.ManualPause == nil {
		return ManualPauseState{}, false
	}
	switch *f.ManualPause {
	case manualPauseUntilResumed:
		resume := false
		return ManualPauseState{Paused: true, ResumeAtSchedule: &resume}, false
	case manualPauseUntilSchedule:
		if f.DailyPauseRange != nil && *f.DailyPauseRange != "" && isInPauseWindow(*f.DailyPauseRange) {
			resume := true
			return ManualPauseState{Paused: true, ResumeAtSchedule: &resume}, false
		}
		return ManualPauseState{}, true
	}
	return ManualPauseState{}, false
}

// GetAllFrames returns all DB frames merged with their in-memory state.
func GetAllFrames() ([]map[string]interface{}, error) {
	dbFrames, err := GetAll()
	if err != nil {
		return nil, fmt.Errorf("getting frames: %w", err)
	}

	sseMu.Lock()
	online := make(map[int64]bool, len(sseClients))
	for id := range sseClients {
		online[id] = true
	}
	sseMu.Unlock()

	framesMu.RLock()
	defer framesMu.RUnlock()

	results := make([]map[string]interface{}, 0, len(dbFrames))
	for _, frame := range dbFrames {
		item := map[string]interface{}{
			"frame_id":          frame.FrameID,
			"paired":            frame.TokenHash != nil,
			"paired_at":         frame.PairedAt,
			"online":            online[frame.FrameID],
			"frame_name":        frame.FrameName,
			"collection_id":     frame.CollectionID,
			"search_str":        frame.SearchStr,
			"display_order":     frame.DisplayOrder,
			"daily_pause_range": frame.DailyPauseRange,
			"reset_schedule":    frame.ResetSchedule,
		}

		if state, ok := frameStates[frame.FrameID]; ok {
			// The photo an online frame is showing; the admin page shows it as a
			// thumbnail and keeps it current from the admin event stream.
			if online[frame.FrameID] && state.Current.UUID != "" {
				item["current"] = state.Current
			}
			if !state.LastSeen.IsZero() {
				item["lastSeen"] = state.LastSeen.Format(time.RFC3339)
			}
			item["numItems"] = len(state.Items)
			item["currIdx"] = state.CurrIdx
			item["autoPause"] = state.AutoPause
			item["manualPause"] = state.ManualPause
		}

		results = append(results, item)
	}

	return results, nil
}

// createFrame inserts a frame into the DB, initializes in-memory state, and
// schedules jobs. The new frame has no token (it is not paired yet); frames are
// created only by approving a pairing request.
func createFrame(frame *Frame) (int64, error) {
	id, err := Create(frame)
	if err != nil {
		return 0, err
	}
	frame.FrameID = id

	// Initialize in-memory state
	framesMu.Lock()
	frameStates[id] = &FrameState{
		Items:   make([]interface{}, 0),
		CurrIdx: -1,
	}
	framesMu.Unlock()

	// Load items
	if err := ReloadItemsForFrame(frame); err != nil {
		frLogger().Warn("failed to load items for new frame",
			"frame_id", id,
			"error", err,
		)
	}

	// Schedule jobs
	scheduleJobsForFrame(frame)

	return id, nil
}

// UpdateFrame updates the DB record, refreshes in-memory state, and reschedules jobs.
func UpdateFrame(frameID int64, frame *Frame) error {
	oldFrame, err := GetByID(frameID)
	if err != nil {
		return err
	}
	if oldFrame == nil {
		return fmt.Errorf("frame %d not found", frameID)
	}

	if err := Update(frameID, frame); err != nil {
		return err
	}

	// The playlist is replaced atomically by ReloadItemsForFrame below, so a
	// running frame keeps getting items meanwhile. Pause state and last-seen
	// time are kept: editing a frame must not un-pause it or forget that it is
	// online.
	framesMu.Lock()
	state, ok := frameStates[frameID]
	if !ok {
		state = &FrameState{
			Items:   make([]interface{}, 0),
			CurrIdx: -1,
		}
		frameStates[frameID] = state
	}
	// A pause set to end with the daily range has nothing to end it once the
	// range is removed: it becomes a plain manual pause.
	pauseBecameManual := false
	if mp := &state.ManualPause; mp.Paused && mp.ResumeAtSchedule != nil && *mp.ResumeAtSchedule &&
		(frame.DailyPauseRange == nil || *frame.DailyPauseRange == "") {
		resume := false
		mp.ResumeAtSchedule = &resume
		pauseBecameManual = true
	}
	framesMu.Unlock()
	if pauseBecameManual {
		mode := manualPauseUntilResumed
		if err := setManualPause(frameID, &mode); err != nil {
			frLogger().Warn("failed to store a pause", "frame_id", frameID, "error", err)
		}
	}

	// Remove old jobs and schedule new ones
	removeJobsForFrame(oldFrame.FrameID)

	frame.FrameID = frameID
	scheduleJobsForFrame(frame)

	// Reload items
	if err := ReloadItemsForFrame(frame); err != nil {
		frLogger().Warn("failed to reload items after update",
			"frame_id", frameID,
			"error", err,
		)
		// Do not keep playing the old query's items under the new settings.
		clearItems(frameID)
	}

	return nil
}

// DeleteFrame removes the frame from DB, in-memory state, and cron jobs.
func DeleteFrame(frameID int64) error {
	frame, err := GetByID(frameID)
	if err != nil {
		return err
	}
	if frame == nil {
		return fmt.Errorf("frame %d not found", frameID)
	}

	if err := Delete(frameID); err != nil {
		return err
	}

	// Tell the frame's browser (if connected) it is no longer paired, then
	// forget the frame.
	notifySSE(frameID, "unpaired")

	framesMu.Lock()
	delete(frameStates, frameID)
	if frame.TokenHash != nil {
		delete(tokenIndex, *frame.TokenHash)
	}
	framesMu.Unlock()

	removeJobsForFrame(frameID)
	publishAdmin(adminEventFrames)

	return nil
}

// PauseFrame manually pauses a frame. If resumeAtSchedule is set, it will
// auto-resume at the next scheduled unpause time.
func PauseFrame(frameID int64, resumeAtSchedule *bool) error {
	frame, err := GetByID(frameID)
	if err != nil {
		return err
	}
	if frame == nil {
		return fmt.Errorf("frame %d not found", frameID)
	}

	// Stored first, so a pause that could not be stored is not reported as set.
	mode := manualPauseUntilResumed
	if resumeAtSchedule != nil && *resumeAtSchedule {
		mode = manualPauseUntilSchedule
	}
	if err := setManualPause(frameID, &mode); err != nil {
		return err
	}

	framesMu.Lock()
	state, ok := frameStates[frameID]
	if !ok {
		framesMu.Unlock()
		return fmt.Errorf("frame state not found for frame %d", frameID)
	}
	state.ManualPause.Paused = true
	state.ManualPause.ResumeAtSchedule = resumeAtSchedule
	framesMu.Unlock()

	notifySSE(frameID, "pause")
	publishAdmin(adminEventFrames)
	frLogger().Info("frame paused manually", "frame_id", frameID, "resume_at_schedule", resumeAtSchedule)
	return nil
}

// ResumeFrame manually resumes a paused frame.
func ResumeFrame(frameID int64) error {
	frame, err := GetByID(frameID)
	if err != nil {
		return err
	}
	if frame == nil {
		return fmt.Errorf("frame %d not found", frameID)
	}

	if err := setManualPause(frameID, nil); err != nil {
		return err
	}

	framesMu.Lock()
	state, ok := frameStates[frameID]
	if !ok {
		framesMu.Unlock()
		return fmt.Errorf("frame state not found for frame %d", frameID)
	}
	state.ManualPause.Paused = false
	state.ManualPause.ResumeAtSchedule = nil
	framesMu.Unlock()

	notifySSE(frameID, "resume")
	publishAdmin(adminEventFrames)
	frLogger().Info("frame resumed", "frame_id", frameID)
	return nil
}

// GetNextItem returns the next item for the frame, advancing the index.
func GetNextItem(frameID int64) (interface{}, error) {
	framesMu.Lock()
	state, ok := frameStates[frameID]
	if !ok {
		framesMu.Unlock()
		return nil, fmt.Errorf("frame %d not found", frameID)
	}
	state.LastSeen = time.Now()

	// Check if paused (either auto or manual)
	if state.AutoPause.Paused || state.ManualPause.Paused {
		framesMu.Unlock()
		return nil, ErrFramePaused
	}

	if len(state.Items) == 0 {
		framesMu.Unlock()
		return nil, nil
	}

	// Advance index (wrap around)
	state.CurrIdx = (state.CurrIdx + 1) % len(state.Items)
	item := state.Items[state.CurrIdx]
	state.Current = photoOf(item)
	current := state.Current
	framesMu.Unlock()

	publishCurrent(frameID, current)
	return item, nil
}

// GetPrevItem returns the previous item for the frame, decrementing the index.
func GetPrevItem(frameID int64) (interface{}, error) {
	framesMu.Lock()
	state, ok := frameStates[frameID]
	if !ok {
		framesMu.Unlock()
		return nil, fmt.Errorf("frame %d not found", frameID)
	}
	state.LastSeen = time.Now()

	// Check if paused
	if state.AutoPause.Paused || state.ManualPause.Paused {
		framesMu.Unlock()
		return nil, ErrFramePaused
	}

	if len(state.Items) == 0 {
		framesMu.Unlock()
		return nil, nil
	}

	// Decrement index (wrap around)
	state.CurrIdx--
	if state.CurrIdx < 0 {
		state.CurrIdx = len(state.Items) - 1
	}
	item := state.Items[state.CurrIdx]
	state.Current = photoOf(item)
	current := state.Current
	framesMu.Unlock()

	publishCurrent(frameID, current)
	return item, nil
}

// SetAutoPause sets the automatic pause state for a frame.
func SetAutoPause(frameID int64, paused bool) error {
	frame, err := GetByID(frameID)
	if err != nil {
		return err
	}
	if frame == nil {
		return fmt.Errorf("frame %d not found", frameID)
	}

	framesMu.Lock()
	state, ok := frameStates[frameID]
	if !ok {
		framesMu.Unlock()
		return fmt.Errorf("frame state not found for frame %d", frameID)
	}
	state.AutoPause.Paused = paused
	clearedManual := false
	if !paused {
		state.AutoPause.PauseEndTime = nil
		// If auto-resuming and currently manually paused with resumeAtSchedule, clear the manual pause
		if state.ManualPause.Paused && state.ManualPause.ResumeAtSchedule != nil && *state.ManualPause.ResumeAtSchedule {
			state.ManualPause.Paused = false
			state.ManualPause.ResumeAtSchedule = nil
			clearedManual = true
		}
	}
	// Determine if frame is still paused after state changes
	stillPaused := state.AutoPause.Paused || state.ManualPause.Paused
	framesMu.Unlock()

	if clearedManual {
		if err := setManualPause(frameID, nil); err != nil {
			frLogger().Warn("failed to clear an ended pause", "frame_id", frameID, "error", err)
		}
	}

	if paused {
		notifySSE(frameID, "pause")
	} else if !stillPaused {
		// Only send resume if the frame is truly unpaused (not still manually paused)
		notifySSE(frameID, "resume")
	}
	publishAdmin(adminEventFrames)

	return nil
}

// Photo identifies a playlist item for the admin page: which photo a frame is
// showing, and the album it is from.
type Photo struct {
	UUID  string `json:"uuid"`
	Album string `json:"album"`
	Date  string `json:"date"` // album date, YYYY-MM-DD
}

// photoOf reads a playlist item's identity from its JSON (the shape built by
// search's itemSelect). It returns the zero Photo if the item has none.
func photoOf(item interface{}) Photo {
	r, ok := item.(search.FlatResult)
	if !ok {
		return Photo{}
	}
	var v struct {
		AlbumName string `json:"albumName"`
		AlbumDate string `json:"albumDate"`
		Data      struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if json.Unmarshal(r.Item, &v) != nil || v.Data.ID == "" {
		return Photo{}
	}
	return Photo{UUID: v.Data.ID, Album: v.AlbumName, Date: v.AlbumDate}
}

// clearItems empties the frame's playlist.
func clearItems(frameID int64) {
	framesMu.Lock()
	if state, ok := frameStates[frameID]; ok {
		state.Items = make([]interface{}, 0)
		state.CurrIdx = -1
		state.Current = Photo{}
	}
	framesMu.Unlock()
}

// ReloadItemsForFrame runs the frame's search query and updates the in-memory items list.
func ReloadItemsForFrame(frame *Frame) error {
	if frame.SearchStr == "" {
		clearItems(frame.FrameID)
		return nil
	}

	// Run search: not trashed, flat (not grouped), with display_order
	displayOrder := ""
	if frame.DisplayOrder != nil {
		displayOrder = *frame.DisplayOrder
	}

	results, err := search.RunSearch(frame.CollectionID, frame.SearchStr, false, false, displayOrder, nil)
	if err != nil {
		return fmt.Errorf("running search for frame %d: %w", frame.FrameID, err)
	}

	// Convert flat results to generic items
	var items []interface{}
	if flatResults, ok := results.([]search.FlatResult); ok {
		for _, r := range flatResults {
			items = append(items, r)
		}
	}

	if items == nil {
		items = make([]interface{}, 0)
	}

	framesMu.Lock()
	if state, ok := frameStates[frame.FrameID]; ok {
		state.Items = items
		state.CurrIdx = -1
		state.Current = Photo{}
	}
	framesMu.Unlock()

	frLogger().Info("items loaded for frame",
		"frame_id", frame.FrameID,
		"count", len(items),
	)

	notifySSE(frame.FrameID, "reload")
	return nil
}

// RegisterSSEClient creates and returns an SSE channel for the frame, replacing
// any previous one (a frame has one browser). Pass the returned channel to
// UnregisterSSEClient.
func RegisterSSEClient(frameID int64) chan string {
	sseMu.Lock()
	ch := make(chan string, 10)
	if old, ok := sseClients[frameID]; ok {
		// Wake the superseded handler so it returns instead of lingering.
		close(old)
	}
	sseClients[frameID] = ch
	sseMu.Unlock()

	framesMu.Lock()
	if state, ok := frameStates[frameID]; ok {
		state.LastSeen = time.Now()
	}
	framesMu.Unlock()

	publishAdmin(adminEventFrames)
	frLogger().Info("SSE client connected", "frame_id", frameID)
	return ch
}

// UnregisterSSEClient removes the frame's SSE channel, but only if ch is still
// the registered one: a browser that reconnects before the server notices the
// old connection is gone must not have its new channel closed by the old
// handler's cleanup.
func UnregisterSSEClient(frameID int64, ch chan string) {
	sseMu.Lock()
	removed := false
	if cur, ok := sseClients[frameID]; ok && cur == ch {
		close(ch)
		delete(sseClients, frameID)
		removed = true
	}
	sseMu.Unlock()

	if removed {
		framesMu.Lock()
		if state, ok := frameStates[frameID]; ok {
			state.LastSeen = time.Now()
		}
		framesMu.Unlock()
		publishAdmin(adminEventFrames)
	}
	frLogger().Info("SSE client disconnected", "frame_id", frameID)
}

// notifySSE sends an event to the frame's SSE channel, if connected.
func notifySSE(frameID int64, eventType string) {
	sseMu.Lock()
	defer sseMu.Unlock()

	if ch, ok := sseClients[frameID]; ok {
		select {
		case ch <- eventType:
			frLogger().Info("sent SSE event to frame", "frame_id", frameID, "event", eventType)
		default:
			// Channel full, skip notification
		}
	} else {
		frLogger().Debug("no SSE client for frame", "frame_id", frameID, "event", eventType)
	}
}

// scheduleJobsForFrame schedules reset and pause/resume cron jobs for a frame.
func scheduleJobsForFrame(frame *Frame) {
	// Schedule playlist reset job
	if frame.ResetSchedule != nil && *frame.ResetSchedule != "" {
		jobName := fmt.Sprintf("frame_%d_reset", frame.FrameID)
		f := frame
		err := scheduler.AddJob(jobName, *frame.ResetSchedule, func() {
			if err := ReloadItemsForFrame(f); err != nil {
				frLogger().Error("frame playlist reset failed",
					"frame_id", f.FrameID,
					"error", err,
				)
			}
		})
		if err != nil {
			frLogger().Error("failed to schedule frame reset job",
				"frame_id", frame.FrameID,
				"pattern", *frame.ResetSchedule,
				"error", err,
			)
		} else {
			frLogger().Info("scheduled frame reset job", "frame_id", frame.FrameID, "schedule", *frame.ResetSchedule)
		}
	}

	// Schedule daily pause/resume if configured
	if frame.DailyPauseRange != nil && *frame.DailyPauseRange != "" {
		parts := strings.Split(*frame.DailyPauseRange, "-")
		if len(parts) == 2 {
			startTime := strings.TrimSpace(parts[0])
			endTime := strings.TrimSpace(parts[1])

			startParts := strings.Split(startTime, ":")
			endParts := strings.Split(endTime, ":")

			if len(startParts) == 2 && len(endParts) == 2 {
				// Schedule pause job: at start time every day
				pauseJobName := fmt.Sprintf("frame_%d_pause", frame.FrameID)
				pausePattern := fmt.Sprintf("%s %s * * *", startParts[1], startParts[0])
				frameID := frame.FrameID
				err := scheduler.AddJob(pauseJobName, pausePattern, func() {
					if err := SetAutoPause(frameID, true); err != nil {
						frLogger().Error("auto-pause failed", "frame_id", frameID, "error", err)
					}
				})
				if err != nil {
					frLogger().Error("failed to schedule frame pause job",
						"frame_id", frame.FrameID,
						"error", err,
					)
				} else {
					frLogger().Info("scheduled frame pause job", "frame_id", frame.FrameID, "schedule", pausePattern)
				}

				// Schedule resume job: at end time every day
				resumeJobName := fmt.Sprintf("frame_%d_resume", frame.FrameID)
				resumePattern := fmt.Sprintf("%s %s * * *", endParts[1], endParts[0])
				err = scheduler.AddJob(resumeJobName, resumePattern, func() {
					if err := SetAutoPause(frameID, false); err != nil {
						frLogger().Error("auto-resume failed", "frame_id", frameID, "error", err)
					}
				})
				if err != nil {
					frLogger().Error("failed to schedule frame resume job",
						"frame_id", frame.FrameID,
						"error", err,
					)
				} else {
					frLogger().Info("scheduled frame resume job", "frame_id", frame.FrameID, "schedule", resumePattern)
				}
			}
		}
	}
}

// removeJobsForFrame removes all cron jobs associated with a frame.
func removeJobsForFrame(frameID int64) {
	scheduler.DeleteJob(fmt.Sprintf("frame_%d_reset", frameID))
	scheduler.DeleteJob(fmt.Sprintf("frame_%d_pause", frameID))
	scheduler.DeleteJob(fmt.Sprintf("frame_%d_resume", frameID))
}

// isInPauseWindow checks if the current time falls within the HH:mm-HH:mm pause range.
func isInPauseWindow(dailyPauseRange string) bool {
	parts := strings.Split(dailyPauseRange, "-")
	if len(parts) != 2 {
		return false
	}

	now := time.Now()
	currentMinutes := now.Hour()*60 + now.Minute()

	startTime := strings.TrimSpace(parts[0])
	endTime := strings.TrimSpace(parts[1])

	startParts := strings.Split(startTime, ":")
	endParts := strings.Split(endTime, ":")

	if len(startParts) != 2 || len(endParts) != 2 {
		return false
	}

	startH, startM := parseTimeComponent(startParts[0]), parseTimeComponent(startParts[1])
	endH, endM := parseTimeComponent(endParts[0]), parseTimeComponent(endParts[1])

	startMinutes := startH*60 + startM
	endMinutes := endH*60 + endM

	if startMinutes <= endMinutes {
		// Normal range (e.g. 22:00-06:00 does NOT apply here; 08:00-17:00 does)
		return currentMinutes >= startMinutes && currentMinutes < endMinutes
	}
	// Overnight range (e.g. 22:00-06:00)
	return currentMinutes >= startMinutes || currentMinutes < endMinutes
}

// parseTimeComponent parses a time string component (hour or minute) to int.
func parseTimeComponent(s string) int {
	val := 0
	for _, c := range s {
		if c >= '0' && c <= '9' {
			val = val*10 + int(c-'0')
		}
	}
	return val
}

// ScheduleAllFrameJobs schedules cron jobs (reset, pause/resume) for all loaded frames.
func ScheduleAllFrameJobs() {
	framesMu.RLock()
	defer framesMu.RUnlock()

	frames, err := GetAll()
	if err != nil {
		frLogger().Error("failed to get frames for job scheduling", "error", err)
		return
	}

	for i := range frames {
		scheduleJobsForFrame(&frames[i])
	}
	frLogger().Info("frame jobs scheduled", "count", len(frames))
}
