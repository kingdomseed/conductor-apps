-- Initial schema for the self-hosted Linear Agent baseline.

CREATE TABLE installations (
  organization_id TEXT PRIMARY KEY,
  organization_name TEXT NOT NULL,
  app_user_id TEXT NOT NULL,
  app_user_name TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  token_type TEXT NOT NULL,
  scopes TEXT NOT NULL,
  expires_at INTEGER,
  installed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE runs (
  organization_id TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (
    phase IN (
      'claimed',
      'acknowledged',
      'target_bound',
      'linked',
      'ready',
      'turn_active',
      'complete',
      'failed',
      'ambiguous'
    )
  ),
  owner_linear_user_id TEXT NOT NULL,
  owner_conductor_user_id TEXT NOT NULL,
  workspace_id TEXT,
  conductor_session_id TEXT,
  conductor_deep_link TEXT,
  issue_identifier TEXT,
  prompt_context TEXT,
  create_calls INTEGER NOT NULL DEFAULT 0,
  failure_message TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, agent_session_id)
);

CREATE INDEX runs_phase_idx ON runs (phase);

CREATE TABLE turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  body TEXT NOT NULL,
  baseline_session_index INTEGER,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'sent', 'responded', 'failed')
  ),
  sent_at INTEGER,
  response_activity_id TEXT,
  completed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (organization_id, agent_session_id)
    REFERENCES runs (organization_id, agent_session_id)
);

CREATE INDEX turns_run_status_idx
  ON turns (organization_id, agent_session_id, status);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id TEXT NOT NULL,
  agent_session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('thought', 'external_link', 'response', 'error', 'rejection')
  ),
  external_id TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  dead_lettered_at INTEGER,
  reported_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX outbox_pending_idx
  ON outbox (next_attempt_at)
  WHERE reported_at IS NULL AND dead_lettered_at IS NULL;

CREATE TABLE processed_events (
  organization_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  outcome TEXT NOT NULL,
  processed_at INTEGER NOT NULL,
  PRIMARY KEY (organization_id, event_key)
);

CREATE TABLE webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id TEXT,
  agent_session_id TEXT,
  action TEXT,
  delivery_id TEXT,
  webhook_id TEXT,
  raw_sha256 TEXT NOT NULL,
  signature TEXT,
  header_timestamp TEXT,
  body_timestamp INTEGER,
  received_at INTEGER NOT NULL,
  signature_valid INTEGER NOT NULL,
  timestamp_fresh INTEGER NOT NULL,
  outcome TEXT,
  response_status INTEGER
);

CREATE INDEX webhook_deliveries_delivery_id_idx
  ON webhook_deliveries (delivery_id);

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  consumed_at INTEGER
);
