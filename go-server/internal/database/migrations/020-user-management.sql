-- User management.
--
-- users:
--   email                optional contact address (no verification, not unique:
--                        family members may share one). No sending yet.
--   disabled_at          set when an admin disables the account; the user cannot
--                        log in and all existing credentials stop working.
--   must_change_password 1 after an admin creates the account or resets the
--                        password; the user may only change their password
--                        until they do.
ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN disabled_at TEXT;
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;

-- refresh_tokens double as the "sessions" shown to the user. A refresh rotates
-- the token in place (same row), so created_at is when the session started and
-- last_used_at is when it was last refreshed. user_agent identifies the device.
ALTER TABLE refresh_tokens ADD COLUMN user_agent TEXT;
ALTER TABLE refresh_tokens ADD COLUMN last_used_at TEXT;
CREATE INDEX idx_refresh_tokens_user ON refresh_tokens(user_id);

-- api_tokens: long-lived credentials for scripts. Only the SHA-256 of the token
-- is stored; the plain token is shown once at creation.
CREATE TABLE api_tokens (
  token_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  last_used_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(user_id)
);

CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);
