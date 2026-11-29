package admin

import (
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"photo-loka/internal/auth"
)

// RegisterUsersRoutes registers user management routes on the given router group.
func RegisterUsersRoutes(rg *gin.RouterGroup) {
	rg.GET("/users", getUsers)
	rg.POST("/users", createUser)
	rg.PATCH("/users/:userId", updateUser)
	rg.POST("/users/:userId/reset-password", resetPassword)
	rg.POST("/users/:userId/disable", disableUser)
	rg.POST("/users/:userId/enable", enableUser)
	rg.POST("/users/:userId/unlock", unlockUser)
	rg.GET("/users/:userId/tokens", listUserTokens)
	rg.DELETE("/users/:userId/tokens/:tokenId", revokeUserToken)
}

// idParam reads a numeric path parameter. On a bad value it writes the 400
// response and returns false.
func idParam(c *gin.Context, name string) (int64, bool) {
	id, err := strconv.ParseInt(c.Param(name), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{"message": "Invalid " + name, "code": "INVALID_REQUEST"},
		})
		return 0, false
	}
	return id, true
}

// badRequest writes a 400 INVALID_REQUEST with message.
func badRequest(c *gin.Context, message string) {
	c.JSON(http.StatusBadRequest, gin.H{
		"error": gin.H{"message": message, "code": "INVALID_REQUEST"},
	})
}

// getUsers returns all users.
// GET /api/admin/users
func getUsers(c *gin.Context) {
	users, err := auth.GetAllUsers()
	if err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"users": users})
}

// createUser creates a new user. The user must change the password at first
// login.
// POST /api/admin/users
func createUser(c *gin.Context) {
	var body struct {
		Username string `json:"username" binding:"required"`
		Password string `json:"password" binding:"required"`
		Role     string `json:"role" binding:"required"`
		Email    string `json:"email"`
	}

	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "username, password, and role are required")
		return
	}

	userID, err := auth.CreateUser(body.Username, body.Password, body.Role, body.Email, true)
	if err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusCreated, gin.H{
		"user_id":  userID,
		"username": body.Username,
		"role":     body.Role,
	})
}

// updateUser changes a user's username, email and/or role. Only the fields
// present in the body are changed.
// PATCH /api/admin/users/:userId
func updateUser(c *gin.Context) {
	targetID, ok := idParam(c, "userId")
	if !ok {
		return
	}

	var body struct {
		Username *string `json:"username"`
		Email    *string `json:"email"`
		Role     *string `json:"role"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "invalid request body")
		return
	}

	actorID, _, _ := auth.GetUserFromContext(c)
	err := auth.UpdateUser(actorID, targetID, auth.UserPatch{
		Username: body.Username,
		Email:    body.Email,
		Role:     body.Role,
	})
	if err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// resetPassword sets a new password for a user, who must change it at next
// login. All the user's sessions end.
// POST /api/admin/users/:userId/reset-password
func resetPassword(c *gin.Context) {
	targetID, ok := idParam(c, "userId")
	if !ok {
		return
	}

	var body struct {
		Password string `json:"password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		badRequest(c, "password is required")
		return
	}

	actorID, _, _ := auth.GetUserFromContext(c)
	if err := auth.ResetPassword(actorID, targetID, body.Password); err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// disableUser disables a user account.
// POST /api/admin/users/:userId/disable
func disableUser(c *gin.Context) { setDisabled(c, true) }

// enableUser re-enables a disabled user account.
// POST /api/admin/users/:userId/enable
func enableUser(c *gin.Context) { setDisabled(c, false) }

func setDisabled(c *gin.Context, disabled bool) {
	targetID, ok := idParam(c, "userId")
	if !ok {
		return
	}

	actorID, _, _ := auth.GetUserFromContext(c)
	if err := auth.SetUserDisabled(actorID, targetID, disabled); err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// unlockUser unlocks a locked user account.
// POST /api/admin/users/:userId/unlock
func unlockUser(c *gin.Context) {
	targetID, ok := idParam(c, "userId")
	if !ok {
		return
	}

	if err := auth.UnlockUserByID(targetID); err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}

// listUserTokens lists a user's API tokens (never the secrets).
// GET /api/admin/users/:userId/tokens
func listUserTokens(c *gin.Context) {
	targetID, ok := idParam(c, "userId")
	if !ok {
		return
	}

	tokens, err := auth.ListAPITokens(targetID)
	if err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"tokens": tokens})
}

// revokeUserToken deletes one of a user's API tokens.
// DELETE /api/admin/users/:userId/tokens/:tokenId
func revokeUserToken(c *gin.Context) {
	targetID, ok := idParam(c, "userId")
	if !ok {
		return
	}
	tokenID, ok := idParam(c, "tokenId")
	if !ok {
		return
	}

	if err := auth.RevokeAPIToken(targetID, tokenID); err != nil {
		auth.RespondError(c, err)
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": true})
}
