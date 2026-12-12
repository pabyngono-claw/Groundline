-- Daily site reports: one per person, per project, per day. Filled by voice, by hand, or drafted by AI from the day's chat.
CREATE TABLE daily_reports (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  report_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted')),
  weather TEXT NOT NULL DEFAULT '',
  crew_count INTEGER,
  crew TEXT NOT NULL DEFAULT '',
  work_done TEXT NOT NULL DEFAULT '',
  issues TEXT NOT NULL DEFAULT '',
  safety TEXT NOT NULL DEFAULT '',
  deliveries TEXT NOT NULL DEFAULT '',
  next_steps TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  transcript TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  submitted_at TEXT,
  UNIQUE (job_id, user_id, report_date)
);
CREATE INDEX daily_reports_job ON daily_reports(job_id, report_date);
CREATE INDEX daily_reports_date ON daily_reports(report_date);
