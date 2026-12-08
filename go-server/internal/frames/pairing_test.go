package frames

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"photo-loka/internal/database"
	"photo-loka/internal/push"
)

// setup opens a fresh migrated DB, clears package state and captures pairing
// notifications.
func setup(t *testing.T) *[]push.Payload {
	t.Helper()
	if err := database.Open(filepath.Join(t.TempDir(), "test.sqlite")); err != nil {
		t.Fatalf("opening db: %v", err)
	}
	pairMu.Lock()
	pending = make(map[string]*pairRequest)
	pairMu.Unlock()
	framesMu.Lock()
	frameStates = make(map[int64]*FrameState)
	tokenIndex = make(map[string]int64)
	framesMu.Unlock()

	var sent []push.Payload
	notifyAdminsFn = func(p push.Payload) { sent = append(sent, p) }
	t.Cleanup(func() {
		notifyAdminsFn = push.NotifyAdmins
		database.Close()
	})
	return &sent
}

func newCfg(name string) *Frame {
	return &Frame{FrameName: name, SearchStr: ""}
}

// pairFully runs request -> approve(create) -> claim and returns the frame id
// and token.
func pairFully(t *testing.T, ip string) (int64, string) {
	t.Helper()
	req, _, _, err := CreateRequest(ip, "ua", "")
	if err != nil {
		t.Fatalf("CreateRequest: %v", err)
	}
	frameID, err := ApproveRequest(req.ID, nil, newCfg("f-"+ip))
	if err != nil {
		t.Fatalf("ApproveRequest: %v", err)
	}
	token, id, err := ClaimRequest(req.ID)
	if err != nil {
		t.Fatalf("ClaimRequest: %v", err)
	}
	if id != frameID {
		t.Fatalf("claimed frame %d, approved %d", id, frameID)
	}
	return frameID, token
}

func TestPairing_FullFlow(t *testing.T) {
	sent := setup(t)

	req, approved, created, err := CreateRequest("10.0.0.5", "TV", "")
	if err != nil || approved || !created {
		t.Fatalf("CreateRequest = (%v, approved=%v, created=%v)", err, approved, created)
	}
	if len(req.Code) != 7 || req.Code[3] != '-' {
		t.Errorf("code %q is not like ABC-DEF", req.Code)
	}
	if len(*sent) != 1 || (*sent)[0].URL != pairNotifyURL || !strings.HasSuffix((*sent)[0].Tag, req.ID) {
		t.Fatalf("notification = %+v", *sent)
	}

	if l := ListRequests(); len(l) != 1 || l[0].ID != req.ID {
		t.Fatalf("ListRequests = %+v", l)
	}
	if _, _, err := ClaimRequest(req.ID); err != ErrNotApproved {
		t.Fatalf("claim before approval = %v, want ErrNotApproved", err)
	}

	frameID, err := ApproveRequest(req.ID, nil, newCfg("Living room"))
	if err != nil {
		t.Fatalf("ApproveRequest: %v", err)
	}
	if l := ListRequests(); len(l) != 0 {
		t.Errorf("approved request still listed: %+v", l)
	}

	token, id, err := ClaimRequest(req.ID)
	if err != nil || id != frameID {
		t.Fatalf("ClaimRequest = (%d, %v)", id, err)
	}
	if got, ok := frameIDForToken(token); !ok || got != frameID {
		t.Errorf("token resolves to (%d, %v), want %d", got, ok, frameID)
	}
	if f, _ := GetByID(frameID); f.TokenHash == nil || *f.TokenHash == token {
		t.Errorf("stored hash = %v; want a hash, not the plain token", f.TokenHash)
	}
	if _, _, err := ClaimRequest(req.ID); err != ErrRequestNotFound {
		t.Errorf("second claim = %v, want ErrRequestNotFound", err)
	}
}

func TestPairing_ReloadKeepsRequestAndDoesNotRenotify(t *testing.T) {
	sent := setup(t)
	first, _, _, _ := CreateRequest("10.0.0.5", "TV", "")
	again, _, created, err := CreateRequest("10.0.0.5", "TV", first.ID)
	if err != nil || created || again.ID != first.ID || again.Code != first.Code {
		t.Fatalf("reload = (%+v, created=%v, %v)", again, created, err)
	}
	if len(*sent) != 1 {
		t.Errorf("notifications = %d, want 1", len(*sent))
	}
}

