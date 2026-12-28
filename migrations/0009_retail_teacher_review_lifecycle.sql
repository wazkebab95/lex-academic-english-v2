-- Add an explicit teacher-review lifecycle to Retail Case Study submissions.
-- Other assessment and writing records are not automatically placed in the review queue.
ALTER TABLE student_submissions
  ADD COLUMN review_status TEXT NOT NULL DEFAULT 'not_required'
  CHECK (review_status IN ('not_required', 'pending_review', 'revision_requested', 'reviewed'));

ALTER TABLE student_submissions
  ADD COLUMN last_reviewed_by TEXT;

ALTER TABLE student_submissions
  ADD COLUMN last_reviewed_at TEXT;

-- Only historical Retail Case Study submissions require teacher review.
UPDATE student_submissions
SET review_status='pending_review'
WHERE course_id='retail-business-english'
  AND submission_type='assessment'
  AND title='Retail case study';

CREATE INDEX IF NOT EXISTS idx_student_submissions_review_queue
  ON student_submissions(course_id, review_status, submitted_at DESC);

-- Append-only review events preserve the decision history for each submission.
-- Writes must be restricted to the authenticated teacher API.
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
