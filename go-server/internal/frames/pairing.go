package frames

import (
	"crypto/rand"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"

	"photo-loka/internal/push"
)

// Pairing. An unpaired frame browser asks to be paired; the admins are
// notified, one approves the request (creating a new frame or attaching it to
// an existing one) and the browser then claims its token.
//
// Pending requests live in memory only. A request stays alive while its
// browser has the pairing event stream open (the frame can wait on its code for
// days, with a single notification); once no stream is open it expires after
// pairTTL. A restart drops all requests and the frames simply ask again.

const (
	// pairTTL is how long a request survives with no event stream connected.
	pairTTL = 15 * time.Minute

	// maxPending caps unauthenticated requests held in memory.
	maxPending = 10

	// pairCodeAlphabet omits characters that look alike (I L O 0 1).
	pairCodeAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	pairCodeLen      = 6

	// pairNotifyURL is the in-app route a pairing notification opens.
	pairNotifyURL = "/#/admin/frames"
)

var (
	ErrRequestNotFound = errors.New("pairing request not found or expired")
	ErrNotApproved     = errors.New("pairing request has not been approved")
	ErrFrameNotFound   = errors.New("frame not found")
	ErrTooManyRequests = errors.New("too many pending pairing requests")
)

// notifyAdminsFn sends the pairing notification. Package var so tests can
// observe it without a push service.
var notifyAdminsFn = push.NotifyAdmins

// pairRequest is one pending request. All fields are guarded by pairMu.
type pairRequest struct {
	ID         string
	Code       string
	IP         string
	UserAgent  string
	CreatedAt  time.Time
	streams    int       // open pairing event streams
	lastActive time.Time // creation, or the last time a stream closed
	approved   bool
	claiming   bool // a claim is in progress or done; a request is claimed once
	frameID    int64
	events     chan string // "approved" / "rejected", read by the event stream
}

// PendingRequest is the admin-facing view of a request waiting for a decision.
type PendingRequest struct {
	ID        string    `json:"id"`
	Code      string    `json:"code"`
	IP        string    `json:"ip"`
	UserAgent string    `json:"user_agent"`
	CreatedAt time.Time `json:"created_at"`
	Waiting   bool      `json:"waiting"` // the frame is showing the code right now
}

var (
	pairMu  sync.Mutex
	pending = make(map[string]*pairRequest) // request id -> request
)

