CREATE TABLE IF NOT EXISTS submission_rate_limits (
  ip_hash TEXT NOT NULL,
  limit_day TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  PRIMARY KEY (ip_hash, limit_day)
);

CREATE INDEX IF NOT EXISTS idx_submission_rate_limits_day
  ON submission_rate_limits(limit_day);
