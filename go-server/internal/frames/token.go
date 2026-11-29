package frames

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"
)

// Frame authentication: each paired frame holds an opaque random token, sent by
// its browser as an HttpOnly cookie (so <img>/<video> requests carry it without
// URL changes). Only the SHA-256 of the token is stored (frames.token_hash). At
// runtime tokenIndex (hash -> frame_id, see manager.go) answers "which frame is
// this?" without touching the DB; it is updated whenever a token is issued or
// revoked.

const (
	// tokenCookieName is the cookie carrying the frame token.
	tokenCookieName = "frameToken"

	// tokenPrefix makes a leaked token recognizable (e.g. to secret scanners).
	tokenPrefix = "plf_"

	// tokenCookieMaxAge is the cookie lifetime. The token itself never expires;
	// browsers cap cookie lifetime (Chrome: 400 days), so the cookie is
	// re-issued on every authenticated frame request to keep sliding forward.
	tokenCookieMaxAge = 400 * 24 * 3600
)

// newToken returns a new random token and its hash.
func newToken() (token, hash string, err error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", "", fmt.Errorf("generating frame token: %w", err)
	}
	token = tokenPrefix + base64.RawURLEncoding.EncodeToString(b)
	return token, hashToken(token), nil
}

// hashToken returns the hex SHA-256 of a token.
func hashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

// frameIDForToken resolves a token to its frame via the in-memory index.
func frameIDForToken(token string) (int64, bool) {
	if token == "" {
		return 0, false
	}
	framesMu.RLock()
	defer framesMu.RUnlock()
	id, ok := tokenIndex[hashToken(token)]
	return id, ok
}

// FrameFromRequest returns the frame identified by the request's token cookie.
func FrameFromRequest(c *gin.Context) (int64, bool) {
	token, err := c.Cookie(tokenCookieName)
	if err != nil {
		return 0, false
	}
	return frameIDForToken(token)
}

// setTokenCookie sends (or, with an empty token, clears) the frame token cookie.
func setTokenCookie(c *gin.Context, token string) {
	maxAge := tokenCookieMaxAge
	if token == "" {
		maxAge = -1
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     tokenCookieName,
		Value:    token,
		MaxAge:   maxAge,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
}

// issueToken gives the frame a new token, replacing (revoking) any previous
// one, and returns the plain token. A browser still holding the old token is
// told over its event stream that it is no longer paired.
func issueToken(frameID int64) (string, error) {
	token, hash, err := newToken()
	if err != nil {
		return "", err
	}
	if err := setToken(frameID, &hash); err != nil {
		return "", err
	}

	framesMu.Lock()
	for h, id := range tokenIndex {
		if id == frameID {
			delete(tokenIndex, h)
		}
	}
	tokenIndex[hash] = frameID
	framesMu.Unlock()

	// An old browser may still be connected; the new one is not on the frame's
	// event stream yet (it is still on the pairing stream).
	notifySSE(frameID, "unpaired")
	publishAdmin(adminEventFrames)
	return token, nil
}

// UnpairFrame revokes the frame's token and keeps its configuration. The
// frame's browser is told over its event stream and returns to pairing.
func UnpairFrame(frameID int64) error {
	frame, err := GetByID(frameID)
	if err != nil {
		return err
	}
	if frame == nil {
		return fmt.Errorf("frame %d not found", frameID)
	}
	if err := setToken(frameID, nil); err != nil {
		return err
	}

	framesMu.Lock()
	if frame.TokenHash != nil {
		delete(tokenIndex, *frame.TokenHash)
	}
	framesMu.Unlock()

	notifySSE(frameID, "unpaired")
	publishAdmin(adminEventFrames)
	frLogger().Info("frame unpaired", "frame_id", frameID)
	return nil
}
