package auth

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
)

// AppError represents a structured application error with HTTP status code.
type AppError struct {
	Message    string `json:"message"`
	Code       string `json:"code"`
	StatusCode int    `json:"-"`
}

func (e *AppError) Error() string { return e.Message }

// Pre-defined errors
var (
	ErrInvalidCredentials = &AppError{
		Message:    "Invalid username or password",
		Code:       "INVALID_CREDENTIALS",
		StatusCode: http.StatusUnauthorized,
	}

	ErrAccountLocked = &AppError{
		Message:    "Account locked due to too many failed attempts",
		Code:       "ACCOUNT_LOCKED",
		StatusCode: http.StatusForbidden,
	}

	ErrAccountAlreadyLocked = &AppError{
		Message:    "Account is locked. Contact administrator.",
		Code:       "ACCOUNT_LOCKED",
		StatusCode: http.StatusForbidden,
	}

	ErrAccountDisabled = &AppError{
		Message:    "Account is disabled. Contact administrator.",
		Code:       "ACCOUNT_DISABLED",
		StatusCode: http.StatusForbidden,
	}

	ErrPasswordChangeRequired = &AppError{
		Message:    "You must change your password before continuing",
		Code:       "PASSWORD_CHANGE_REQUIRED",
		StatusCode: http.StatusForbidden,
	}

	ErrInvalidToken = &AppError{
		Message:    "Invalid or expired token",
		Code:       "INVALID_TOKEN",
		StatusCode: http.StatusUnauthorized,
	}

	ErrUserNotFound = &AppError{
		Message:    "User not found",
		Code:       "USER_NOT_FOUND",
		StatusCode: http.StatusNotFound,
	}

	ErrTokenNotFound = &AppError{
		Message:    "Token not found",
		Code:       "TOKEN_NOT_FOUND",
		StatusCode: http.StatusNotFound,
	}

	ErrUsernameExists = &AppError{
		Message:    "Username already exists",
		Code:       "USERNAME_EXISTS",
		StatusCode: http.StatusConflict,
	}

	ErrInvalidUsername = &AppError{
		Message:    "Username must be 3-32 characters: letters, digits, '.', '_' or '-'",
		Code:       "INVALID_USERNAME",
		StatusCode: http.StatusBadRequest,
	}

	ErrInvalidPassword = &AppError{
		Message:    "Password must be at least 8 characters",
		Code:       "INVALID_PASSWORD",
		StatusCode: http.StatusBadRequest,
	}

	ErrInvalidEmail = &AppError{
		Message:    "Invalid email address",
		Code:       "INVALID_EMAIL",
		StatusCode: http.StatusBadRequest,
	}

	ErrInvalidRole = &AppError{
		Message:    "Role must be 'admin' or 'user'",
		Code:       "INVALID_ROLE",
		StatusCode: http.StatusBadRequest,
	}

	ErrInvalidTokenName = &AppError{
		Message:    "Token name is required (max 64 characters)",
		Code:       "INVALID_TOKEN_NAME",
		StatusCode: http.StatusBadRequest,
	}

	ErrInvalidExpiry = &AppError{
		Message:    "Expiry must be between 1 and 36500 days",
		Code:       "INVALID_EXPIRY",
		StatusCode: http.StatusBadRequest,
	}

	ErrSelfRoleChange = &AppError{
		Message:    "Cannot change your own role",
		Code:       "SELF_ROLE_CHANGE",
		StatusCode: http.StatusBadRequest,
	}

	ErrSelfAction = &AppError{
		Message:    "You cannot do this to your own account",
		Code:       "SELF_ACTION",
		StatusCode: http.StatusBadRequest,
	}

	ErrWrongPassword = &AppError{
		Message:    "Current password is incorrect",
		Code:       "INVALID_CURRENT_PASSWORD",
		StatusCode: http.StatusBadRequest,
	}

	ErrSamePassword = &AppError{
		Message:    "New password must be different from the current one",
		Code:       "SAME_PASSWORD",
		StatusCode: http.StatusBadRequest,
	}
)

// RespondError writes err as the standard JSON error body. An *AppError keeps
// its own status and code; anything else is a 500 INTERNAL_ERROR.
func RespondError(c *gin.Context, err error) {
	var appErr *AppError
	if errors.As(err, &appErr) {
		c.JSON(appErr.StatusCode, gin.H{
			"error": gin.H{"message": appErr.Message, "code": appErr.Code},
		})
		return
	}
	c.JSON(http.StatusInternalServerError, gin.H{
		"error": gin.H{"message": err.Error(), "code": "INTERNAL_ERROR"},
	})
}
