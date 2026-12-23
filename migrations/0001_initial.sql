PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS grades (
  id TEXT PRIMARY KEY,
  track TEXT NOT NULL CHECK (track IN ('general', 'azhar', 'baccalaureate')),
  stage TEXT NOT NULL CHECK (stage IN ('primary', 'preparatory', 'secondary')),
  level_order INTEGER NOT NULL,
  name_ar TEXT NOT NULL,
  stage_ar TEXT NOT NULL,
  track_ar TEXT NOT NULL,
  branch_ar TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  identifier TEXT NOT NULL UNIQUE,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended')),
  password_hash TEXT NOT NULL,
  grade_id TEXT REFERENCES grades(id) ON DELETE SET NULL,
  teacher_notes TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_role_status ON users(role, status);
CREATE INDEX IF NOT EXISTS idx_users_grade ON users(grade_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent TEXT,
  ip_hint TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  logout_at TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user_created ON sessions(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_cbor TEXT NOT NULL,
  algorithm INTEGER NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports_json TEXT DEFAULT '[]',
  aaguid TEXT,
  device_id TEXT NOT NULL,
  device_label TEXT NOT NULL,
  device_user_agent TEXT,
  is_primary_bound INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_webauthn_single_primary ON webauthn_credentials(user_id) WHERE is_primary_bound = 1;

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'assert')),
  action_scope TEXT,
  target_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  expected_device_id TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS biometric_verifications (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL,
  action_scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS password_reset_requests (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  resolution_note TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_pwd_requests_status ON password_reset_requests(status);

CREATE TABLE IF NOT EXISTS exams (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  subject TEXT NOT NULL,
  exam_kind TEXT NOT NULL DEFAULT 'exam' CHECK (exam_kind IN ('exam', 'homework')),
  duration_minutes INTEGER NOT NULL DEFAULT 30,
  pass_percent REAL NOT NULL DEFAULT 50,
  max_attempts INTEGER NOT NULL DEFAULT 1,
  shuffle_questions INTEGER NOT NULL DEFAULT 0,
  shuffle_options INTEGER NOT NULL DEFAULT 0,
  show_results_mode TEXT NOT NULL DEFAULT 'immediate' CHECK (show_results_mode IN ('immediate', 'after_close', 'teacher_review')),
  allow_review INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  opens_at TEXT,
  closes_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exams_teacher_status ON exams(teacher_id, status);

CREATE TABLE IF NOT EXISTS exam_grades (
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  grade_id TEXT NOT NULL REFERENCES grades(id) ON DELETE CASCADE,
  PRIMARY KEY (exam_id, grade_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_grades_grade ON exam_grades(grade_id);

CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  order_index INTEGER NOT NULL DEFAULT 0,
  question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'true_false', 'short_answer', 'essay')),
  prompt TEXT NOT NULL,
  options_json TEXT DEFAULT '[]',
  correct_answer TEXT DEFAULT '',
  explanation TEXT DEFAULT '',
  image_key TEXT,
  points REAL NOT NULL DEFAULT 1,
  auto_grade INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_id, order_index);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'graded', 'expired')),
  question_order_json TEXT NOT NULL DEFAULT '[]',
  option_orders_json TEXT NOT NULL DEFAULT '{}',
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  submitted_at TEXT,
  graded_at TEXT,
  score_earned REAL DEFAULT 0,
  score_total REAL DEFAULT 0,
  percentage REAL DEFAULT 0,
  passed INTEGER,
  needs_manual_grading INTEGER NOT NULL DEFAULT 0,
  teacher_feedback TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_attempts_exam ON attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_attempts_student ON attempts(student_id);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_student ON attempts(exam_id, student_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_unique_num ON attempts(exam_id, student_id, attempt_number);

CREATE TABLE IF NOT EXISTS attempt_answers (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer_value TEXT DEFAULT '',
  is_correct INTEGER,
  points_awarded REAL,
  teacher_comment TEXT DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE (attempt_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_attempt_answers_attempt ON attempt_answers(attempt_id);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  grade_id TEXT REFERENCES grades(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_announcements_grade ON announcements(grade_id);

CREATE TABLE IF NOT EXISTS media_objects (
  object_key TEXT PRIMARY KEY,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT,
  event_type TEXT NOT NULL,
  summary_ar TEXT NOT NULL,
  metadata_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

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

CREATE TABLE IF NOT EXISTS media_blobs (
  object_key TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Reference Taxonomy: Egyptian General Education & Al-Azhar Grades (NO fake users or exams)
INSERT OR IGNORE INTO grades (id, track, stage, level_order, name_ar, stage_ar, track_ar, branch_ar) VALUES
  ('gen-pri-1', 'general', 'primary', 101, 'الصف الأول الابتدائي', 'المرحلة الابتدائية', 'التعليم العام', NULL),
  ('gen-pri-2', 'general', 'primary', 102, 'الصف الثاني الابتدائي', 'المرحلة الابتدائية', 'التعليم العام', NULL),
  ('gen-pri-3', 'general', 'primary', 103, 'الصف الثالث الابتدائي', 'المرحلة الابتدائية', 'التعليم العام', NULL),
  ('gen-pri-4', 'general', 'primary', 104, 'الصف الرابع الابتدائي', 'المرحلة الابتدائية', 'التعليم العام', NULL),
  ('gen-pri-5', 'general', 'primary', 105, 'الصف الخامس الابتدائي', 'المرحلة الابتدائية', 'التعليم العام', NULL),
  ('gen-pri-6', 'general', 'primary', 106, 'الصف السادس الابتدائي', 'المرحلة الابتدائية', 'التعليم العام', NULL),
  ('gen-prep-1', 'general', 'preparatory', 201, 'الصف الأول الإعدادي', 'المرحلة الإعدادية', 'التعليم العام', NULL),
  ('gen-prep-2', 'general', 'preparatory', 202, 'الصف الثاني الإعدادي', 'المرحلة الإعدادية', 'التعليم العام', NULL),
  ('gen-prep-3', 'general', 'preparatory', 203, 'الصف الثالث الإعدادي', 'المرحلة الإعدادية', 'التعليم العام', NULL),
  ('gen-sec-1', 'general', 'secondary', 301, 'الصف الأول الثانوي', 'المرحلة الثانوية', 'التعليم العام', NULL),
  ('gen-sec-2-sci', 'general', 'secondary', 302, 'الصف الثاني الثانوي (علمي)', 'المرحلة الثانوية', 'التعليم العام', 'علمي'),
  ('gen-sec-2-lit', 'general', 'secondary', 303, 'الصف الثاني الثانوي (أدبي)', 'المرحلة الثانوية', 'التعليم العام', 'أدبي'),
  ('gen-sec-3-bio', 'general', 'secondary', 304, 'الصف الثالث الثانوي (علمي علوم)', 'المرحلة الثانوية', 'التعليم العام', 'علمي علوم'),
  ('gen-sec-3-math', 'general', 'secondary', 305, 'الصف الثالث الثانوي (علمي رياضة)', 'المرحلة الثانوية', 'التعليم العام', 'علمي رياضة'),
  ('gen-sec-3-lit', 'general', 'secondary', 306, 'الصف الثالث الثانوي (أدبي)', 'المرحلة الثانوية', 'التعليم العام', 'أدبي'),
  ('azh-pri-1', 'azhar', 'primary', 401, 'الصف الأول الابتدائي الأزهري', 'المرحلة الابتدائية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-pri-2', 'azhar', 'primary', 402, 'الصف الثاني الابتدائي الأزهري', 'المرحلة الابتدائية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-pri-3', 'azhar', 'primary', 403, 'الصف الثالث الابتدائي الأزهري', 'المرحلة الابتدائية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-pri-4', 'azhar', 'primary', 404, 'الصف الرابع الابتدائي الأزهري', 'المرحلة الابتدائية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-pri-5', 'azhar', 'primary', 405, 'الصف الخامس الابتدائي الأزهري', 'المرحلة الابتدائية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-pri-6', 'azhar', 'primary', 406, 'الصف السادس الابتدائي الأزهري', 'المرحلة الابتدائية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-prep-1', 'azhar', 'preparatory', 501, 'الصف الأول الإعدادي الأزهري', 'المرحلة الإعدادية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-prep-2', 'azhar', 'preparatory', 502, 'الصف الثاني الإعدادي الأزهري', 'المرحلة الإعدادية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-prep-3', 'azhar', 'preparatory', 503, 'الصف الثالث الإعدادي الأزهري', 'المرحلة الإعدادية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-sec-1', 'azhar', 'secondary', 601, 'الصف الأول الثانوي الأزهري', 'المرحلة الثانوية الأزهرية', 'التعليم الأزهري', NULL),
  ('azh-sec-2-sci', 'azhar', 'secondary', 602, 'الصف الثاني الثانوي الأزهري (علمي)', 'المرحلة الثانوية الأزهرية', 'التعليم الأزهري', 'علمي'),
  ('azh-sec-2-lit', 'azhar', 'secondary', 603, 'الصف الثاني الثانوي الأزهري (أدبي)', 'المرحلة الثانوية الأزهرية', 'التعليم الأزهري', 'أدبي'),
  ('azh-sec-3-sci', 'azhar', 'secondary', 604, 'الصف الثالث الثانوي الأزهري (علمي)', 'المرحلة الثانوية الأزهرية', 'التعليم الأزهري', 'علمي'),
  ('azh-sec-3-lit', 'azhar', 'secondary', 605, 'الصف الثالث الثانوي الأزهري (أدبي)', 'المرحلة الثانوية الأزهرية', 'التعليم الأزهري', 'أدبي'),
  ('bac-sec-1', 'baccalaureate', 'secondary', 351, 'الصف الأول الثانوي البكالوريا', 'المرحلة الثانوية (البكالوريا)', 'البكالوريا المصرية', NULL),
  ('bac-sec-2', 'baccalaureate', 'secondary', 352, 'الصف الثاني الثانوي البكالوريا', 'المرحلة الثانوية (البكالوريا)', 'البكالوريا المصرية', NULL),
  ('bac-sec-3', 'baccalaureate', 'secondary', 353, 'الصف الثالث الثانوي البكالوريا', 'المرحلة الثانوية (البكالوريا)', 'البكالوريا المصرية', NULL);
