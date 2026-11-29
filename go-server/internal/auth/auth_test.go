package auth

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"photo-loka/internal/config"
	"photo-loka/internal/database"
)

// setup opens a fresh migrated DB and initialises the package secret.
func setup(t *testing.T) {
	t.Helper()
	if err := database.Open(filepath.Join(t.TempDir(), "test.sqlite")); err != nil {
		t.Fatalf("opening db: %v", err)
	}
	t.Cleanup(func() { database.Close() })
	config.Startup = &config.StartupConfig{JWTSecret: "test-secret"}
	Init()
}

func mkUser(t *testing.T, name, role string, mustChange bool) int64 {
	t.Helper()
	id, err := CreateUser(name, "password1", role, "", mustChange)
	if err != nil {
		t.Fatalf("CreateUser(%s): %v", name, err)
	}
	return id
}

func wantAppErr(t *testing.T, err error, want *AppError) {
	t.Helper()
	if err != want {
		t.Fatalf("got error %v, want %v", err, want.Code)
	}
}

func TestCreateUserValidation(t *testing.T) {
	setup(t)
	cases := []struct {
		name, user, pass, role, email string
		want                          *AppError
	}{
		{"short username", "ab", "password1", "user", "", ErrInvalidUsername},
		{"bad chars", "a b c", "password1", "user", "", ErrInvalidUsername},
		{"short password", "alice", "short", "user", "", ErrInvalidPassword},
		{"bad role", "alice", "password1", "root", "", ErrInvalidRole},
		{"bad email", "alice", "password1", "user", "not-an-email", ErrInvalidEmail},
		{"display-name email", "alice", "password1", "user", "Al <a@b.com>", ErrInvalidEmail},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := CreateUser(tc.user, tc.pass, tc.role, tc.email, false)
			wantAppErr(t, err, tc.want)
		})
	}

	if _, err := CreateUser("alice", "password1", "user", " a@b.com ", false); err != nil {
		t.Fatalf("valid user rejected: %v", err)
	}
	_, err := CreateUser("alice", "password1", "user", "", false)
	wantAppErr(t, err, ErrUsernameExists)
}

func TestLoginRefreshKeepsSession(t *testing.T) {
	setup(t)
	mkUser(t, "alice", "user", false)

	pair, err := Login("alice", "password1", "UA-1")
	if err != nil {
		t.Fatal(err)
	}
	s1, _ := ListSessions(pair.User.UserID, pair.RefreshToken)
	if len(s1) != 1 || !s1[0].Current || s1[0].UserAgent != "UA-1" {
		t.Fatalf("unexpected sessions after login: %+v", s1)
	}

	pair2, err := RefreshAccessToken(pair.RefreshToken)
	if err != nil {
		t.Fatal(err)
	}
	s2, _ := ListSessions(pair.User.UserID, pair2.RefreshToken)
	if len(s2) != 1 || s2[0].SessionID != s1[0].SessionID || !s2[0].Current {
		t.Fatalf("refresh should keep the same session row: before %+v after %+v", s1, s2)
	}

	// The old refresh token is single-use.
	_, err = RefreshAccessToken(pair.RefreshToken)
	wantAppErr(t, err, ErrInvalidToken)
}

func TestLockoutStillWorks(t *testing.T) {
	setup(t)
	mkUser(t, "alice", "user", false)
	for i := 1; i < MaxFailedAttempts; i++ {
		_, err := Login("alice", "wrong", "")
		wantAppErr(t, err, ErrInvalidCredentials)
	}
	_, err := Login("alice", "wrong", "")
	wantAppErr(t, err, ErrAccountLocked)
	_, err = Login("alice", "password1", "")
	wantAppErr(t, err, ErrAccountAlreadyLocked)
}

func TestDisableEndsEverything(t *testing.T) {
	setup(t)
	admin := mkUser(t, "root1", "admin", false)
	uid := mkUser(t, "alice", "user", false)

	pair, _ := Login("alice", "password1", "")
	apiTok, err := CreateAPIToken(uid, "script", 30)
	if err != nil {
		t.Fatal(err)
	}

	wantAppErr(t, SetUserDisabled(admin, admin, true), ErrSelfAction)
	if err := SetUserDisabled(admin, uid, true); err != nil {
		t.Fatal(err)
	}

	_, err = RefreshAccessToken(pair.RefreshToken)
	wantAppErr(t, err, ErrInvalidToken) // session row deleted
	_, err = Login("alice", "password1", "")
	wantAppErr(t, err, ErrAccountDisabled)
	if toks, _ := ListAPITokens(uid); len(toks) != 0 {
		t.Fatalf("API tokens should be deleted on disable, got %d", len(toks))
	}
	// A wrong password must not reveal the account is disabled.
	_, err = Login("alice", "nope", "")
	wantAppErr(t, err, ErrInvalidCredentials)

	if err := SetUserDisabled(admin, uid, false); err != nil {
		t.Fatal(err)
	}
	if _, err := Login("alice", "password1", ""); err != nil {
		t.Fatalf("login after enable: %v", err)
	}
	if rec, _ := getAPIToken(hashToken(apiTok)); rec != nil {
		t.Fatal("API token should not come back on enable")
	}
}

