-- Migration for existing D1/SQLite databases created before Baccalaureate grades were added.
-- Rebuilds the grades table safely to allow track = 'baccalaureate' while preserving existing IDs.

PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS grades_new (
  id TEXT PRIMARY KEY,
  track TEXT NOT NULL CHECK (track IN ('general', 'azhar', 'baccalaureate')),
  stage TEXT NOT NULL CHECK (stage IN ('primary', 'preparatory', 'secondary')),
  level_order INTEGER NOT NULL,
  name_ar TEXT NOT NULL,
  stage_ar TEXT NOT NULL,
  track_ar TEXT NOT NULL,
  branch_ar TEXT
);

INSERT OR IGNORE INTO grades_new SELECT id, track, stage, level_order, name_ar, stage_ar, track_ar, branch_ar FROM grades;

DROP TABLE grades;
ALTER TABLE grades_new RENAME TO grades;

INSERT OR IGNORE INTO grades (id, track, stage, level_order, name_ar, stage_ar, track_ar, branch_ar) VALUES
  ('bac-sec-1', 'baccalaureate', 'secondary', 351, 'الصف الأول الثانوي البكالوريا', 'المرحلة الثانوية (البكالوريا)', 'البكالوريا المصرية', NULL),
  ('bac-sec-2', 'baccalaureate', 'secondary', 352, 'الصف الثاني الثانوي البكالوريا', 'المرحلة الثانوية (البكالوريا)', 'البكالوريا المصرية', NULL),
  ('bac-sec-3', 'baccalaureate', 'secondary', 353, 'الصف الثالث الثانوي البكالوريا', 'المرحلة الثانوية (البكالوريا)', 'البكالوريا المصرية', NULL);

PRAGMA foreign_keys = ON;
