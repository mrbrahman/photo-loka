package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"log/slog"
	"net/mail"
	"regexp"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"

	"photo-loka/internal/config"
)

const (
	AccessTokenExpiry      = 15 * time.Minute
	RefreshTokenExpiryDays = 30
	MaxFailedAttempts      = 5
	BcryptCost             = 10

	MinPasswordLen  = 8
	MaxAPITokenDays = 36500
	maxTokenNameLen = 64
	maxEmailLen     = 254
	timeLayout      = "2006-01-02 15:04:05"
	RoleAdmin       = "admin"
	RoleUser        = "user"
	APITokenPrefix  = "pl_"
)

var usernameRe = regexp.MustCompile(`^[A-Za-z0-9._-]{3,32}$`)

// jwtSecret is the process-wide HMAC signing key, set once via Init at startup.
// log is the package logger. Auth is a stateless singleton: it holds only
// this config, so its API is package-level functions rather than a struct.
var jwtSecret []byte

// log resolves the current default handler at call time (see frames.frLogger).
func log() *slog.Logger { return slog.Default() }

// Init caches the JWT signing secret (as bytes) from config.Startup. Called
// once at startup, after LoadStartupConfig. Caching avoids a string->[]byte
// conversion on every sign/verify.
func Init() {
	jwtSecret = []byte(config.Startup.JWTSecret)
}

// TokenPair holds an access token, refresh token, and user info.
type TokenPair struct {
	AccessToken  string   `json:"accessToken"`
	RefreshToken string   `json:"refreshToken"`
	User         UserInfo `json:"user"`
}

// UserInfo is the public user information returned with tokens.
type UserInfo struct {
	UserID             int64  `json:"user_id"`
	Username           string `json:"username"`
	Role               string `json:"role"`
	MustChangePassword bool   `json:"must_change_password"`
}

// Claims represents the JWT claims for access tokens. Role and
// MustChangePassword are a convenience for the web UI only: the middleware
// reads the current values from the database on every request.
type Claims struct {
	UserID             int64  `json:"userId"`
	Username           string `json:"username"`
	Role               string `json:"role"`
	MustChangePassword bool   `json:"mcp,omitempty"`
	jwt.RegisteredClaims
}

// UserPatch holds the fields an admin may change on a user. A nil field is
// left as is. An empty Email clears it.
type UserPatch struct {
	Username *string
	Email    *string
	Role     *string
}

// --- Validation ---

// ValidRole reports whether role is a defined role.
func ValidRole(role string) bool {
	return role == RoleAdmin || role == RoleUser
}

func validateUsername(username string) error {
	if !usernameRe.MatchString(username) {
		return ErrInvalidUsername
	}
	return nil
}

func validatePassword(password string) error {
	if len(password) < MinPasswordLen {
		return ErrInvalidPassword
	}
	return nil
}

// normalizeEmail trims email and validates it. An empty email is valid and is
// returned as nil (stored as NULL).
func normalizeEmail(email string) (*string, error) {
	email = strings.TrimSpace(email)
	if email == "" {
		return nil, nil
	}
	addr, err := mail.ParseAddress(email)
	// ParseAddress also accepts "Name <a@b>"; only a bare address is wanted.
	if err != nil || addr.Address != email || len(email) > maxEmailLen {
		return nil, ErrInvalidEmail
	}
	return &email, nil
}

// --- Users ---

// CreateUser hashes the password and creates a new user. mustChange makes the
// user choose a new password at their first login.
func CreateUser(username, password, role, email string, mustChange bool) (int64, error) {
	if err := validateUsername(username); err != nil {
		return 0, err
	}
	if err := validatePassword(password); err != nil {
		return 0, err
	}
	if !ValidRole(role) {
		return 0, ErrInvalidRole
	}
	emailPtr, err := normalizeEmail(email)
	if err != nil {
		return 0, err
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(password), BcryptCost)
	if err != nil {
		return 0, fmt.Errorf("hashing password: %w", err)
	}
	id, err := insertUser(username, string(hash), role, emailPtr, mustChange)
	if err != nil {
		return 0, err
	}
	log().Info("user created", "username", username, "role", role)
	return id, nil
}

