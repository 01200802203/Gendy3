-- Incremental migration: support both exams and homework assignments
ALTER TABLE exams ADD COLUMN exam_kind TEXT NOT NULL DEFAULT 'exam' CHECK (exam_kind IN ('exam', 'homework'));
