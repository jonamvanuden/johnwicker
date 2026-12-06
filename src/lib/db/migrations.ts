/**
 * Ordered, append-only schema migrations. Never edit a migration that has
 * shipped; add a new one instead.
 */
export const migrations: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "initial",
    sql: /* sql */ `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('automatic','studio')),
  language TEXT NOT NULL DEFAULT 'en',
  style_id TEXT NOT NULL,
  style_version INTEGER NOT NULL,
  voice TEXT NOT NULL,
  image_model TEXT NOT NULL,
  visual_density TEXT NOT NULL DEFAULT 'standard',
  budget_usd REAL NOT NULL,
  current_script_version INTEGER NOT NULL DEFAULT 1,
  resume_stage TEXT,
  error TEXT,
  thumbnail_asset_id TEXT,
  duration_frames INTEGER,
  estimated_cost_usd REAL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE script_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  text TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, version)
);

CREATE TABLE style_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  builtin INTEGER NOT NULL DEFAULT 0,
  current_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE style_profile_versions (
  id TEXT PRIMARY KEY,
  style_id TEXT NOT NULL REFERENCES style_profiles(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  definition_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (style_id, version)
);

CREATE TABLE stage_checkpoints (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  output_json TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, stage)
);

CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  segment_json TEXT NOT NULL,
  direction_json TEXT,
  locked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'planned',
  current_version INTEGER NOT NULL DEFAULT 1,
  error TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, idx)
);

CREATE TABLE scene_versions (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  segment_json TEXT NOT NULL,
  direction_json TEXT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (scene_id, version)
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT,
  logical_key TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  file_path TEXT,
  mime TEXT,
  bytes INTEGER,
  model TEXT,
  prompt TEXT,
  reference_asset_ids TEXT NOT NULL DEFAULT '[]',
  params_json TEXT NOT NULL DEFAULT '{}',
  request_hash TEXT,
  content_hash TEXT,
  cost_usd REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  license TEXT NOT NULL,
  illustrative INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX assets_project ON assets(project_id, logical_key, version);
CREATE INDEX assets_request_hash ON assets(request_hash);

CREATE TABLE audio_segments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  asset_id TEXT REFERENCES assets(id),
  duration_ms INTEGER,
  start_ms INTEGER,
  status TEXT NOT NULL,
  error TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, idx)
);

CREATE TABLE word_timestamps (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  word TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  script_word_index INTEGER,
  confidence REAL,
  PRIMARY KEY (project_id, idx)
);

CREATE TABLE timeline_manifests (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  renderer_version TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, version)
);

CREATE TABLE generation_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  claimed_by TEXT,
  lease_expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX generation_jobs_status ON generation_jobs(status, created_at);

CREATE TABLE job_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  job_table TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  worker_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE render_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  manifest_id TEXT NOT NULL REFERENCES timeline_manifests(id),
  preset TEXT NOT NULL CHECK (preset IN ('final','preview')),
  status TEXT NOT NULL,
  progress REAL NOT NULL DEFAULT 0,
  claimed_by TEXT,
  lease_expires_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  output_dir TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE usage_records (
  id TEXT PRIMARY KEY,
  -- NULL for system-level calls (e.g. cached voice previews)
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  scene_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  request_type TEXT NOT NULL,
  logical_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('reserved','succeeded','failed','unknown','released')),
  estimated_cost_usd REAL NOT NULL,
  actual_cost_usd REAL,
  cost_confirmed INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER,
  output_tokens INTEGER,
  units REAL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX usage_project ON usage_records(project_id, status);
CREATE UNIQUE INDEX usage_idempotency ON usage_records(idempotency_key);
CREATE INDEX usage_logical ON usage_records(logical_key, created_at);

CREATE TABLE provider_configurations (
  id TEXT PRIMARY KEY,
  capability TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE TABLE project_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX project_events_cursor ON project_events(project_id, id);
`,
  },
];
