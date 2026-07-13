-- Make message dispatch crash-recoverable and owner Stop cancellation durable.

ALTER TABLE runs ADD COLUMN cancellation_requested_at INTEGER;
ALTER TABLE runs ADD COLUMN cancellation_sent_at INTEGER;
ALTER TABLE runs ADD COLUMN cancellation_completed_at INTEGER;
ALTER TABLE runs ADD COLUMN cancellation_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN cancellation_next_attempt_at INTEGER;
ALTER TABLE runs ADD COLUMN cancellation_last_error TEXT;

CREATE INDEX runs_cancellation_due_idx
  ON runs (cancellation_next_attempt_at)
  WHERE cancellation_requested_at IS NOT NULL
    AND cancellation_completed_at IS NULL;

-- SQLite cannot alter a CHECK constraint in place. Rebuild the child table
-- while preserving every row, id, kind value, timestamp, index, and FK.
DROP INDEX turns_run_status_idx;
ALTER TABLE turns RENAME TO turns_before_dispatching;

CREATE TABLE turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL,
  baseline_session_index INTEGER,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'dispatching', 'sent', 'responded', 'failed')
  ),
  kind TEXT NOT NULL DEFAULT 'followup',
  dispatch_started_at INTEGER,
  dispatch_not_found_at INTEGER,
  sent_at INTEGER,
  response_activity_id TEXT,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (organization_id, agent_session_id)
    REFERENCES runs (organization_id, agent_session_id)
);

INSERT INTO turns (
  id,
  organization_id,
  agent_session_id,
  message_id,
  body,
  baseline_session_index,
  status,
  kind,
  sent_at,
  response_activity_id,
  completed_at,
  created_at,
  updated_at
)
SELECT
  id,
  organization_id,
  agent_session_id,
  message_id,
  body,
  baseline_session_index,
  status,
  kind,
  sent_at,
  response_activity_id,
  completed_at,
  created_at,
  updated_at
FROM turns_before_dispatching;

DROP TABLE turns_before_dispatching;

CREATE INDEX turns_run_status_idx
  ON turns (organization_id, agent_session_id, status);
