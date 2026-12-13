package frames

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// sseShutdown is closed once when the server begins graceful shutdown (wired via
// http.Server.RegisterOnShutdown -> ShutdownSSE). The /frame/events handler
// selects on it and returns, so an open (idle-but-live) frame EventSource does
// not hold srv.Shutdown open until its deadline.
var (
	sseShutdown     = make(chan struct{})
	sseShutdownOnce sync.Once
)

// ShutdownSSE signals all open frame SSE handlers to close. Idempotent;
// registered with the HTTP server via RegisterOnShutdown.
func ShutdownSSE() {
	sseShutdownOnce.Do(func() { close(sseShutdown) })
}

// RegisterPublicRoutes registers the frame routes that need no user login.
// The slideshow routes require a paired frame's token cookie; the pairing
// routes are open to any browser (they are what an unpaired frame uses).
func RegisterPublicRoutes(rg *gin.RouterGroup) {
	frame := rg.Group("/frame")
	{
		paired := frame.Group("", requireFrame())
		paired.GET("/getNext", getNext)
		paired.GET("/getPrev", getPrev)
		paired.GET("/events", events)

		frame.GET("/pair/status", pairStatus)
		frame.POST("/pair/request", pairRequestHandler)
		frame.GET("/pair/events", pairEvents)
		frame.POST("/pair/claim", pairClaim)
	}
}

// RegisterAdminRoutes registers admin-only frame management routes.
func RegisterAdminRoutes(rg *gin.RouterGroup) {
	rg.POST("/loadAllFrames", loadAllFrames)
	rg.GET("/getAllFrames", getAllFrames)
	rg.PUT("/updateFrame/:frame_id", updateFrame)
	rg.DELETE("/deleteFrame/:frame_id", deleteFrame)
	rg.POST("/pauseFrame/:frame_id", pauseFrame)
	rg.POST("/resumeFrame/:frame_id", resumeFrame)
	rg.POST("/unpairFrame/:frame_id", unpairFrame)

	rg.GET("/getFrameRequests", getFrameRequests)
	rg.POST("/approveFrameRequest/:request_id", approveFrameRequest)
	rg.POST("/rejectFrameRequest/:request_id", rejectFrameRequest)
	rg.GET("/frameEvents", adminEvents)
}

// apiError writes the standard JSON error body.
func apiError(c *gin.Context, status int, code, message string) {
	c.JSON(status, gin.H{"error": gin.H{"message": message, "code": code}})
}

// requireFrame authenticates the request as a paired frame (token cookie) and
// stores its id as "frameId". An unknown token (revoked, deleted frame, wrong
// server) is answered 401 and its cookie cleared, which tells the frame page to
// start pairing. A valid token's cookie is re-issued so its lifetime slides
// forward.
func requireFrame() gin.HandlerFunc {
	return func(c *gin.Context) {
		token, _ := c.Cookie(tokenCookieName)
		frameID, ok := frameIDForToken(token)
		if !ok {
			setTokenCookie(c, "")
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": gin.H{
				"message": "Frame is not paired",
				"code":    "FRAME_UNPAIRED",
			}})
			return
		}
		setTokenCookie(c, token)
		c.Set("frameId", frameID)
		c.Next()
	}
}

// startSSE writes the standard event-stream headers.
func startSSE(c *gin.Context) {
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	c.Header("X-Accel-Buffering", "no")
	c.Writer.Flush()
}

// serverVersion identifies this server process (its start time). It is sent in
// the "connected" event of the frame and pairing streams. A frame page that
// sees a different version than the one it first connected to knows the server
// was restarted (a new release, most likely) and reloads itself to pick up new
// code. A reconnect to the same process, e.g. after a network blip, has the
// same version and changes nothing.
var serverVersion = strconv.FormatInt(time.Now().UnixNano(), 10)

