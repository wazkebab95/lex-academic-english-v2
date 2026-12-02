CREATE TABLE IF NOT EXISTS student_access_tokens (
  token_hash TEXT PRIMARY KEY,
  learner_id TEXT NOT NULL REFERENCES learners(learner_id) ON DELETE CASCADE,
  course_id TEXT NOT NULL DEFAULT '*',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_student_access_tokens_learner
  ON student_access_tokens(learner_id, revoked_at, expires_at);
