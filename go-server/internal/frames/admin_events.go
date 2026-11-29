package frames

import "sync"

// Admin live updates. The admin Frames page needs to know when the set of
// pending pairing requests changes or when any frame's status (paired, online,
// paused) changes. Events carry no data: they are signals and the page
// refetches the list, so a dropped signal is harmless as long as a later one
// arrives (subscriber channels hold at most one pending signal of each kind).

const (
	adminEventRequests = "requests" // pending pairing requests changed
	adminEventFrames   = "frames"   // a frame's status changed
)

var (
	adminMu   sync.Mutex
	adminSubs = make(map[chan string]struct{})
)

// subscribeAdmin returns a channel of admin signals and an unsubscribe func.
func subscribeAdmin() (chan string, func()) {
	ch := make(chan string, 8)
	adminMu.Lock()
	adminSubs[ch] = struct{}{}
	adminMu.Unlock()
	return ch, func() {
		adminMu.Lock()
		delete(adminSubs, ch)
		adminMu.Unlock()
	}
}

// publishAdmin signals every admin subscriber. Never blocks: a subscriber whose
// buffer is full already has signals queued and will refetch anyway.
func publishAdmin(kind string) {
	adminMu.Lock()
	defer adminMu.Unlock()
	for ch := range adminSubs {
		select {
		case ch <- kind:
		default:
		}
	}
}
