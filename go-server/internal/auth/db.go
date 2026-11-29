package auth

import (
	"database/sql"
	"errors"
	"fmt"

	"github.com/mattn/go-sqlite3"

	"photo-loka/internal/database"
)

// User represents a user record from the database.
type User struct {
	UserID              int64   `json:"user_id"`
	Username            string  `json:"username"`
	PasswordHash        string  `json:"-"`
	Role                string  `json:"role"`
	Email               *string `json:"email"`
	FailedLoginAttempts int     `json:"failed_login_attempts"`
	LockedAt            *string `json:"locked_at"`
	DisabledAt          *string `json:"disabled_at"`
	MustChangePassword  bool    `json:"must_change_password"`
	CreatedAt           *string `json:"created_at"`
	// LastActiveAt is the most recent session activity. Only filled by
	// getAllUsers.
	LastActiveAt *string `json:"last_active_at,omitempty"`
}

// RefreshTokenRecord identifies a valid refresh token (a session).
type RefreshTokenRecord struct {
	TokenID int64
	UserID  int64
}

// Session is one logged-in device, as shown to the user.
type Session struct {
	SessionID  int64  `json:"session_id"`
	UserAgent  string `json:"user_agent"`
	CreatedAt  string `json:"created_at"`
	LastUsedAt string `json:"last_used_at"`
	Current    bool   `json:"current"`
}

// APIToken is the stored (non-secret) part of an API token.
type APIToken struct {
	TokenID    int64   `json:"token_id"`
	Name       string  `json:"name"`
	CreatedAt  string  `json:"created_at"`
	ExpiresAt  string  `json:"expires_at"`
	LastUsedAt *string `json:"last_used_at"`
}

// maxUserAgentLen caps the stored user agent so a client cannot bloat the table.
const maxUserAgentLen = 255

const userCols = `user_id, username, password_hash, role, email, failed_login_attempts,
	locked_at, disabled_at, must_change_password, created_at`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanUser(r rowScanner) (*User, error) {
	var u User
	var mustChange int
	if err := r.Scan(&u.UserID, &u.Username, &u.PasswordHash, &u.Role, &u.Email,
		&u.FailedLoginAttempts, &u.LockedAt, &u.DisabledAt, &mustChange, &u.CreatedAt); err != nil {
		return nil, err
	}
	u.MustChangePassword = mustChange != 0
	return &u, nil
}

// isUniqueViolation reports whether err is a SQLite UNIQUE constraint failure.
func isUniqueViolation(err error) bool {
	var se sqlite3.Error
	return errors.As(err, &se) && se.ExtendedCode == sqlite3.ErrConstraintUnique
}

// insertUser inserts a new user and returns the new user ID.
func insertUser(username, passwordHash, role string, email *string, mustChange bool) (int64, error) {
	result, err := database.DB.Exec(
		`INSERT INTO users (username, password_hash, role, email, must_change_password) VALUES (?, ?, ?, ?, ?)`,
		username, passwordHash, role, email, mustChange,
	)
	if err != nil {
		if isUniqueViolation(err) {
			return 0, ErrUsernameExists
		}
		return 0, fmt.Errorf("creating user: %w", err)
	}
	return result.LastInsertId()
}

// getUserByUsername retrieves a user by username. Returns nil, nil if not found.
func getUserByUsername(username string) (*User, error) {
	u, err := scanUser(database.DB.QueryRow(
		`SELECT `+userCols+` FROM users WHERE username = ?`, username))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("querying user by username: %w", err)
	}
	return u, nil
}

// getUserByID retrieves a user by ID. Returns nil, nil if not found.
func getUserByID(userID int64) (*User, error) {
	u, err := scanUser(database.DB.QueryRow(
		`SELECT `+userCols+` FROM users WHERE user_id = ?`, userID))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("querying user by id: %w", err)
	}
	return u, nil
}