func TestPairing_AttachReplacesToken(t *testing.T) {
	setup(t)
	frameID, oldToken := pairFully(t, "10.0.0.5")

	req, _, _, _ := CreateRequest("10.0.0.6", "new TV", "")
	if _, err := ApproveRequest(req.ID, &frameID, newCfg("renamed")); err != nil {
		t.Fatalf("attach: %v", err)
	}
	// Old token keeps working until the new browser claims.
	if _, ok := frameIDForToken(oldToken); !ok {
		t.Error("old token revoked before claim")
	}
	newToken, _, err := ClaimRequest(req.ID)
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if _, ok := frameIDForToken(oldToken); ok {
		t.Error("old token still valid after re-pair")
	}
	if id, ok := frameIDForToken(newToken); !ok || id != frameID {
		t.Error("new token not valid")
	}
	if f, _ := GetByID(frameID); f.FrameName != "renamed" {
		t.Errorf("attach did not update config: %q", f.FrameName)
	}
}

func TestPairing_AttachToMissingFrame(t *testing.T) {
	setup(t)
	req, _, _, _ := CreateRequest("10.0.0.5", "TV", "")
	missing := int64(999)
	if _, err := ApproveRequest(req.ID, &missing, newCfg("x")); err != ErrFrameNotFound {
		t.Errorf("err = %v, want ErrFrameNotFound", err)
	}
}

func TestPairing_UnpairAndDelete(t *testing.T) {
	setup(t)
	frameID, token := pairFully(t, "10.0.0.5")
	if err := UnpairFrame(frameID); err != nil {
		t.Fatalf("UnpairFrame: %v", err)
	}
	if _, ok := frameIDForToken(token); ok {
		t.Error("token valid after unpair")
	}
	if f, _ := GetByID(frameID); f == nil || f.TokenHash != nil {
		t.Errorf("frame after unpair = %+v; want present with no token", f)
	}

	_, token2 := pairFully(t, "10.0.0.7")
	id2, _ := frameIDForToken(token2)
	if err := DeleteFrame(id2); err != nil {
		t.Fatalf("DeleteFrame: %v", err)
	}
	if _, ok := frameIDForToken(token2); ok {
		t.Error("token valid after delete")
	}
}

