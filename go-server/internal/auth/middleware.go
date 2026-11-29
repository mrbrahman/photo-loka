package auth

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

// passwordChangeAllowed lists the routes a user who must change their password
// may still call: reading their profile and changing the password.
var passwordChangeAllowed = map[string]bool{
	"/api/me":          true,
	"/api/me/password": true,
}

// abortAuth ends the request with err as a standard JSON error.
func abortAuth(c *gin.Context, err *AppError) {
	c.AbortWithStatusJSON(err.StatusCode, gin.H{
		"error": gin.H{
			"message": err.Message,
			"code":    err.Code,
		},
	})
}

// authenticate resolves the caller to a user ID from, in order: an API token
// or JWT in a Bearer Authorization header, or (only when there is no Bearer
// token) the refreshToken cookie, which lets image/media requests that cannot send
// headers through.
func authenticate(c *gin.Context) (int64, bool) {
	var tokenStr string
	if parts := strings.SplitN(c.GetHeader("Authorization"), " ", 2); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		tokenStr = parts[1]
	}

	if tokenStr != "" {
		if strings.HasPrefix(tokenStr, APITokenPrefix) {
			rec, err := getAPIToken(hashToken(tokenStr))
			if err != nil || rec == nil {
				return 0, false
			}
			touchAPIToken(rec.TokenID)
			return rec.UserID, true
		}

		claims, err := VerifyAccessToken(tokenStr)
		if err != nil {
			return 0, false
		}
		return claims.UserID, true
	}

	if cookie, err := c.Cookie("refreshToken"); err == nil && cookie != "" {
		rec, err := getRefreshToken(hashToken(cookie))
		if err == nil && rec != nil {
			return rec.UserID, true
		}
	}
	return 0, false
}

// AuthMiddleware returns a Gin middleware that authenticates the request and
// loads the user's current state from the database, so that a role change, a
// disable, or a forced password change takes effect on the next request
// rather than when the access token expires.
func AuthMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		userID, ok := authenticate(c)
		if !ok {
			abortAuth(c, ErrInvalidToken)
			return
		}

		user, err := getUserByID(userID)
		if err != nil {
			log().Error("loading user for request", "user_id", userID, "error", err)
			c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{
				"error": gin.H{"message": "Internal error", "code": "INTERNAL_ERROR"},
			})
			return
		}
		if user == nil {
			abortAuth(c, ErrInvalidToken)
			return
		}
		if user.DisabledAt != nil {
			abortAuth(c, ErrAccountDisabled)
			return
		}
		if user.MustChangePassword && !passwordChangeAllowed[c.FullPath()] {
			abortAuth(c, ErrPasswordChangeRequired)
			return
		}

		c.Set("userId", user.UserID)
		c.Set("username", user.Username)
		c.Set("role", user.Role)
		c.Next()
	}
}

// MediaAuthMiddleware returns a Gin middleware that allows frame IPs to bypass
// authentication for media routes. Non-frame requests fall through to standard
// auth. allFrameIPs returns the current set of registered frame IPs (passed as
// a func so auth does not import frames).
func MediaAuthMiddleware(allFrameIPs func() map[string]struct{}) gin.HandlerFunc {
	return func(c *gin.Context) {
		// Extract client IP, stripping IPv6 prefix if present
		ip := c.ClientIP()
		if strings.HasPrefix(ip, "::ffff:") {
			ip = ip[7:]
		}

		// If the IP is a registered frame, bypass auth
		frameIPs := allFrameIPs()
		if _, isFrame := frameIPs[ip]; isFrame {
			c.Next()
			return
		}

		// Otherwise, use standard auth
		AuthMiddleware()(c)
	}
}

// AdminMiddleware returns a Gin middleware that requires admin role.
func AdminMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		role, exists := c.Get("role")
		if !exists || role.(string) != "admin" {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"error": gin.H{
					"message": "Admin access required",
					"code":    "FORBIDDEN",
				},
			})
			return
		}
		c.Next()
	}
}

// GetUserFromContext extracts user information from the Gin context.
// Returns userId, username, role.
func GetUserFromContext(c *gin.Context) (int64, string, string) {
	userId, _ := c.Get("userId")
	username, _ := c.Get("username")
	role, _ := c.Get("role")

	uid, _ := userId.(int64)
	uname, _ := username.(string)
	r, _ := role.(string)

	return uid, uname, r
}