// appVersionFn returns the version of the web app the server is serving (the
// VERSION in sw.mjs), or "" if unknown. Set by Init.
var appVersionFn func() string

// Init sets where the frames package reads the served web app's version from.
// The version is sent in the "connected" event so a frame page without a
// service worker (plain HTTP), which cannot ask one for its version, can still
// report what it is running.
func Init(appVersion func() string) {
	appVersionFn = appVersion
}

// connectedEvent is the first event written on a frame or pairing stream.
func connectedEvent() string {
	ev := struct {
		Type    string `json:"type"`
		Version string `json:"version"`
		App     string `json:"app,omitempty"`
	}{Type: "connected", Version: serverVersion}
	if appVersionFn != nil {
		ev.App = appVersionFn()
	}
	b, _ := json.Marshal(ev)
	return "data: " + string(b) + "\n\n"
}

// sseKeepAlive is how often a comment line is written to an idle stream so a
// vanished client (unplugged TV, dropped Wi-Fi) is noticed by the failed write
// instead of looking connected forever.
const sseKeepAlive = 30 * time.Second

// clientIP returns the caller's address without an IPv6-mapped prefix.
func clientIP(c *gin.Context) string {
	return strings.TrimPrefix(c.ClientIP(), "::ffff:")
}

// frameItemResponse writes the result of GetNextItem / GetPrevItem. A paused
// frame is answered 423 (the page shows a notice and waits for the resume
// event); a frame whose playlist is empty (its search matches nothing, or it
// is being rebuilt) gets 200 with a null body, which the page treats as "ask
// again later".
func frameItemResponse(c *gin.Context, item interface{}, err error) {
	if err != nil {
		if errors.Is(err, ErrFramePaused) {
			apiError(c, http.StatusLocked, "FRAME_PAUSED", "Frame is paused")
			return
		}
		apiError(c, http.StatusNotFound, "FRAME_NOT_FOUND", err.Error())
		return
	}
	if item == nil {
		c.JSON(http.StatusOK, nil)
		return
	}
	c.JSON(http.StatusOK, item)
}

// getNext returns the next item for the requesting frame.
// GET /frame/getNext
func getNext(c *gin.Context) {
	item, err := GetNextItem(c.GetInt64("frameId"))
	frameItemResponse(c, item, err)
}

// getPrev returns the previous item for the requesting frame.
// GET /frame/getPrev
func getPrev(c *gin.Context) {
	item, err := GetPrevItem(c.GetInt64("frameId"))
	frameItemResponse(c, item, err)
}