// GetUser returns a user by ID.
func GetUser(userID int64) (*User, error) {
	u, err := getUserByID(userID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, ErrUserNotFound
	}
	return u, nil
}

// GetAllUsers returns all users.
func GetAllUsers() ([]User, error) {
	return getAllUsers()
}

// UpdateUser applies patch to a user. An admin cannot change their own role.
func UpdateUser(actorID, targetID int64, patch UserPatch) error {
	user, err := GetUser(targetID)
	if err != nil {
		return err
	}

	username, email, role := user.Username, user.Email, user.Role

	if patch.Username != nil {
		if err := validateUsername(*patch.Username); err != nil {
			return err
		}
		username = *patch.Username
	}
	if patch.Email != nil {
		if email, err = normalizeEmail(*patch.Email); err != nil {
			return err
		}
	}
	if patch.Role != nil {
		if !ValidRole(*patch.Role) {
			return ErrInvalidRole
		}
		if *patch.Role != user.Role && actorID == targetID {
			return ErrSelfRoleChange
		}
		role = *patch.Role
	}

	if err := updateUserProfile(targetID, username, email, role); err != nil {
		return err
	}
	log().Info("user updated", "user_id", targetID, "by", actorID)
	return nil
}

// UpdateOwnEmail lets a user set or clear their own email.
func UpdateOwnEmail(userID int64, email string) error {
	emailPtr, err := normalizeEmail(email)
	if err != nil {
		return err
	}
	return updateEmail(userID, emailPtr)
}

// ResetPassword sets a new password on another user's account, makes them
// change it at next login, clears any lock, and ends all their sessions.
func ResetPassword(actorID, targetID int64, newPassword string) error {
	if actorID == targetID {
		return ErrSelfAction
	}
	if err := validatePassword(newPassword); err != nil {
		return err
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), BcryptCost)
	if err != nil {
		return fmt.Errorf("hashing password: %w", err)
	}
	if err := setPassword(targetID, string(hash), true); err != nil {
		return err
	}
	if err := deleteUserRefreshTokens(targetID); err != nil {
		return err
	}
	log().Info("password reset by admin", "user_id", targetID, "by", actorID)
	return nil
}

// ResetPasswordByUsername is the CLI recovery entry (for example when the only
// admin forgot their password). It works like ResetPassword with no acting user.
func ResetPasswordByUsername(username, newPassword string) error {
	user, err := getUserByUsername(username)
	if err != nil {
		return fmt.Errorf("looking up user: %w", err)
	}
	if user == nil {
		return ErrUserNotFound
	}
	return ResetPassword(0, user.UserID, newPassword)
}

// SetUserDisabled disables or re-enables another user's account. Disabling
// ends all their sessions and deletes their API tokens.
func SetUserDisabled(actorID, targetID int64, disabled bool) error {
	if actorID == targetID {
		return ErrSelfAction
	}
	if err := setDisabled(targetID, disabled); err != nil {
		return err
	}
	if disabled {
		if err := deleteUserRefreshTokens(targetID); err != nil {
			return err
		}
		if err := deleteUserAPITokens(targetID); err != nil {
			return err
		}
	}
	log().Info("user disabled state changed", "user_id", targetID, "disabled", disabled, "by", actorID)
	return nil
}

// UnlockUser unlocks a user account by username.
func UnlockUser(username string) error {
	if err := clearUserLock(username); err != nil {
		return err
	}
	log().Info("user unlocked", "username", username)
	return nil
}

// UnlockUserByID unlocks a user account by ID.
func UnlockUserByID(userID int64) error {
	if err := clearUserLockByID(userID); err != nil {
		return err
	}
	log().Info("user unlocked", "user_id", userID)
	return nil
}

// recordFailedAttempt counts a wrong password and locks the account at the
// threshold. It returns the error to give the caller: ErrAccountLocked when
// this attempt locked the account, otherwise wrongPassword.
func recordFailedAttempt(user *User, wrongPassword error) error {
	_ = incrementFailedAttempts(user.UserID)
	if user.FailedLoginAttempts+1 >= MaxFailedAttempts {
		_ = lockUser(user.UserID)
		log().Warn("account locked due to failed attempts", "username", user.Username)
		return ErrAccountLocked
	}
	return wrongPassword
}

