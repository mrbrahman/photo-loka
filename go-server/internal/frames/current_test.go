package frames

import (
	"encoding/json"
	"testing"
	"time"

	"photo-loka/internal/search"
)

func playlistItem(id string) search.FlatResult {
	return playlistItemIn(id, "Test album", "2024-01-02")
}

func playlistItemIn(id, album, date string) search.FlatResult {
	return search.FlatResult{Album: album, Item: json.RawMessage(
		`{"albumDate":"` + date + `","albumName":"` + album + `","data":{"id":"` + id + `","type":"image"}}`)}
}

// newFrameWithPlaylist creates a paired frame whose playlist holds the given
// photo ids (set directly: running a search is not what is tested here).
func newFrameWithPlaylist(t *testing.T, ids ...string) int64 {
	t.Helper()
	frameID, _ := pairFully(t, "10.0.0.5")
	items := make([]interface{}, 0, len(ids))
	for _, id := range ids {
		items = append(items, playlistItem(id))
	}
	framesMu.Lock()
	frameStates[frameID].Items = items
	framesMu.Unlock()
	return frameID
}

// currentOf returns the photo getAllFrames lists as current for the frame.
func currentOf(t *testing.T, frameID int64) (Photo, bool) {
	t.Helper()
	all, err := GetAllFrames()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range all {
		if f["frame_id"] == frameID {
			v, ok := f["current"].(Photo)
			return v, ok
		}
	}
	t.Fatalf("frame %d not listed", frameID)
	return Photo{}, false
}

func TestPhotoOf(t *testing.T) {
	want := Photo{UUID: "abc-1", Album: "Trip to the park", Date: "2024-05-01"}
	if got := photoOf(playlistItemIn("abc-1", "Trip to the park", "2024-05-01")); got != want {
		t.Errorf("photoOf = %+v, want %+v", got, want)
	}
	// An item without an album still has an identity.
	if got := photoOf(playlistItemIn("abc-2", "", "2024-05-01")); got.UUID != "abc-2" || got.Album != "" {
		t.Errorf("photoOf without album = %+v", got)
	}
	for name, in := range map[string]interface{}{
		"other type":  "not a result",
		"nil":         nil,
		"invalid":     search.FlatResult{Item: json.RawMessage(`{not json`)},
		"no data.id":  search.FlatResult{Item: json.RawMessage(`{"data":{}}`)},
		"empty item":  search.FlatResult{},
		"wrong shape": search.FlatResult{Item: json.RawMessage(`[1,2]`)},
	} {
		if got := photoOf(in); got != (Photo{}) {
			t.Errorf("%s: photoOf = %+v, want empty", name, got)
		}
	}
}

// The admin page shows the photo an online frame is on: from the list when it
// loads, and from "current" events afterwards.
func TestCurrentPhoto_ListAndEvent(t *testing.T) {
	setup(t)
	frameID := newFrameWithPlaylist(t, "p1", "p2", "p3")

	events, unsubscribe := subscribeAdmin()
	defer unsubscribe()

	if _, ok := currentOf(t, frameID); ok {
		t.Error("a frame that was not handed a photo yet lists a current one")
	}

	// Offline (no event stream): handing out a photo is still recorded, but the
	// list shows nothing for a frame that is not online.
	if _, err := GetNextItem(frameID); err != nil {
		t.Fatal(err)
	}
	if v, ok := currentOf(t, frameID); ok {
		t.Errorf("offline frame lists current %+v", v)
	}

	// Online: the list shows the photo it was last handed.
	ch := RegisterSSEClient(frameID)
	defer UnregisterSSEClient(frameID, ch)
	if v, ok := currentOf(t, frameID); !ok || v.UUID != "p1" || v.Album != "Test album" || v.Date != "2024-01-02" {
		t.Errorf("online frame current = %+v (%v), want p1 with its album and date", v, ok)
	}

	// Drain what happened so far, then check the event for the next photo.
	for len(events) > 0 {
		<-events
	}
	if _, err := GetNextItem(frameID); err != nil {
		t.Fatal(err)
	}
	var got struct {
		Type    string `json:"type"`
		FrameID int64  `json:"frame_id"`
		UUID    string `json:"uuid"`
		Album   string `json:"album"`
		Date    string `json:"date"`
	}
	select {
	case payload := <-events:
		if err := json.Unmarshal([]byte(payload), &got); err != nil {
			t.Fatalf("event is not JSON: %v (%q)", err, payload)
		}
	case <-time.After(time.Second):
		t.Fatal("no admin event for the next photo")
	}
	if got.Type != "current" || got.FrameID != frameID || got.UUID != "p2" || got.Album != "Test album" || got.Date != "2024-01-02" {
		t.Errorf("event = %+v, want current for frame %d, uuid p2, album and date", got, frameID)
	}
	if v, _ := currentOf(t, frameID); v.UUID != "p2" {
		t.Errorf("list current = %+v, want p2", v)
	}

	// Going back updates it too.
	if _, err := GetPrevItem(frameID); err != nil {
		t.Fatal(err)
	}
	if v, _ := currentOf(t, frameID); v.UUID != "p1" {
		t.Errorf("after getPrev, current = %+v, want p1", v)
	}
}

// A paused frame is not handed a photo, so nothing changes or is announced; a
// rebuilt playlist has no current photo until the next one is handed out.
func TestCurrentPhoto_PausedAndRebuilt(t *testing.T) {
	setup(t)
	frameID := newFrameWithPlaylist(t, "p1", "p2")
	ch := RegisterSSEClient(frameID)
	defer UnregisterSSEClient(frameID, ch)

	if _, err := GetNextItem(frameID); err != nil {
		t.Fatal(err)
	}
	if err := PauseFrame(frameID, nil); err != nil {
		t.Fatal(err)
	}
	events, unsubscribe := subscribeAdmin()
	defer unsubscribe()
	if _, err := GetNextItem(frameID); err != ErrFramePaused {
		t.Fatalf("GetNextItem on a paused frame = %v, want ErrFramePaused", err)
	}
	if len(events) != 0 {
		t.Errorf("a paused frame announced a photo: %v", <-events)
	}
	if v, _ := currentOf(t, frameID); v.UUID != "p1" {
		t.Errorf("paused frame current = %+v, want the photo still on screen (p1)", v)
	}

	// Rebuilding the playlist forgets the position and the current photo.
	frame, _ := GetByID(frameID)
	if err := ReloadItemsForFrame(frame); err != nil {
		t.Fatal(err)
	}
	if v, ok := currentOf(t, frameID); ok {
		t.Errorf("after a rebuild, current = %+v, want none", v)
	}
}
