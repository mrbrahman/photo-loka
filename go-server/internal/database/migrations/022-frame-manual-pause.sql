-- A frame paused by an admin stays paused across a server restart.
--
-- manual_pause: NULL = not paused by an admin.
--   'manual'   = paused until an admin resumes it.
--   'schedule' = paused until the end of the frame's daily pause range.
-- (The automatic pause of the daily range itself is not stored: it follows the
-- clock.)
ALTER TABLE frames ADD COLUMN manual_pause TEXT CHECK (manual_pause IN ('manual', 'schedule'));
