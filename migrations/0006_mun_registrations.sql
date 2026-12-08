CREATE TABLE IF NOT EXISTS mun_registrations (
  registration_id TEXT PRIMARY KEY,
  student_name TEXT NOT NULL,
  student_email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  school_name TEXT NOT NULL DEFAULT '',
  year_group TEXT NOT NULL DEFAULT '',
  experience_level TEXT NOT NULL DEFAULT '',
  registered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  notification_status TEXT NOT NULL DEFAULT 'pending' CHECK (notification_status IN ('pending','sent','failed')),
  notification_claimed_at TEXT,
  notification_sent_at TEXT,
  consent_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_mun_registrations_registered
  ON mun_registrations(registered_at DESC);
CREATE TABLE IF NOT EXISTS mun_registration_rate_limits (
  ip_hash TEXT NOT NULL,
  limit_day TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, limit_day)
);
