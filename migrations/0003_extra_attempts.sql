-- Adds student extra-attempts allowance and teacher approval requests workflow.

CREATE TABLE IF NOT EXISTS student_extra_attempts (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  extra_attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (exam_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_student_extra_attempts_lookup
  ON student_extra_attempts(exam_id, student_id);

CREATE TABLE IF NOT EXISTS extra_attempt_requests (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  granted_count INTEGER NOT NULL DEFAULT 0,
  requested_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_extra_attempt_requests_status
  ON extra_attempt_requests(status, requested_at DESC);