// getAllUsers returns all users (the password hash is never serialized).
func getAllUsers() ([]User, error) {
	rows, err := database.DB.Query(
		`SELECT ` + userCols + `,
		   (SELECT MAX(COALESCE(rt.last_used_at, rt.created_at)) FROM refresh_tokens rt WHERE rt.user_id = users.user_id)
		 FROM users ORDER BY created_at ASC, user_id ASC`,
	)
	if err != nil {
		return nil, fmt.Errorf("querying all users: %w", err)
	}
	defer rows.Close()

	users := []User{}
	for rows.Next() {
		var u User
		var mustChange int
		if err := rows.Scan(&u.UserID, &u.Username, &u.PasswordHash, &u.Role, &u.Email,
			&u.FailedLoginAttempts, &u.LockedAt, &u.DisabledAt, &mustChange, &u.CreatedAt,
			&u.LastActiveAt); err != nil {
			return nil, fmt.Errorf("scanning user row: %w", err)
		}
		u.MustChangePassword = mustChange != 0
		users = append(users, u)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterating user rows: %w", err)
	}
	return users, nil
}

// updateUserProfile writes username, email and role for a user.
func updateUserProfile(userID int64, username string, email *string, role string) error {
	result, err := database.DB.Exec(
		`UPDATE users SET username = ?, email = ?, role = ? WHERE user_id = ?`,
		username, email, role, userID,
	)
	if err != nil {
		if isUniqueViolation(err) {
			return ErrUsernameExists
		}
		return fmt.Errorf("updating user: %w", err)
	}
	return requireRow(result)
}

// updateEmail sets (or clears, when nil) a user's email.
func updateEmail(userID int64, email *string) error {
	result, err := database.DB.Exec(`UPDATE users SET email = ? WHERE user_id = ?`, email, userID)
	if err != nil {
		return fmt.Errorf("updating email: %w", err)
	}
	return requireRow(result)
}

// setPassword stores a new password hash and sets the must-change flag. It also
// clears any lock and the failed-attempt counter: whoever sets a new password
// has proven they may.
func setPassword(userID int64, hash string, mustChange bool) error {
	result, err := database.DB.Exec(
		`UPDATE users SET password_hash = ?, must_change_password = ?,
		   failed_login_attempts = 0, locked_at = NULL WHERE user_id = ?`,
		hash, mustChange, userID,
	)
	if err != nil {
		return fmt.Errorf("setting password: %w", err)
	}
	return requireRow(result)
}

// setDisabled disables or re-enables a user.
func setDisabled(userID int64, disabled bool) error {
	q := `UPDATE users SET disabled_at = NULL WHERE user_id = ?`
	if disabled {
		q = `UPDATE users SET disabled_at = datetime('now', 'localtime') WHERE user_id = ?`
	}
	result, err := database.DB.Exec(q, userID)
	if err != nil {
		return fmt.Errorf("setting disabled state: %w", err)
	}
	return requireRow(result)
}

func requireRow(result sql.Result) error {
	n, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("checking rows affected: %w", err)
	}
	if n == 0 {
		return ErrUserNotFound
	}
	return nil
}

// incrementFailedAttempts increments the failed_login_attempts counter for a user.
func incrementFailedAttempts(userID int64) error {
	_, err := database.DB.Exec(
		`UPDATE users SET failed_login_attempts = failed_login_attempts + 1 WHERE user_id = ?`,
		userID,
	)
	if err != nil {
		return fmt.Errorf("incrementing failed attempts: %w", err)
	}
	return nil
}

// lockUser sets the locked_at timestamp for a user.
func lockUser(userID int64) error {
	_, err := database.DB.Exec(
		`UPDATE users SET locked_at = datetime('now', 'localtime') WHERE user_id = ?`,
		userID,
	)
	if err != nil {
		return fmt.Errorf("locking user: %w", err)
	}
	return nil
}

// clearUserLock clears the lock and resets failed attempts for a user by username.
func clearUserLock(username string) error {
	result, err := database.DB.Exec(
		`UPDATE users SET locked_at = NULL, failed_login_attempts = 0 WHERE username = ?`,
		username,
	)
	if err != nil {
		return fmt.Errorf("unlocking user: %w", err)
	}
	return requireRow(result)
}

