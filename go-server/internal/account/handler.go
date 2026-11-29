// Package account holds the self-service endpoints a logged-in user uses on
// their own account: profile, password, sessions and API tokens.
package account

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"photo-loka/internal/auth"
)

// RegisterRoutes registers the account routes on the given (authenticated)
// router group.
func RegisterRoutes(rg *gin.RouterGroup) {
	rg.GET("/me", getMe)
	rg.PATCH("/me", updateMe)
	rg.POST("/me/password", changePassword)
	rg.GET("/me/sessions", getSessions)
	rg.GET("/me/tokens", listTokens)
	rg.POST("/me/tokens", createToken)
	rg.DELETE("/me/tokens/:tokenId", revokeToken)
}

func badRequest(c *gin.Context, message string) {
	c.JSON(http.StatusBadRequest, gin.H{
		"error": gin.H{"message": message, "code": "INVALID_REQUEST"},
	})
}

// getMe returns the caller's profile.
// GET /api/me
func getMe(c *gin.Context) {
	userID, _, _ := auth.GetUserFromContext(c)
	user, err := auth.GetUser(userID)
	if err != nil {
		auth.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, user)
}

// updateMe changes the caller's email. The username and role are admin-only.
// PATCH /api/me
func updateMe(c *gin.Context) {
	var body struct {
		Email string `json:"email"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "invalid request body")
		return
	}

	userID, _, _ := auth.GetUserFromContext(c)
	if err := auth.UpdateOwnEmail(userID, body.Email); err != nil {
		auth.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// changePassword replaces the caller's password, ends all their sessions and
// starts a new one for this device.
// POST /api/me/password
func changePassword(c *gin.Context) {
	var body struct {
		CurrentPassword string `json:"current_password" binding:"required"`
		NewPassword     string `json:"new_password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "current_password and new_password are required")
		return
	}

	userID, _, _ := auth.GetUserFromContext(c)
	pair, err := auth.ChangePassword(userID, body.CurrentPassword, body.NewPassword, c.Request.UserAgent())
	if err != nil {
		auth.RespondError(c, err)
		return
	}

	auth.SetRefreshCookie(c, pair.RefreshToken)
	c.JSON(http.StatusOK, gin.H{
		"accessToken": pair.AccessToken,
		"user":        pair.User,
	})
}

// getSessions lists the caller's active sessions.
// GET /api/me/sessions
func getSessions(c *gin.Context) {
	userID, _, _ := auth.GetUserFromContext(c)
	current, _ := c.Cookie("refreshToken")
	sessions, err := auth.ListSessions(userID, current)
	if err != nil {
		auth.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"sessions": sessions})
}

// listTokens lists the caller's API tokens (never the secrets).
// GET /api/me/tokens
func listTokens(c *gin.Context) {
	userID, _, _ := auth.GetUserFromContext(c)
	tokens, err := auth.ListAPITokens(userID)
	if err != nil {
		auth.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"tokens": tokens})
}

// createToken makes an API token for the caller. The token is returned once.
// POST /api/me/tokens
func createToken(c *gin.Context) {
	var body struct {
		Name          string `json:"name" binding:"required"`
		ExpiresInDays int    `json:"expiresInDays"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "name is required")
		return
	}
	if body.ExpiresInDays == 0 {
		body.ExpiresInDays = 365
	}

	userID, _, _ := auth.GetUserFromContext(c)
	token, err := auth.CreateAPIToken(userID, body.Name, body.ExpiresInDays)
	if err != nil {
		auth.RespondError(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{
		"token":         token,
		"expiresInDays": body.ExpiresInDays,
	})
}

// revokeToken deletes one of the caller's API tokens.
// DELETE /api/me/tokens/:tokenId
func revokeToken(c *gin.Context) {
	tokenID, err := strconv.ParseInt(c.Param("tokenId"), 10, 64)
	if err != nil {
		badRequest(c, "Invalid tokenId")
		return
	}

	userID, _, _ := auth.GetUserFromContext(c)
	if err := auth.RevokeAPIToken(userID, tokenID); err != nil {
		auth.RespondError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true})
}
