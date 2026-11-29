package auth

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

const refreshCookieName = "refreshToken"

// SetRefreshCookie sends the refresh token as an httponly cookie (30 days).
func SetRefreshCookie(c *gin.Context, token string) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     refreshCookieName,
		Value:    token,
		MaxAge:   RefreshTokenExpiryDays * 24 * 3600,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	})
}

// ClearRefreshCookie removes the refresh token cookie.
func ClearRefreshCookie(c *gin.Context) {
	http.SetCookie(c.Writer, &http.Cookie{
		Name:     refreshCookieName,
		Value:    "",
		MaxAge:   -1,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
	})
}