// randomString returns n characters drawn from alphabet.
func randomString(alphabet string, n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	out := make([]byte, n)
	for i := range b {
		out[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(out), nil
}

// newPairCodeLocked returns a code like "K7M-4QX" not used by any pending request.
// Caller holds pairMu.
func newPairCodeLocked() (string, error) {
	for tries := 0; tries < 20; tries++ {
		raw, err := randomString(pairCodeAlphabet, pairCodeLen)
		if err != nil {
			return "", err
		}
		code := raw[:pairCodeLen/2] + "-" + raw[pairCodeLen/2:]
		taken := false
		for _, r := range pending {
			if r.Code == code {
				taken = true
				break
			}
		}
		if !taken {
			return code, nil
		}
	}
	return "", errors.New("could not generate a unique pairing code")
}

// pruneLocked drops requests that have had no event stream for pairTTL.
// Caller holds pairMu. Returns true if anything was removed.
func pruneLocked(now time.Time) bool {
	removed := false
	for id, r := range pending {
		if r.streams == 0 && now.Sub(r.lastActive) > pairTTL {
			delete(pending, id)
			removed = true
		}
	}
	return removed
}

// CreateRequest registers a pairing request for a browser at ip, or returns its
// existing one when existingID (from its pair cookie) is still pending, so a
// page reload keeps its code and does not notify again. created reports
// whether a new request was made.
func CreateRequest(ip, userAgent, existingID string) (req PendingRequest, approved, created bool, err error) {
	pairMu.Lock()
	pruned := pruneLocked(time.Now())

	if r, ok := pending[existingID]; ok && existingID != "" {
		view, appr := viewLocked(r), r.approved
		pairMu.Unlock()
		if pruned {
			publishAdmin(adminEventRequests)
		}
		return view, appr, false, nil
	}

	// No per-address limit: behind a reverse proxy or NAT (e.g. Cloudflare)
	// every device on a LAN shares one address, so only the global cap applies.
	// A browser that lost its cookie leaves an orphaned request that holds a
	// slot until it expires.
	if len(pending) >= maxPending {
		pairMu.Unlock()
		if pruned {
			publishAdmin(adminEventRequests)
		}
		return PendingRequest{}, false, false, ErrTooManyRequests
	}

	id, err := randomString("abcdef0123456789", 32)
	if err != nil {
		pairMu.Unlock()
		return PendingRequest{}, false, false, err
	}
	code, err := newPairCodeLocked()
	if err != nil {
		pairMu.Unlock()
		return PendingRequest{}, false, false, err
	}
	now := time.Now().Truncate(time.Second) // second precision: parses in every browser
	r := &pairRequest{
		ID:         id,
		Code:       code,
		IP:         ip,
		UserAgent:  userAgent,
		CreatedAt:  now,
		lastActive: now,
		events:     make(chan string, 4),
	}
	pending[id] = r
	view := viewLocked(r)
	pairMu.Unlock()

	frLogger().Info("pairing requested", "code", code, "ip", ip)
	publishAdmin(adminEventRequests)
	notifyAdminsFn(push.Payload{
		Title: "A photo frame wants to pair",
		Body:  fmt.Sprintf("Code %s from %s", code, ip),
		URL:   pairNotifyURL,
		Tag:   "frame-pair-" + id,
	})
	return view, false, true, nil
}

// LookupRequest returns the pending request with the given id, if there is one.
// It never creates a request, so it is safe to call for a browser that has not
// asked for pairing.
func LookupRequest(id string) (req PendingRequest, approved, ok bool) {
	pairMu.Lock()
	pruned := pruneLocked(time.Now())
	r, found := pending[id]
	if found && id != "" {
		req, approved, ok = viewLocked(r), r.approved, true
	}
	pairMu.Unlock()

	if pruned {
		publishAdmin(adminEventRequests)
	}
	return req, approved, ok
}

// viewLocked builds the admin view of r. Caller holds pairMu.
func viewLocked(r *pairRequest) PendingRequest {
	return PendingRequest{
		ID:        r.ID,
		Code:      r.Code,
		IP:        r.IP,
		UserAgent: r.UserAgent,
		CreatedAt: r.CreatedAt,
		Waiting:   r.streams > 0,
	}
}

// ListRequests returns requests waiting for an admin decision, oldest first.
func ListRequests() []PendingRequest {
	pairMu.Lock()
	pruned := pruneLocked(time.Now())
	out := make([]PendingRequest, 0, len(pending))
	for _, r := range pending {
		if !r.approved {
			out = append(out, viewLocked(r))
		}
	}
	pairMu.Unlock()

	if pruned {
		publishAdmin(adminEventRequests)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
	return out
}

// AttachStream connects a pairing event stream to the request. It returns the
// channel to read events from, the state at connect time ("approved" or ""), and
// a detach func to call when the stream ends.
func AttachStream(id string) (events <-chan string, state string, detach func(), err error) {
	pairMu.Lock()
	r, ok := pending[id]
	if !ok {
		pairMu.Unlock()
		return nil, "", nil, ErrRequestNotFound
	}
	r.streams++
	if r.approved {
		state = "approved"
	}
	pairMu.Unlock()
	publishAdmin(adminEventRequests)

	detach = func() {
		pairMu.Lock()
		if cur, ok := pending[id]; ok && cur == r {
			r.streams--
			r.lastActive = time.Now()
		}
		pairMu.Unlock()
		publishAdmin(adminEventRequests)
	}
	return r.events, state, detach, nil
}

// RejectRequest discards a pending request and tells the frame.
func RejectRequest(id string) error {
	pairMu.Lock()
	r, ok := pending[id]
	if !ok {
		pairMu.Unlock()
		return ErrRequestNotFound
	}
	delete(pending, id)
	select {
	case r.events <- "rejected":
	default:
	}
	pairMu.Unlock()

	frLogger().Info("pairing rejected", "code", r.Code)
	publishAdmin(adminEventRequests)
	return nil
}

// ApproveRequest approves a request. With attachTo nil a new frame is created
// from cfg; otherwise the existing frame is updated from cfg. The frame is
// paired when its browser claims the request (ClaimRequest). Returns the
// frame_id.
func ApproveRequest(id string, attachTo *int64, cfg *Frame) (int64, error) {
	pairMu.Lock()
	pruneLocked(time.Now())
	r, ok := pending[id]
	if !ok || r.approved {
		pairMu.Unlock()
		return 0, ErrRequestNotFound
	}
	pairMu.Unlock()

	var frameID int64
	if attachTo != nil {
		frameID = *attachTo
		existing, err := GetByID(frameID)
		if err != nil {
			return 0, err
		}
		if existing == nil {
			return 0, ErrFrameNotFound
		}
		if err := UpdateFrame(frameID, cfg); err != nil {
			return 0, err
		}
	} else {
		var err error
		if frameID, err = createFrame(cfg); err != nil {
			return 0, err
		}
	}

	pairMu.Lock()
	r, ok = pending[id]
	if !ok {
		// The request vanished (expired or rejected) while the frame was being
		// saved. The frame stays, unpaired; the admin can attach a later request.
		pairMu.Unlock()
		publishAdmin(adminEventFrames)
		return frameID, ErrRequestNotFound
	}
	r.approved = true
	r.frameID = frameID
	select {
	case r.events <- "approved":
	default:
	}
	pairMu.Unlock()

	frLogger().Info("pairing approved", "code", r.Code, "frame_id", frameID)
	publishAdmin(adminEventRequests)
	publishAdmin(adminEventFrames)
	return frameID, nil
}

// ClaimRequest completes pairing: for an approved request it issues the frame's
// token (replacing any previous one), consumes the request and returns the
// plain token. A request can be claimed once.
func ClaimRequest(id string) (token string, frameID int64, err error) {
	pairMu.Lock()
	r, ok := pending[id]
	if !ok {
		pairMu.Unlock()
		return "", 0, ErrRequestNotFound
	}
	if !r.approved {
		pairMu.Unlock()
		return "", 0, ErrNotApproved
	}
	if r.claiming {
		pairMu.Unlock()
		return "", 0, ErrRequestNotFound
	}
	r.claiming = true
	frameID = r.frameID
	pairMu.Unlock()

	token, err = issueToken(frameID)
	if err != nil {
		pairMu.Lock()
		r.claiming = false
		pairMu.Unlock()
		return "", 0, err
	}

	pairMu.Lock()
	delete(pending, id)
	pairMu.Unlock()

	frLogger().Info("pairing claimed", "frame_id", frameID)
	publishAdmin(adminEventRequests)
	return token, frameID, nil
}