func TestPairing_Reject(t *testing.T) {
	setup(t)
	req, _, _, _ := CreateRequest("10.0.0.5", "TV", "")
	events, _, detach, err := AttachStream(req.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer detach()
	if err := RejectRequest(req.ID); err != nil {
		t.Fatal(err)
	}
	if ev := <-events; ev != "rejected" {
		t.Errorf("event = %q", ev)
	}
	if _, _, err := ClaimRequest(req.ID); err != ErrRequestNotFound {
		t.Errorf("claim after reject = %v", err)
	}
}

func TestPairing_ApprovedEventOnStream(t *testing.T) {
	setup(t)
	req, _, _, _ := CreateRequest("10.0.0.5", "TV", "")
	events, state, detach, _ := AttachStream(req.ID)
	if state != "" {
		t.Errorf("state before approval = %q", state)
	}
	if _, err := ApproveRequest(req.ID, nil, newCfg("f")); err != nil {
		t.Fatal(err)
	}
	if ev := <-events; ev != "approved" {
		t.Errorf("event = %q", ev)
	}
	detach()
	// A browser reconnecting after approval is told immediately.
	_, state, detach2, _ := AttachStream(req.ID)
	defer detach2()
	if state != "approved" {
		t.Errorf("reconnect state = %q, want approved", state)
	}
}

// Several frames behind one address (NAT, Cloudflare) can pair at the same
// time; only the global cap limits pending requests.
func TestPairing_Limits(t *testing.T) {
	setup(t)

	for i := 0; i < maxPending; i++ {
		req, _, _, err := CreateRequest("203.0.113.7", "TV", "")
		if err != nil {
			t.Fatalf("request %d from the same address: %v", i+1, err)
		}
		_, _, detach, _ := AttachStream(req.ID)
		defer detach()
	}
	if n := len(ListRequests()); n != maxPending {
		t.Fatalf("pending = %d, want %d", n, maxPending)
	}
	if _, _, _, err := CreateRequest("203.0.113.8", "TV", ""); err != ErrTooManyRequests {
		t.Errorf("err = %v, want ErrTooManyRequests", err)
	}
}

func TestPairing_Expiry(t *testing.T) {
	setup(t)
	waiting, _, _, _ := CreateRequest("10.0.0.5", "TV", "")
	idle, _, _, _ := CreateRequest("10.0.0.6", "TV", "")
	_, _, detach, _ := AttachStream(waiting.ID)
	defer detach()

	// Age both past the TTL: the one with an open stream survives.
	pairMu.Lock()
	for _, r := range pending {
		r.lastActive = time.Now().Add(-2 * pairTTL)
	}
	pairMu.Unlock()

	l := ListRequests()
	if len(l) != 1 || l[0].ID != waiting.ID {
		t.Errorf("after TTL: %+v, want only %s (idle %s expired)", l, waiting.ID, idle.ID)
	}
}

// TestHTTP_PairingCookies drives the real handlers: request -> approve ->
// claim -> authenticated getNext, then revocation.
func TestHTTP_PairingCookies(t *testing.T) {
	setup(t)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterPublicRoutes(&r.RouterGroup)

	do := func(method, path string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.RemoteAddr = "10.0.0.5:4000"
		for _, c := range cookies {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	cookie := func(w *httptest.ResponseRecorder, name string) *http.Cookie {
		for _, c := range w.Result().Cookies() {
			if c.Name == name {
				return c
			}
		}
		return nil
	}

	if w := do("GET", "/frame/getNext"); w.Code != http.StatusUnauthorized {
		t.Fatalf("unpaired getNext = %d, want 401", w.Code)
	}

	w := do("POST", "/frame/pair/request")
	pairID := cookie(w, pairCookieName)
	if w.Code != 200 || pairID == nil || !pairID.HttpOnly {
		t.Fatalf("pair request = %d, cookie %+v", w.Code, pairID)
	}
	if w := do("POST", "/frame/pair/claim", pairID); w.Code != http.StatusConflict {
		t.Errorf("claim before approval = %d, want 409", w.Code)
	}
	if _, err := ApproveRequest(pairID.Value, nil, newCfg("f")); err != nil {
		t.Fatal(err)
	}

	w = do("POST", "/frame/pair/claim", pairID)
	tok := cookie(w, tokenCookieName)
	if w.Code != 200 || tok == nil || !tok.HttpOnly || tok.MaxAge <= 0 {
		t.Fatalf("claim = %d, token cookie %+v", w.Code, tok)
	}

	w = do("GET", "/frame/getNext", tok)
	if w.Code != 200 {
		t.Fatalf("paired getNext = %d: %s", w.Code, w.Body)
	}
	if cookie(w, tokenCookieName) == nil {
		t.Error("token cookie not re-issued on use")
	}

	id, _ := frameIDForToken(tok.Value)
	if err := UnpairFrame(id); err != nil {
		t.Fatal(err)
	}
	w = do("GET", "/frame/getNext", tok)
	if c := cookie(w, tokenCookieName); w.Code != http.StatusUnauthorized || c == nil || c.MaxAge >= 0 {
		t.Errorf("after unpair: %d, cookie %+v; want 401 and cleared cookie", w.Code, c)
	}
}

// The connected event carries the server version, which the frame page uses to
// notice a server restart (stable within a process), and the served app version
// when known.
func TestConnectedEvent(t *testing.T) {
	type payload struct {
		Type    string `json:"type"`
		Version string `json:"version"`
		App     string `json:"app"`
	}
	parse := func(ev string) payload {
		t.Helper()
		if !strings.HasPrefix(ev, "data: ") || !strings.HasSuffix(ev, "\n\n") {
			t.Fatalf("not an SSE data event: %q", ev)
		}
		var p payload
		if err := json.Unmarshal([]byte(strings.TrimSpace(strings.TrimPrefix(ev, "data: "))), &p); err != nil {
			t.Fatalf("event is not valid JSON: %v (%q)", err, ev)
		}
		return p
	}
	t.Cleanup(func() { appVersionFn = nil })

	appVersionFn = nil
	p := parse(connectedEvent())
	if p.Type != "connected" || p.Version == "" || p.Version != serverVersion {
		t.Errorf("payload = %+v, want type connected and version %q", p, serverVersion)
	}
	if p.App != "" || strings.Contains(connectedEvent(), `"app"`) {
		t.Errorf("app version present although none is known: %q", connectedEvent())
	}
	if connectedEvent() != connectedEvent() {
		t.Error("event changed between calls within one process")
	}

	Init(func() string { return "4.51.0" })
	if p := parse(connectedEvent()); p.App != "4.51.0" || p.Version != serverVersion {
		t.Errorf("payload = %+v, want app 4.51.0 and version %q", p, serverVersion)
	}
}

// pair/status reports where a browser stands without creating a request, so
// opening the frame page never notifies the admins; only POST pair/request does.
func TestHTTP_PairStatusStartsNothing(t *testing.T) {
	sent := setup(t)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterPublicRoutes(&r.RouterGroup)

	do := func(method, path string, cookies ...*http.Cookie) (int, map[string]string, *httptest.ResponseRecorder) {
		req := httptest.NewRequest(method, path, nil)
		req.RemoteAddr = "10.0.0.5:4000"
		for _, c := range cookies {
			req.AddCookie(c)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		var body map[string]string
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		return w.Code, body, w
	}
	cookieOf := func(w *httptest.ResponseRecorder, name string) *http.Cookie {
		for _, c := range w.Result().Cookies() {
			if c.Name == name {
				return c
			}
		}
		return nil
	}

	// A browser that never asked: "none", and checking it again changes nothing.
	for i := 0; i < 3; i++ {
		if code, body, w := do("GET", "/frame/pair/status"); code != 200 || body["status"] != "none" || cookieOf(w, pairCookieName) != nil {
			t.Fatalf("status for a new browser = %d %v", code, body)
		}
	}
	if len(*sent) != 0 || len(ListRequests()) != 0 {
		t.Fatalf("status created a request: %d notifications, %d requests", len(*sent), len(ListRequests()))
	}

	// A stale or unknown pair cookie is also "none".
	if _, body, _ := do("GET", "/frame/pair/status", &http.Cookie{Name: pairCookieName, Value: "nope"}); body["status"] != "none" {
		t.Errorf("unknown pair cookie: %v", body)
	}

	// Pressing the button (POST) creates the request; status then shows its code.
	_, posted, w := do("POST", "/frame/pair/request")
	pairID := cookieOf(w, pairCookieName)
	if posted["status"] != "pending" || pairID == nil || len(*sent) != 1 {
		t.Fatalf("POST pair/request = %v, cookie %v, %d notifications", posted, pairID, len(*sent))
	}
	_, body, _ := do("GET", "/frame/pair/status", pairID)
	if body["status"] != "pending" || body["code"] != posted["code"] {
		t.Errorf("status with a pending request = %v, want pending and code %q", body, posted["code"])
	}
	if len(*sent) != 1 {
		t.Errorf("status notified again: %d notifications", len(*sent))
	}

	// Approved and claimed: "paired" with the token cookie.
	if _, err := ApproveRequest(pairID.Value, nil, newCfg("f")); err != nil {
		t.Fatal(err)
	}
	if _, body, _ := do("GET", "/frame/pair/status", pairID); body["status"] != "approved" {
		t.Errorf("approved request: %v", body)
	}
	_, _, w = do("POST", "/frame/pair/claim", pairID)
	tok := cookieOf(w, tokenCookieName)
	if _, body, _ := do("GET", "/frame/pair/status", tok); body["status"] != "paired" {
		t.Errorf("with a token: %v", body)
	}

	// A rejected request is gone: back to "none".
	_, _, w = do("POST", "/frame/pair/request")
	second := cookieOf(w, pairCookieName)
	if err := RejectRequest(second.Value); err != nil {
		t.Fatal(err)
	}
	if _, body, _ := do("GET", "/frame/pair/status", second); body["status"] != "none" {
		t.Errorf("rejected request: %v", body)
	}
}
