package frames

import (
	"database/sql"
	"fmt"
	"time"

	"photo-loka/internal/database"
)

// Frame represents a digital photo frame configuration stored in the database.
type Frame struct {
	FrameID   int64  `json:"frame_id"`
	FrameName string `json:"frame_name"`
	// CollectionID limits the playlist to one collection; nil means all of them.
	CollectionID *int64 `json:"collection_id"`
	// SearchStr is the playlist: a normal search string (see docs/search.md),
	// including "random:N" to show N random items. Required.
	SearchStr string `json:"search_str"`
	// DisplayOrder is "ASC" or "DESC" (by capture time) or "RANDOM"; anything
	// else, or nil, uses the default order (newest album first).
	DisplayOrder *string `json:"display_order"`
	// DailyPauseRange is "HH:mm-HH:mm" (24 hour, may cross midnight, e.g.
	// "22:00-06:00"): the frame is paused during it every day. Empty = never.
	DailyPauseRange *string `json:"daily_pause_range"`
	// ResetSchedule is a cron expression: when it fires the playlist is rebuilt
	// (the search is run again), so new items appear and "random:N" and RANDOM
	// pick a new set. Empty = never.
	ResetSchedule *string `json:"reset_schedule"`

	// TokenHash is the SHA-256 (hex) of the frame's token; nil when the frame
	// is not paired. Never serialized. PairedAt is when the token was issued.
	TokenHash *string `json:"-"`
	PairedAt  *string `json:"-"`

	// ManualPause is how an admin paused the frame, so a pause survives a
	// restart: nil (not paused), "manual" (until resumed) or "schedule" (until
	// the end of the daily pause range). Never serialized: the admin API shows
	// the live state (manualPause) instead.
	ManualPause *string `json:"-"`
}

// frameColumns is the column list shared by the SELECTs below; scanFrame reads
// it in the same order.
const frameColumns = `frame_id, frame_name, collection_id, search_str,
	display_order, daily_pause_range, reset_schedule, token_hash, paired_at, manual_pause`

type rowScanner interface{ Scan(dest ...any) error }

func scanFrame(r rowScanner, f *Frame) error {
	return r.Scan(
		&f.FrameID,
		&f.FrameName,
		&f.CollectionID,
		&f.SearchStr,
		&f.DisplayOrder,
		&f.DailyPauseRange,
		&f.ResetSchedule,
		&f.TokenHash,
		&f.PairedAt,
		&f.ManualPause,
	)
}

// Create inserts a new frame and returns the new frame_id.
func Create(frame *Frame) (int64, error) {
	query := `
		INSERT INTO frames (
			frame_name, collection_id, search_str,
			display_order, daily_pause_range, reset_schedule
		) VALUES (?, ?, ?, ?, ?, ?)`

	result, err := database.DB.Exec(query,
		frame.FrameName,
		frame.CollectionID,
		frame.SearchStr,
		frame.DisplayOrder,
		frame.DailyPauseRange,
		frame.ResetSchedule,
	)
	if err != nil {
		return 0, fmt.Errorf("inserting frame: %w", err)
	}

	id, err := result.LastInsertId()
	if err != nil {
		return 0, fmt.Errorf("getting last insert id: %w", err)
	}

	return id, nil
}

// GetAll returns all frame records.
func GetAll() ([]Frame, error) {
	rows, err := database.DB.Query(`SELECT ` + frameColumns + ` FROM frames`)
	if err != nil {
		return nil, fmt.Errorf("querying frames: %w", err)
	}
	defer rows.Close()

	var results []Frame
	for rows.Next() {
		var frame Frame
		if err := scanFrame(rows, &frame); err != nil {
			return nil, fmt.Errorf("scanning frame: %w", err)
		}
		results = append(results, frame)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterating frames: %w", err)
	}

	if results == nil {
		results = []Frame{}
	}
	return results, nil
}

// GetByID returns a single frame by ID (nil, nil if it does not exist).
func GetByID(frameID int64) (*Frame, error) {
	frame := &Frame{}
	err := scanFrame(database.DB.QueryRow(
		`SELECT `+frameColumns+` FROM frames WHERE frame_id = ?`, frameID), frame)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("querying frame %d: %w", frameID, err)
	}

	return frame, nil
}

// Values of frames.manual_pause.
const (
	manualPauseUntilResumed  = "manual"
	manualPauseUntilSchedule = "schedule"
)

// setManualPause stores (or, with nil, clears) how an admin paused the frame.
func setManualPause(frameID int64, mode *string) error {
	result, err := database.DB.Exec(
		`UPDATE frames SET manual_pause = ? WHERE frame_id = ?`, mode, frameID)
	if err != nil {
		return fmt.Errorf("updating manual pause for frame %d: %w", frameID, err)
	}
	if n, err := result.RowsAffected(); err != nil {
		return fmt.Errorf("checking rows affected: %w", err)
	} else if n == 0 {
		return fmt.Errorf("frame %d not found", frameID)
	}
	return nil
}

// setToken stores (or, with a nil hash, clears) the frame's token hash and
// stamps paired_at.
func setToken(frameID int64, hash *string) error {
	var pairedAt any
	if hash != nil {
		pairedAt = time.Now().Format("2006-01-02 15:04:05")
	}
	result, err := database.DB.Exec(
		`UPDATE frames SET token_hash = ?, paired_at = ? WHERE frame_id = ?`,
		hash, pairedAt, frameID)
	if err != nil {
		return fmt.Errorf("updating token for frame %d: %w", frameID, err)
	}
	if n, err := result.RowsAffected(); err != nil {
		return fmt.Errorf("checking rows affected: %w", err)
	} else if n == 0 {
		return fmt.Errorf("frame %d not found", frameID)
	}
	return nil
}

// Update updates an existing frame by ID.
func Update(frameID int64, frame *Frame) error {
	query := `
		UPDATE frames SET
			frame_name = ?,
			collection_id = ?,
			search_str = ?,
			display_order = ?,
			daily_pause_range = ?,
			reset_schedule = ?
		WHERE frame_id = ?`

	result, err := database.DB.Exec(query,
		frame.FrameName,
		frame.CollectionID,
		frame.SearchStr,
		frame.DisplayOrder,
		frame.DailyPauseRange,
		frame.ResetSchedule,
		frameID,
	)
	if err != nil {
		return fmt.Errorf("updating frame %d: %w", frameID, err)
	}

	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("checking rows affected: %w", err)
	}
	if rows == 0 {
		return fmt.Errorf("frame %d not found", frameID)
	}

	return nil
}

// Delete removes a frame by ID.
func Delete(frameID int64) error {
	result, err := database.DB.Exec("DELETE FROM frames WHERE frame_id = ?", frameID)
	if err != nil {
		return fmt.Errorf("deleting frame %d: %w", frameID, err)
	}

	rows, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("checking rows affected: %w", err)
	}
	if rows == 0 {
		return fmt.Errorf("frame %d not found", frameID)
	}

	return nil
}
