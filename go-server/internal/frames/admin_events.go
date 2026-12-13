package frames

import (
	"encoding/json"
	"sync"
)

// Admin live updates. The admin Frames page needs to know when the set of
// pending pairing requests changes, when any frame's status (paired, online,
// paused) changes, and which photo each online frame is showing.
//
// Most events are bare signals ({"type":"requests"} or {"type":"frames"}): the
// page refetches the list, so a dropped one is harmless as long as a later one
// arrives. "current" carries data ({"type":"current","frame_id":3,"uuid":"...",
// "album":"...","date":"..."}): the page patches that frame's thumbnail and
// caption in place, and a dropped one is replaced by the next photo a few
// seconds later. The channels carry the
// ready-to-send JSON.

const (
	adminEventRequests = "requests" // pending pairing requests changed
	adminEventFrames   = "frames"   // a frame's status changed
)

var (
	adminMu   sync.Mutex
	adminSubs = make(map[chan string]struct{})
)

// subscribeAdmin returns a channel of admin events (JSON) and an unsubscribe
// func.
func subscribeAdmin() (chan string, func()) {
	ch := make(chan string, 32)
	adminMu.Lock()
	adminSubs[ch] = struct{}{}
	adminMu.Unlock()
	return ch, func() {
		adminMu.Lock()
		delete(adminSubs, ch)
		adminMu.Unlock()
	}
}

// publishAdmin signals every admin subscriber that something of the given kind
// changed. Never blocks: a subscriber whose buffer is full already has events
// queued and will refetch anyway.
func publishAdmin(kind string) {
	send(`{"type":"` + kind + `"}`)
}

// publishCurrent tells every admin subscriber which photo a frame was just
// handed (the one it is about to show).
func publishCurrent(frameID int64, p Photo) {
	b, err := json.Marshal(struct {
		Type    string `json:"type"`
		FrameID int64  `json:"frame_id"`
		Photo
	}{"current", frameID, p})
	if err != nil {
		return
	}
	send(string(b))
}

func send(payload string) {
	adminMu.Lock()
	defer adminMu.Unlock()
	for ch := range adminSubs {
		select {
		case ch <- payload:
		default:
		}
	}
}