func TestResetPassword(t *testing.T) {
	setup(t)
	admin := mkUser(t, "root1", "admin", false)
	uid := mkUser(t, "alice", "user", false)
	pair, _ := Login("alice", "password1", "")

	wantAppErr(t, ResetPassword(admin, admin, "newpassword"), ErrSelfAction)
	wantAppErr(t, ResetPassword(admin, uid, "short"), ErrInvalidPassword)
	if err := ResetPassword(admin, uid, "tempPass123"); err != nil {
		t.Fatal(err)
	}

	_, err := RefreshAccessToken(pair.RefreshToken)
	wantAppErr(t, err, ErrInvalidToken)
	pair2, err := Login("alice", "tempPass123", "")
	if err != nil {
		t.Fatal(err)
	}
	if !pair2.User.MustChangePassword {
		t.Fatal("reset must set must_change_password")
	}
}

func TestResetPasswordByUsername(t *testing.T) {
	setup(t)
	uid := mkUser(t, "alice", "admin", false)
	for i := 0; i < MaxFailedAttempts; i++ {
		Login("alice", "wrong", "")
	}
	pair, _ := Login("alice", "password1", "")
	if pair != nil {
		t.Fatal("account should be locked")
	}

	wantAppErr(t, ResetPasswordByUsername("nobody", "newpassword"), ErrUserNotFound)
	if err := ResetPasswordByUsername("alice", "recovered1"); err != nil {
		t.Fatal(err)
	}
	pair, err := Login("alice", "recovered1", "")
	if err != nil {
		t.Fatalf("login after CLI reset (also clears the lock): %v", err)
	}
	if !pair.User.MustChangePassword || pair.User.UserID != uid {
		t.Fatalf("expected must-change flag on user %d, got %+v", uid, pair.User)
	}
}

func TestChangePassword(t *testing.T) {
	setup(t)
	uid := mkUser(t, "alice", "user", true)
	old, _ := Login("alice", "password1", "UA-old")
	other, _ := Login("alice", "password1", "UA-other")

	_, err := ChangePassword(uid, "wrong", "newpassword", "")
	wantAppErr(t, err, ErrWrongPassword)
	_, err = ChangePassword(uid, "password1", "short", "")
	wantAppErr(t, err, ErrInvalidPassword)
	_, err = ChangePassword(uid, "password1", "password1", "")
	wantAppErr(t, err, ErrSamePassword)

	pair, err := ChangePassword(uid, "password1", "newpassword", "UA-new")
	if err != nil {
		t.Fatal(err)
	}
	if pair.User.MustChangePassword {
		t.Fatal("flag should be cleared")
	}
	for _, rt := range []string{old.RefreshToken, other.RefreshToken} {
		_, err := RefreshAccessToken(rt)
		wantAppErr(t, err, ErrInvalidToken)
	}
	sessions, _ := ListSessions(uid, pair.RefreshToken)
	if len(sessions) != 1 || !sessions[0].Current || sessions[0].UserAgent != "UA-new" {
		t.Fatalf("want only the new session, got %+v", sessions)
	}
	if _, err := Login("alice", "newpassword", ""); err != nil {
		t.Fatalf("login with new password: %v", err)
	}
}

func TestChangePasswordWrongGuessesLock(t *testing.T) {
	setup(t)
	uid := mkUser(t, "alice", "user", false)
	for i := 1; i < MaxFailedAttempts; i++ {
		_, err := ChangePassword(uid, "wrong", "newpassword", "")
		wantAppErr(t, err, ErrWrongPassword)
	}
	_, err := ChangePassword(uid, "wrong", "newpassword", "")
	wantAppErr(t, err, ErrAccountLocked)
}

func TestUpdateUser(t *testing.T) {
	setup(t)
	admin := mkUser(t, "root1", "admin", false)
	uid := mkUser(t, "alice", "user", false)
	mkUser(t, "bob", "user", false)

	role, name, email := "admin", "alice2", "a@b.com"
	if err := UpdateUser(admin, uid, UserPatch{Role: &role, Username: &name, Email: &email}); err != nil {
		t.Fatal(err)
	}
	u, _ := GetUser(uid)
	if u.Role != "admin" || u.Username != "alice2" || u.Email == nil || *u.Email != "a@b.com" {
		t.Fatalf("unexpected user %+v", u)
	}

	empty := ""
	if err := UpdateUser(admin, uid, UserPatch{Email: &empty}); err != nil {
		t.Fatal(err)
	}
	if u, _ := GetUser(uid); u.Email != nil {
		t.Fatal("empty email should clear it")
	}

	demote := "user"
	wantAppErr(t, UpdateUser(admin, admin, UserPatch{Role: &demote}), ErrSelfRoleChange)
	dup := "bob"
	wantAppErr(t, UpdateUser(admin, uid, UserPatch{Username: &dup}), ErrUsernameExists)
	bad := "root"
	wantAppErr(t, UpdateUser(admin, uid, UserPatch{Role: &bad}), ErrInvalidRole)
	wantAppErr(t, UpdateUser(admin, 9999, UserPatch{Role: &demote}), ErrUserNotFound)
}

