package authn

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"photo-loka/internal/auth"
)

// RegisterRoutes registers authentication routes on the given router group.
func RegisterRoutes(rg *gin.RouterGroup) {
	rg.POST("/login", login)
	rg.POST("/refresh", refresh)
	rg.POST("/logout", logout)
}

// login authenticates a user and returns tokens.
// POST /api/authn/login
func login(c *gin.Context) {
	var body struct {
		Username string `json:"username" binding:"required"`
		Password string `json:"password" binding:"required"`
	}

	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{
			"error": gin.H{
				"message": "username and password are required",
				"code":    "INVALID_REQUEST",
			},
		})
		return
	}

	tokenPair, err := auth.Login(body.Username, body.Password, c.Request.UserAgent())
	if err != nil {
		// Unknown errors keep the historical 401 LOGIN_FAILED response.
		if _, ok := err.(*auth.AppError); !ok {
			err = &auth.AppError{Message: err.Error(), Code: "LOGIN_FAILED", StatusCode: http.StatusUnauthorized}
		}
		auth.RespondError(c, err)
		return
	}

	// Set refresh token as httponly cookie (30 days)
	auth.SetRefreshCookie(c, tokenPair.RefreshToken)

	c.JSON(http.StatusOK, gin.H{
		"accessToken": tokenPair.AccessToken,
		"user":        tokenPair.User,
	})
}

// refresh issues a new token pair from a valid refresh token.
// POST /api/authn/refresh
func refresh(c *gin.Context) {
	refreshToken, err := c.Cookie("refreshToken")
	if err != nil || refreshToken == "" {
		c.JSON(http.StatusUnauthorized, gin.H{
			"error": gin.H{
				"message": "No refresh token provided",
				"code":    "NO_REFRESH_TOKEN",
			},
		})
		return
	}

	tokenPair, err := auth.RefreshAccessToken(refreshToken)
	if err != nil {
		// Unknown errors keep the historical 401 REFRESH_FAILED response.
		if _, ok := err.(*auth.AppError); !ok {
			err = &auth.AppError{Message: err.Error(), Code: "REFRESH_FAILED", StatusCode: http.StatusUnauthorized}
		}

		// Clear the invalid cookie
		auth.ClearRefreshCookie(c)

		auth.RespondError(c, err)
		return
	}

	// Set new refresh token cookie (30 days)
	auth.SetRefreshCookie(c, tokenPair.RefreshToken)

	c.JSON(http.StatusOK, gin.H{
		"accessToken": tokenPair.AccessToken,
		"user":        tokenPair.User,
	})
}

// logout invalidates the refresh token and clears the cookie.
// POST /api/authn/logout
func logout(c *gin.Context) {
	refreshToken, err := c.Cookie("refreshToken")
	if err == nil && refreshToken != "" {
		auth.Logout(refreshToken)
	}

	// Clear the cookie
	auth.ClearRefreshCookie(c)

	c.Status(http.StatusOK)
}
