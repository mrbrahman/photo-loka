-- Frame pairing: frames authenticate with a token instead of their IP address.
--
-- frame_ip_addr is dropped (SQLite cannot DROP a UNIQUE column, so the table is
-- rebuilt). Existing frames keep their configuration and frame_id but have no
-- token, so they show as "not paired" until the physical frame requests pairing
-- and an admin attaches the request to the row.
--
-- token_hash: SHA-256 (hex) of the frame's token (sent as an HttpOnly cookie).
--             NULL = not paired. UNIQUE so a hash maps to one frame. One token
--             per frame row; re-pairing replaces it.
-- paired_at:  when the current token was issued.
CREATE TABLE frames_new (
  frame_id INTEGER PRIMARY KEY AUTOINCREMENT,
  frame_name TEXT NOT NULL,
  collection_id INTEGER,
  search_str TEXT NOT NULL,
  display_order TEXT,
  daily_pause_range TEXT,
  reset_schedule TEXT,
  token_hash TEXT UNIQUE,
  paired_at TEXT
);

INSERT INTO frames_new (
  frame_id, frame_name, collection_id, search_str,
  display_order, daily_pause_range, reset_schedule
)
SELECT
  frame_id, frame_name, collection_id, search_str,
  display_order, daily_pause_range, reset_schedule
FROM frames;

DROP TABLE frames;
ALTER TABLE frames_new RENAME TO frames;