// newSession creates a session (refresh token) and an access token for user.
func newSession(user *User, userAgent string) (*TokenPair, error) {
	accessToken, err := generateAccessToken(user)
	if err != nil {
		return nil, fmt.Errorf("generating access token: %w", err)
	}

	refreshToken := generateRefreshToken()
	if err := saveRefreshToken(user.UserID, hashToken(refreshToken), refreshExpiry(), userAgent); err != nil {
		return nil, fmt.Errorf("saving refresh token: %w", err)
	}

	return &TokenPair{
		AccessToken:  accessToken,
		RefreshToken: refreshToken,
		User:         userInfo(user),
	}, nil
}

func userInfo(u *User) UserInfo {
	return UserInfo{
		UserID:             u.UserID,
		Username:           u.Username,
		Role:               u.Role,
		MustChangePassword: u.MustChangePassword,
	}
}

func refreshExpiry() string {
	return time.Now().Add(time.Duration(RefreshTokenExpiryDays) * 24 * time.Hour).Format(timeLayout)
}

// Login authenticates a user and returns a token pair. userAgent labels the
// new session.
func Login(username, password, userAgent string) (*TokenPair, error) {
	user, err := getUserByUsername(username)
	if err != nil {
		return nil, fmt.Errorf("looking up user: %w", err)
	}
	if user == nil {
		return nil, ErrInvalidCredentials
	}

	// Check if account is locked
	if user.LockedAt != nil {
		return nil, ErrAccountAlreadyLocked
	}

	// Verify password
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)); err != nil {
		return nil, recordFailedAttempt(user, ErrInvalidCredentials)
	}

	// Checked after the password so a wrong guess does not reveal that a
	// username belongs to a disabled account.
	if user.DisabledAt != nil {
		return nil, ErrAccountDisabled
	}

	// Successful login - reset failed attempts
	if user.FailedLoginAttempts > 0 {
		_ = resetFailedAttempts(user.UserID)
	}

	pair, err := newSession(user, userAgent)
	if err != nil {
		return nil, err
	}
	log().Info("user logged in", "username", username)
	return pair, nil
}

// RefreshAccessToken validates a refresh token and issues a new token pair
// (sliding expiration). The session row is kept and its token rotated.
func RefreshAccessToken(refreshToken string) (*TokenPair, error) {
	oldHash := hashToken(refreshToken)

	rec, err := getRefreshToken(oldHash)
	if err != nil {
		return nil, fmt.Errorf("looking up refresh token: %w", err)
	}
	if rec == nil {
		return nil, ErrInvalidToken
	}

	user, err := getUserByID(rec.UserID)
	if err != nil {
		return nil, err
	}
	if user == nil {
		_ = deleteRefreshToken(oldHash)
		return nil, ErrInvalidToken
	}
	if user.DisabledAt != nil {
		_ = deleteUserRefreshTokens(user.UserID)
		return nil, ErrAccountDisabled
	}

	accessToken, err := generateAccessToken(user)
	if err != nil {
		return nil, fmt.Errorf("generating access token: %w", err)
	}

	newRefreshToken := generateRefreshToken()
	rotated, err := rotateRefreshToken(rec.TokenID, oldHash, hashToken(newRefreshToken), refreshExpiry())
	if err != nil {
		return nil, err
	}
	if !rotated {
		// A concurrent refresh with the same token won.
		return nil, ErrInvalidToken
	}

	return &TokenPair{
		AccessToken:  accessToken,
		RefreshToken: newRefreshToken,
		User:         userInfo(user),
	}, nil
}