// events is the SSE endpoint for frame push notifications.
// GET /frame/events
//
// Events (all written as {"type": ...}):
//
//	connected  first event; carries the server version and the served app
//	           version (see connectedEvent)
//	pause      the frame was paused (manually, or by its daily pause range)
//	resume     the frame was resumed
//	reload     the playlist was rebuilt (edit, reset schedule); the page needs
//	           to do nothing, its next getNext returns the new items
//	unpaired   the token was revoked or the frame was deleted; the page goes
//	           back to pairing
//
// A frame has one stream at a time: a new connection replaces the previous one
// (see RegisterSSEClient). While the stream is open the frame counts as online
// in Admin > Frames.
func events(c *gin.Context) {
	frameID := c.GetInt64("frameId")

	startSSE(c)

	// Register SSE client
	ch := RegisterSSEClient(frameID)
	defer UnregisterSSEClient(frameID, ch)

	// Send initial connected event
	io.WriteString(c.Writer, connectedEvent())
	c.Writer.Flush()

	clientGone := c.Request.Context().Done()
	keepAlive := time.NewTicker(sseKeepAlive)
	defer keepAlive.Stop()

	for {
		select {
		case <-sseShutdown:
			// Server shutting down: return so the connection goes idle and
			// srv.Shutdown completes without waiting for its deadline.
			return
		case <-clientGone:
			return
		case <-keepAlive.C:
			if _, err := io.WriteString(c.Writer, ": ping\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case event, ok := <-ch:
			if !ok {
				return
			}
			// Write SSE event (Node.js format: unnamed event with type in JSON payload)
			_, err := io.WriteString(c.Writer, fmt.Sprintf("data: {\"type\":\"%s\"}\n\n", event))
			if err != nil {
				return
			}
			c.Writer.Flush()
		}
	}
}

// pairCookieName holds the id of the browser's pending pairing request, so a
// reload keeps the same code. Scoped to the pairing routes.
const pairCookieName = "framePairId"

func setPairCookie(c *gin.Context, id string) {
	maxAge := 7 * 24 * 3600
	if id == "" {
		maxAge = -1
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     pairCookieName,
		Value:    id,
		MaxAge:   maxAge,
		Path:     "/frame/pair",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

// pairStatus tells an unpaired-or-paired browser where it stands, without
// starting anything: {status: "paired"} if it holds a valid token,
// {status: "pending"|"approved", code} if it has a pairing request waiting, else
// {status: "none"}. The frame page calls it on load and shows a "Request
// access" button for "none": a request (and the admins' notification) is made
// only when someone presses the button (see pairRequestHandler).
// GET /frame/pair/status
func pairStatus(c *gin.Context) {
	if _, ok := FrameFromRequest(c); ok {
		c.JSON(http.StatusOK, gin.H{"status": "paired"})
		return
	}
	id, _ := c.Cookie(pairCookieName)
	if req, approved, ok := LookupRequest(id); ok {
		status := "pending"
		if approved {
			status = "approved"
		}
		c.JSON(http.StatusOK, gin.H{"status": status, "code": req.Code})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "none"})
}

// pairRequestHandler starts (or resumes) a pairing request for this browser.
// POST /frame/pair/request
// Responds {status: "paired"} if the browser already holds a valid token, else
// {status: "pending"|"approved", code}.
func pairRequestHandler(c *gin.Context) {
	if _, ok := FrameFromRequest(c); ok {
		c.JSON(http.StatusOK, gin.H{"status": "paired"})
		return
	}

	existing, _ := c.Cookie(pairCookieName)
	req, approved, _, err := CreateRequest(clientIP(c), c.Request.UserAgent(), existing)
	if err != nil {
		switch {
		case errors.Is(err, ErrTooManyRequests):
			apiError(c, http.StatusTooManyRequests, "PAIR_BUSY", err.Error())
		default:
			apiError(c, http.StatusInternalServerError, "PAIR_FAILED", err.Error())
		}
		return
	}

	setPairCookie(c, req.ID)
	status := "pending"
	if approved {
		status = "approved"
	}
	c.JSON(http.StatusOK, gin.H{"status": status, "code": req.Code})
}

// pairEvents streams the outcome of this browser's pairing request: "connected"
// first (with the server versions, like the frame stream), then "approved" or
// "rejected". While it is open the request does not expire, so a frame can wait
// on its code for days (see pairing.go).
// GET /frame/pair/events
func pairEvents(c *gin.Context) {
	id, _ := c.Cookie(pairCookieName)
	ch, state, detach, err := AttachStream(id)
	if err != nil {
		apiError(c, http.StatusNotFound, "PAIR_REQUEST_NOT_FOUND", err.Error())
		return
	}
	defer detach()

	startSSE(c)
	io.WriteString(c.Writer, connectedEvent())
	if state != "" {
		io.WriteString(c.Writer, fmt.Sprintf("data: {\"type\":\"%s\"}\n\n", state))
	}
	c.Writer.Flush()

	clientGone := c.Request.Context().Done()
	keepAlive := time.NewTicker(sseKeepAlive)
	defer keepAlive.Stop()

	for {
		select {
		case <-sseShutdown:
			return
		case <-clientGone:
			return
		case <-keepAlive.C:
			if _, err := io.WriteString(c.Writer, ": ping\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case event := <-ch:
			if _, err := io.WriteString(c.Writer, fmt.Sprintf("data: {\"type\":\"%s\"}\n\n", event)); err != nil {
				return
			}
			c.Writer.Flush()
			if event == "rejected" {
				return
			}
		}
	}
}

// pairClaim exchanges an approved request for the frame's token cookie.
// POST /frame/pair/claim
func pairClaim(c *gin.Context) {
	id, _ := c.Cookie(pairCookieName)
	token, frameID, err := ClaimRequest(id)
	if err != nil {
		switch {
		case errors.Is(err, ErrRequestNotFound):
			apiError(c, http.StatusNotFound, "PAIR_REQUEST_NOT_FOUND", err.Error())
		case errors.Is(err, ErrNotApproved):
			apiError(c, http.StatusConflict, "PAIR_NOT_APPROVED", err.Error())
		default:
			apiError(c, http.StatusInternalServerError, "PAIR_FAILED", err.Error())
		}
		return
	}
	setTokenCookie(c, token)
	setPairCookie(c, "")
	c.JSON(http.StatusOK, gin.H{"frame_id": frameID})
}

// getFrameRequests lists pairing requests waiting for a decision.
// GET /getFrameRequests
func getFrameRequests(c *gin.Context) {
	c.JSON(http.StatusOK, ListRequests())
}

// approveFrameRequest approves a pairing request, creating a new frame from the
// body or, when attach_frame_id is given, updating that frame from it.
// POST /approveFrameRequest/:request_id
func approveFrameRequest(c *gin.Context) {
	var body struct {
		Frame
		AttachFrameID *int64 `json:"attach_frame_id"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		apiError(c, http.StatusBadRequest, "INVALID_BODY", "invalid request body: "+err.Error())
		return
	}
	if strings.TrimSpace(body.FrameName) == "" || strings.TrimSpace(body.SearchStr) == "" {
		apiError(c, http.StatusBadRequest, "INVALID_BODY", "frame_name and search_str are required")
		return
	}

	frameID, err := ApproveRequest(c.Param("request_id"), body.AttachFrameID, &body.Frame)
	if err != nil {
		switch {
		case errors.Is(err, ErrRequestNotFound):
			apiError(c, http.StatusNotFound, "PAIR_REQUEST_NOT_FOUND", err.Error())
		case errors.Is(err, ErrFrameNotFound):
			apiError(c, http.StatusNotFound, "FRAME_NOT_FOUND", err.Error())
		default:
			apiError(c, http.StatusInternalServerError, "APPROVE_FAILED", err.Error())
		}
		return
	}
	c.JSON(http.StatusOK, gin.H{"frame_id": frameID})
}

// rejectFrameRequest rejects a pairing request.
// POST /rejectFrameRequest/:request_id
func rejectFrameRequest(c *gin.Context) {
	if err := RejectRequest(c.Param("request_id")); err != nil {
		apiError(c, http.StatusNotFound, "PAIR_REQUEST_NOT_FOUND", err.Error())
		return
	}
	c.Status(http.StatusOK)
}

// unpairFrame revokes a frame's token, keeping its configuration.
// POST /unpairFrame/:frame_id
func unpairFrame(c *gin.Context) {
	frameID, err := strconv.ParseInt(c.Param("frame_id"), 10, 64)
	if err != nil {
		apiError(c, http.StatusBadRequest, "INVALID_PARAM", "invalid frame_id")
		return
	}
	if err := UnpairFrame(frameID); err != nil {
		apiError(c, http.StatusInternalServerError, "UNPAIR_FAILED", err.Error())
		return
	}
	c.Status(http.StatusOK)
}

// adminEvents streams change signals ({"type":"requests"|"frames"}) for the
// admin Frames page, which refetches on each one, and {"type":"current",
// "frame_id", "uuid", "album", "date"} when an online frame is handed its next
// photo, which the page uses to update that frame's thumbnail and caption in
// place.
// GET /frameEvents
func adminEvents(c *gin.Context) {
	ch, unsubscribe := subscribeAdmin()
	defer unsubscribe()

	startSSE(c)
	clientGone := c.Request.Context().Done()
	keepAlive := time.NewTicker(sseKeepAlive)
	defer keepAlive.Stop()

	for {
		select {
		case <-sseShutdown:
			return
		case <-clientGone:
			return
		case <-keepAlive.C:
			if _, err := io.WriteString(c.Writer, ": ping\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		case payload := <-ch:
			if _, err := io.WriteString(c.Writer, "data: "+payload+"\n\n"); err != nil {
				return
			}
			c.Writer.Flush()
		}
	}
}

// loadAllFrames reloads all frames from DB and reinitializes state.
// POST /loadAllFrames
func loadAllFrames(c *gin.Context) {
	if err := LoadAllFrames(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{
			"message": err.Error(),
			"code":    "LOAD_FAILED",
		}})
		return
	}

	// Re-schedule cron jobs to match the reloaded frame set.
	ScheduleAllFrameJobs()

	c.Status(http.StatusOK)
}

// getAllFrames returns all frames with their in-memory state.
// GET /getAllFrames
func getAllFrames(c *gin.Context) {
	frames, err := GetAllFrames()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{
			"message": err.Error(),
			"code":    "QUERY_FAILED",
		}})
		return
	}

	c.JSON(http.StatusOK, frames)
}

// updateFrame updates an existing frame.
// PUT /updateFrame/:frame_id
func updateFrame(c *gin.Context) {
	frameID, err := strconv.ParseInt(c.Param("frame_id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{
			"message": "invalid frame_id",
			"code":    "INVALID_PARAM",
		}})
		return
	}

	var frame Frame
	if err := c.ShouldBindJSON(&frame); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{
			"message": "invalid request body: " + err.Error(),
			"code":    "INVALID_BODY",
		}})
		return
	}

	if err := UpdateFrame(frameID, &frame); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{
			"message": err.Error(),
			"code":    "UPDATE_FAILED",
		}})
		return
	}

	c.Status(http.StatusOK)
}

// deleteFrame removes a frame.
// DELETE /deleteFrame/:frame_id
func deleteFrame(c *gin.Context) {
	frameID, err := strconv.ParseInt(c.Param("frame_id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{
			"message": "invalid frame_id",
			"code":    "INVALID_PARAM",
		}})
		return
	}

	if err := DeleteFrame(frameID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{
			"message": err.Error(),
			"code":    "DELETE_FAILED",
		}})
		return
	}

	c.Status(http.StatusOK)
}

// pauseFrame manually pauses a frame.
// POST /pauseFrame/:frame_id
func pauseFrame(c *gin.Context) {
	frameID, err := strconv.ParseInt(c.Param("frame_id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{
			"message": "invalid frame_id",
			"code":    "INVALID_PARAM",
		}})
		return
	}

	var body struct {
		ResumeAtSchedule *bool `json:"resumeAtSchedule"`
	}
	// Body is optional
	_ = c.ShouldBindJSON(&body)

	if err := PauseFrame(frameID, body.ResumeAtSchedule); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{
			"message": err.Error(),
			"code":    "PAUSE_FAILED",
		}})
		return
	}

	c.Status(http.StatusOK)
}

// resumeFrame manually resumes a frame.
// POST /resumeFrame/:frame_id
func resumeFrame(c *gin.Context) {
	frameID, err := strconv.ParseInt(c.Param("frame_id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": gin.H{
			"message": "invalid frame_id",
			"code":    "INVALID_PARAM",
		}})
		return
	}

	if err := ResumeFrame(frameID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{
			"message": err.Error(),
			"code":    "RESUME_FAILED",
		}})
		return
	}

	c.Status(http.StatusOK)
}