func TestAPITokens(t *testing.T) {
	setup(t)
	uid := mkUser(t, "alice", "user", false)
	other := mkUser(t, "bob", "user", false)

	_, err := CreateAPIToken(uid, "  ", 30)
	wantAppErr(t, err, ErrInvalidTokenName)
	_, err = CreateAPIToken(uid, "x", 0)
	wantAppErr(t, err, ErrInvalidExpiry)

	tok, err := CreateAPIToken(uid, "script", 30)
	if err != nil {
		t.Fatal(err)
	}
	toks, _ := ListAPITokens(uid)
	if len(toks) != 1 || toks[0].Name != "script" {
		t.Fatalf("unexpected tokens %+v", toks)
	}

	// Another user cannot revoke it.
	wantAppErr(t, RevokeAPIToken(other, toks[0].TokenID), ErrTokenNotFound)
	if err := RevokeAPIToken(uid, toks[0].TokenID); err != nil {
		t.Fatal(err)
	}
	if rec, _ := getAPIToken(hashToken(tok)); rec != nil {
		t.Fatal("revoked token still valid")
	}
}

// --- middleware (against the real DB) ---

func serve(t *testing.T, authHeader, path string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(AuthMiddleware())
	ok := func(c *gin.Context) {
		_, name, role := GetUserFromContext(c)
		c.String(http.StatusOK, name+":"+role)
	}
	r.GET("/api/data", ok)
	r.GET("/api/me", ok)
	r.POST("/api/me/password", ok)

	method := http.MethodGet
	if path == "/api/me/password" {
		method = http.MethodPost
	}
	req := httptest.NewRequest(method, path, nil)
	if authHeader != "" {
		req.Header.Set("Authorization", authHeader)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func TestMiddlewareUsesCurrentUserState(t *testing.T) {
	setup(t)
	admin := mkUser(t, "root1", "admin", false)
	uid := mkUser(t, "alice", "user", false)
	pair, _ := Login("alice", "password1", "")
	bearer := "Bearer " + pair.AccessToken

	if w := serve(t, "", "/api/data"); w.Code != 401 {
		t.Fatalf("no credentials: got %d", w.Code)
	}
	if w := serve(t, bearer, "/api/data"); w.Code != 200 || w.Body.String() != "alice:user" {
		t.Fatalf("got %d %q", w.Code, w.Body.String())
	}

	// A role change shows up immediately, not when the JWT expires.
	role := "admin"
	if err := UpdateUser(admin, uid, UserPatch{Role: &role}); err != nil {
		t.Fatal(err)
	}
	if w := serve(t, bearer, "/api/data"); w.Body.String() != "alice:admin" {
		t.Fatalf("role not refreshed: %q", w.Body.String())
	}

	// A disabled user's still-valid access token stops working.
	if err := SetUserDisabled(admin, uid, true); err != nil {
		t.Fatal(err)
	}
	w := serve(t, bearer, "/api/data")
	if w.Code != 403 || !contains(w.Body.String(), "ACCOUNT_DISABLED") {
		t.Fatalf("disabled user: got %d %s", w.Code, w.Body.String())
	}
}

func TestMiddlewareMustChangePassword(t *testing.T) {
	setup(t)
	mkUser(t, "alice", "user", true)
	pair, _ := Login("alice", "password1", "")
	bearer := "Bearer " + pair.AccessToken

	w := serve(t, bearer, "/api/data")
	if w.Code != 403 || !contains(w.Body.String(), "PASSWORD_CHANGE_REQUIRED") {
		t.Fatalf("got %d %s", w.Code, w.Body.String())
	}
	for _, p := range []string{"/api/me", "/api/me/password"} {
		if w := serve(t, bearer, p); w.Code != 200 {
			t.Fatalf("%s should be allowed, got %d", p, w.Code)
		}
	}
}

func TestMiddlewareAPIToken(t *testing.T) {
	setup(t)
	uid := mkUser(t, "alice", "user", false)
	tok, _ := CreateAPIToken(uid, "script", 30)

	if w := serve(t, "Bearer "+tok, "/api/data"); w.Code != 200 || w.Body.String() != "alice:user" {
		t.Fatalf("api token: got %d %q", w.Code, w.Body.String())
	}
	toks, _ := ListAPITokens(uid)
	if toks[0].LastUsedAt == nil {
		t.Fatal("last_used_at not recorded")
	}
	if w := serve(t, "Bearer "+APITokenPrefix+"deadbeef", "/api/data"); w.Code != 401 {
		t.Fatalf("unknown api token: got %d", w.Code)
	}
	if err := RevokeAPIToken(uid, toks[0].TokenID); err != nil {
		t.Fatal(err)
	}
	if w := serve(t, "Bearer "+tok, "/api/data"); w.Code != 401 {
		t.Fatalf("revoked api token: got %d", w.Code)
	}
}

func contains(s, sub string) bool { return strings.Contains(s, sub) }