// ChangePassword lets a user replace their own password. It ends all their
// sessions and returns a fresh one for the caller, so only this device stays
// logged in. Wrong current passwords count toward the lockout, like a login.
func ChangePassword(userID int64, current, newPassword, userAgent string) (*TokenPair, error) {
	user, err := GetUser(userID)
	if err != nil {
		return nil, err
	}
	if user.LockedAt != nil {
		return nil, ErrAccountAlreadyLocked
	}
	if err := bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(current)); err != nil {
		return nil, recordFailedAttempt(user, ErrWrongPassword)
	}
	if err := validatePassword(newPassword); err != nil {
		return nil, err
	}
	if newPassword == current {
		return nil, ErrSamePassword
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), BcryptCost)
	if err != nil {
		return nil, fmt.Errorf("hashing password: %w", err)
	}
	if err := setPassword(userID, string(hash), false); err != nil {
		return nil, err
	}
	if err := deleteUserRefreshTokens(userID); err != nil {
		return nil, err
	}

	user.MustChangePassword = false
	log().Info("password changed", "username", user.Username)
	return newSession(user, userAgent)
}

// Logout deletes the refresh token from the database.
func Logout(refreshToken string) {
	tokenHash := hashToken(refreshToken)
	_ = deleteRefreshToken(tokenHash)
}

// ListSessions returns a user's active sessions. currentRefreshToken, when
// non-empty, marks the caller's own session.
func ListSessions(userID int64, currentRefreshToken string) ([]Session, error) {
	currentHash := ""
	if currentRefreshToken != "" {
		currentHash = hashToken(currentRefreshToken)
	}
	return listSessions(userID, currentHash)
}

// VerifyAccessToken parses and validates a JWT access token.
func VerifyAccessToken(tokenStr string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenStr, &Claims{}, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", token.Header["alg"])
		}
		return jwtSecret, nil
	})
	if err != nil {
		return nil, ErrInvalidToken
	}

	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, ErrInvalidToken
	}

	return claims, nil
}

// --- API tokens ---

// CreateAPIToken makes a long-lived token for userID and returns the plain
// token, which is not stored and cannot be shown again.
func CreateAPIToken(userID int64, name string, expiresInDays int) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > maxTokenNameLen {
		return "", ErrInvalidTokenName
	}
	if expiresInDays < 1 || expiresInDays > MaxAPITokenDays {
		return "", ErrInvalidExpiry
	}

	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	token := APITokenPrefix + hex.EncodeToString(b)

	expiresAt := time.Now().Add(time.Duration(expiresInDays) * 24 * time.Hour).Format(timeLayout)
	if _, err := insertAPIToken(userID, name, hashToken(token), expiresAt); err != nil {
		return "", err
	}
	log().Info("API token created", "user_id", userID, "name", name, "expires_in_days", expiresInDays)
	return token, nil
}

// ListAPITokens returns a user's API tokens (never the secrets).
func ListAPITokens(userID int64) ([]APIToken, error) {
	return listAPITokens(userID)
}

// RevokeAPIToken deletes one of userID's API tokens.
func RevokeAPIToken(userID, tokenID int64) error {
	if err := deleteAPIToken(userID, tokenID); err != nil {
		return err
	}
	log().Info("API token revoked", "user_id", userID, "token_id", tokenID)
	return nil
}

// CleanupExpiredTokens removes expired refresh and API tokens from the database.
func CleanupExpiredTokens() {
	count, err := deleteExpiredTokens()
	if err != nil {
		log().Error("failed to cleanup expired tokens", "error", err)
		return
	}
	if count > 0 {
		log().Info("cleaned up expired tokens", "count", count)
	}
}

// generateAccessToken creates a signed JWT access token.
func generateAccessToken(user *User) (string, error) {
	claims := &Claims{
		UserID:             user.UserID,
		Username:           user.Username,
		Role:               user.Role,
		MustChangePassword: user.MustChangePassword,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(AccessTokenExpiry)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(jwtSecret)
}

// generateRefreshToken creates a cryptographically random 64-byte hex token.
func generateRefreshToken() string {
	b := make([]byte, 64)
	if _, err := rand.Read(b); err != nil {
		// This should never happen; if it does, panic is appropriate
		panic(fmt.Sprintf("crypto/rand failed: %v", err))
	}
	return hex.EncodeToString(b)
}

// hashToken returns the SHA-256 hex digest of a token string.
func hashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}