// clearUserLockByID clears the lock and resets failed attempts for a user by ID.
func clearUserLockByID(userID int64) error {
	result, err := database.DB.Exec(
		`UPDATE users SET locked_at = NULL, failed_login_attempts = 0 WHERE user_id = ?`,
		userID,
	)
	if err != nil {
		return fmt.Errorf("unlocking user: %w", err)
	}
	return requireRow(result)
}

// resetFailedAttempts resets the failed_login_attempts counter to 0.
func resetFailedAttempts(userID int64) error {
	_, err := database.DB.Exec(
		`UPDATE users SET failed_login_attempts = 0 WHERE user_id = ?`,
		userID,
	)
	if err != nil {
		return fmt.Errorf("resetting failed attempts: %w", err)
	}
	return nil
}

// --- Refresh tokens (sessions) ---

// saveRefreshToken stores a hashed refresh token (a new session).
func saveRefreshToken(userID int64, tokenHash, expiresAt, userAgent string) error {
	if len(userAgent) > maxUserAgentLen {
		userAgent = userAgent[:maxUserAgentLen]
	}
	_, err := database.DB.Exec(
		`INSERT INTO refresh_tokens (user_id, token_hash, expires_at, user_agent, last_used_at)
		 VALUES (?, ?, ?, ?, datetime('now', 'localtime'))`,
		userID, tokenHash, expiresAt, userAgent,
	)
	if err != nil {
		return fmt.Errorf("saving refresh token: %w", err)
	}
	return nil
}

// getRefreshToken looks up an unexpired refresh token by hash.
// Returns nil, nil if not found or expired.
func getRefreshToken(tokenHash string) (*RefreshTokenRecord, error) {
	var rec RefreshTokenRecord
	err := database.DB.QueryRow(
		`SELECT token_id, user_id FROM refresh_tokens
		 WHERE token_hash = ? AND expires_at > datetime('now', 'localtime')`,
		tokenHash,
	).Scan(&rec.TokenID, &rec.UserID)

	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("querying refresh token: %w", err)
	}
	return &rec, nil
}

