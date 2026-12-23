-- Incremental migration: server-side student activity monitoring timestamps
-- Keeps explicit logout_at strictly separate from last_seen_at (never assumes tab close = logout)
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE sessions ADD COLUMN logout_at TEXT;

CREATE INDEX IF NOT EXISTS idx_sessions_user_created ON sessions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_student ON attempts(exam_id, student_id);
