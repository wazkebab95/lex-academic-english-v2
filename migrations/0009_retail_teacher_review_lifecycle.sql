-- Add an explicit teacher-review lifecycle to Retail and other written submissions.
-- Existing submissions are conservatively marked pending_review; no historical work
-- is silently treated as teacher-approved.
ALTER TABLE student_submissions
  ADD COLUMN review_status TEXT NOT NULL DEFAULT 'pending_review'
  CHECK (review_status IN ('pending_review', 'revision_requested', 'reviewed'));

ALTER TABLE student_submissions
  ADD COLUMN last_reviewed_by TEXT;

ALTER TABLE student_submissions
  ADD COLUMN last_reviewed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_student_submissions_review_queue
  ON student_submissions(course_id, review_status, submitted_at DESC);

-- Append-only review events preserve the decision history for each submission.
-- Writes must be restricted to the authenticated teacher API; this migration
-- does not itself grant authorisation or expose a student-facing write route.
CREATE TABLE IF NOT EXISTS teacher_submission_reviews (
  review_id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES student_submissions(submission_id) ON DELETE CASCADE,
  reviewer_identity TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('reviewed', 'revision_requested')),
  feedback TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (decision <> 'revision_requested' OR length(trim(feedback)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_teacher_submission_reviews_submission
  ON teacher_submission_reviews(submission_id, created_at DESC);