// rotateRefreshToken swaps a session's token hash and expiry in place, keeping
// the row (and so created_at) so the session keeps its identity. It matches on
// the old hash, so two concurrent refreshes with the same token cannot both
// succeed. Returns false when the old hash no longer matches.
func rotateRefreshToken(tokenID int64, oldHash, newHash, expiresAt string) (bool, error) {
	result, err := database.DB.Exec(
		`UPDATE refresh_tokens SET token_hash = ?, expires_at = ?, last_used_at = datetime('now', 'localtime')
		 WHERE token_id = ? AND token_hash = ?`,
		newHash, expiresAt, tokenID, oldHash,
	)
	if err != nil {
		return false, fmt.Errorf("rotating refresh token: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("checking rows affected: %w", err)
	}
	return n == 1, nil
}

// deleteRefreshToken removes a refresh token by its hash.
func deleteRefreshToken(tokenHash string) error {
	_, err := database.DB.Exec(`DELETE FROM refresh_tokens WHERE token_hash = ?`, tokenHash)
	if err != nil {
		return fmt.Errorf("deleting refresh token: %w", err)
	}
	return nil
}

// deleteUserRefreshTokens ends every session of a user.
func deleteUserRefreshTokens(userID int64) error {
	_, err := database.DB.Exec(`DELETE FROM refresh_tokens WHERE user_id = ?`, userID)
	if err != nil {
		return fmt.Errorf("deleting user refresh tokens: %w", err)
	}
	return nil
}

// listSessions returns a user's unexpired sessions, most recently used first.
// currentHash marks the session the caller is using (may be empty).
func listSessions(userID int64, currentHash string) ([]Session, error) {
	rows, err := database.DB.Query(
		`SELECT token_id, COALESCE(user_agent, ''), created_at,
		        COALESCE(last_used_at, created_at), token_hash = ?
		 FROM refresh_tokens
		 WHERE user_id = ? AND expires_at > datetime('now', 'localtime')
		 ORDER BY COALESCE(last_used_at, created_at) DESC, token_id DESC`,
		currentHash, userID,
	)
	if err != nil {
		return nil, fmt.Errorf("listing sessions: %w", err)
	}
	defer rows.Close()

	sessions := []Session{}
	for rows.Next() {
		var s Session
		if err := rows.Scan(&s.SessionID, &s.UserAgent, &s.CreatedAt, &s.LastUsedAt, &s.Current); err != nil {
			return nil, fmt.Errorf("scanning session row: %w", err)
		}
		sessions = append(sessions, s)
	}
	return sessions, rows.Err()
}

// deleteExpiredTokens deletes all expired refresh and API tokens and returns
// the count removed.
func deleteExpiredTokens() (int64, error) {
	var total int64
	for _, table := range []string{"refresh_tokens", "api_tokens"} {
		result, err := database.DB.Exec(
			`DELETE FROM ` + table + ` WHERE expires_at <= datetime('now', 'localtime')`,
		)
		if err != nil {
			return total, fmt.Errorf("cleaning up expired tokens in %s: %w", table, err)
		}
		n, err := result.RowsAffected()
		if err != nil {
			return total, err
		}
		total += n
	}
	return total, nil
}

// --- API tokens ---

// insertAPIToken stores a new API token (by hash) and returns its ID.
func insertAPIToken(userID int64, name, tokenHash, expiresAt string) (int64, error) {
	result, err := database.DB.Exec(
		`INSERT INTO api_tokens (user_id, name, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
		userID, name, tokenHash, expiresAt,
	)
	if err != nil {
		return 0, fmt.Errorf("saving api token: %w", err)
	}
	return result.LastInsertId()
}

// getAPIToken looks up an unexpired API token by hash.
// Returns nil, nil if not found or expired.
func getAPIToken(tokenHash string) (*RefreshTokenRecord, error) {
	var rec RefreshTokenRecord
	err := database.DB.QueryRow(
		`SELECT token_id, user_id FROM api_tokens
		 WHERE token_hash = ? AND expires_at > datetime('now', 'localtime')`,
		tokenHash,
	).Scan(&rec.TokenID, &rec.UserID)

	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("querying api token: %w", err)
	}
	return &rec, nil
}

// touchAPIToken records use of a token, at most once a minute so a busy script
// does not turn every request into a write.
func touchAPIToken(tokenID int64) {
	_, err := database.DB.Exec(
		`UPDATE api_tokens SET last_used_at = datetime('now', 'localtime')
		 WHERE token_id = ? AND (last_used_at IS NULL OR last_used_at < datetime('now', 'localtime', '-1 minute'))`,
		tokenID,
	)
	if err != nil {
		log().Warn("failed to update api token last_used_at", "token_id", tokenID, "error", err)
	}
}

// listAPITokens returns a user's tokens, newest first.
func listAPITokens(userID int64) ([]APIToken, error) {
	rows, err := database.DB.Query(
		`SELECT token_id, name, created_at, expires_at, last_used_at
		 FROM api_tokens WHERE user_id = ? ORDER BY token_id DESC`, userID,
	)
	if err != nil {
		return nil, fmt.Errorf("listing api tokens: %w", err)
	}
	defer rows.Close()

	tokens := []APIToken{}
	for rows.Next() {
		var t APIToken
		if err := rows.Scan(&t.TokenID, &t.Name, &t.CreatedAt, &t.ExpiresAt, &t.LastUsedAt); err != nil {
			return nil, fmt.Errorf("scanning api token row: %w", err)
		}
		tokens = append(tokens, t)
	}
	return tokens, rows.Err()
}

// deleteAPIToken removes one of a user's tokens. Returns ErrTokenNotFound when
// the token does not exist or belongs to someone else.
func deleteAPIToken(userID, tokenID int64) error {
	result, err := database.DB.Exec(
		`DELETE FROM api_tokens WHERE token_id = ? AND user_id = ?`, tokenID, userID)
	if err != nil {
		return fmt.Errorf("deleting api token: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("checking rows affected: %w", err)
	}
	if n == 0 {
		return ErrTokenNotFound
	}
	return nil
}

// deleteUserAPITokens removes every API token of a user.
func deleteUserAPITokens(userID int64) error {
	_, err := database.DB.Exec(`DELETE FROM api_tokens WHERE user_id = ?`, userID)
	if err != nil {
		return fmt.Errorf("deleting user api tokens: %w", err)
	}
	return nil
}
