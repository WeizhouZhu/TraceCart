CREATE TABLE IF NOT EXISTS collection_version (
  singleton TINYINT PRIMARY KEY, version INT NOT NULL, revision BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sample_counters (
  scenario_id VARCHAR(80) PRIMARY KEY, last_sequence BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id VARCHAR(100) PRIMARY KEY, batch_id VARCHAR(160) NOT NULL, label VARCHAR(32) NOT NULL,
  source_subtype VARCHAR(128) NOT NULL, scenario_id VARCHAR(80) NOT NULL, issued_at VARCHAR(32) NOT NULL,
  data_json LONGTEXT NOT NULL, task_version INT NOT NULL, task_sequence BIGINT NOT NULL,
  sample_id VARCHAR(100) NOT NULL UNIQUE, UNIQUE(scenario_id,task_sequence),
  is_valid TINYINT NOT NULL DEFAULT 0, validated_at VARCHAR(32), validity_reason VARCHAR(64) NOT NULL DEFAULT 'unverified',
  manual_invalidated TINYINT NOT NULL DEFAULT 0, invalidated_at VARCHAR(32), invalidation_reason TEXT,
  is_delete TINYINT NOT NULL DEFAULT 0, deleted_at VARCHAR(32), deletion_reason TEXT,
  INDEX review_order(is_delete,is_valid,issued_at,id), INDEX batch_tasks(batch_id)
);
CREATE TABLE IF NOT EXISTS tickets (
  id VARCHAR(100) PRIMARY KEY, task_id VARCHAR(100) NOT NULL, token_digest VARCHAR(128) NOT NULL UNIQUE,
  expires_at VARCHAR(32) NOT NULL, used_at VARCHAR(32), session_id VARCHAR(100),
  FOREIGN KEY(task_id) REFERENCES tasks(id)
);
CREATE TABLE IF NOT EXISTS sessions (
  id VARCHAR(100) PRIMARY KEY, task_id VARCHAR(100) NOT NULL, started_at VARCHAR(32) NOT NULL,
  data_json LONGTEXT NOT NULL, sample_id VARCHAR(100) NOT NULL UNIQUE, data_version INT NOT NULL,
  collection_revision BIGINT NOT NULL, is_valid TINYINT NOT NULL DEFAULT 0, validated_at VARCHAR(32),
  is_delete TINYINT NOT NULL DEFAULT 0, validity_reason VARCHAR(64) NOT NULL DEFAULT 'unverified',
  completed TINYINT NOT NULL DEFAULT 0, request_count INT NOT NULL DEFAULT 0, event_count INT NOT NULL DEFAULT 0,
  snapshot_count INT NOT NULL DEFAULT 0, batch_count INT NOT NULL DEFAULT 0, page_count INT NOT NULL DEFAULT 0,
  change_seq BIGINT NOT NULL DEFAULT 0, UNIQUE(task_id,id),
  INDEX summary_filter(is_delete,completed,is_valid,started_at), FOREIGN KEY(task_id) REFERENCES tasks(id)
);
CREATE TABLE IF NOT EXISTS pages (
  page_view_id VARCHAR(100) PRIMARY KEY, session_id VARCHAR(100) NOT NULL, document_id VARCHAR(100) NOT NULL,
  route TEXT NOT NULL, previous_page_view_id VARCHAR(100), page_sequence BIGINT, document_request_id VARCHAR(100),
  request_count INT NOT NULL DEFAULT 0, event_count INT NOT NULL DEFAULT 0,
  UNIQUE(session_id,document_id,page_view_id), FOREIGN KEY(session_id) REFERENCES sessions(id),
  CHECK (length(trim(page_view_id))>0 AND length(trim(document_id))>0)
);
CREATE TABLE IF NOT EXISTS page_data_blocks (
  block_id BIGINT PRIMARY KEY AUTO_INCREMENT, session_id VARCHAR(100) NOT NULL,
  document_id VARCHAR(100) NOT NULL, page_view_id VARCHAR(100) NOT NULL,
  kind VARCHAR(40) NOT NULL, occurred_at VARCHAR(32) NOT NULL, record_count INT NOT NULL,
  payload LONGBLOB NOT NULL, checksum CHAR(64) NOT NULL, INDEX by_session(session_id,kind,block_id),
  FOREIGN KEY(session_id, document_id,page_view_id) REFERENCES pages(session_id,document_id,page_view_id)
);
CREATE TABLE IF NOT EXISTS detail_ids (
  id VARCHAR(100) PRIMARY KEY, session_id VARCHAR(100) NOT NULL, kind VARCHAR(40) NOT NULL,
  FOREIGN KEY(session_id) REFERENCES sessions(id)
);
CREATE TABLE IF NOT EXISTS records (
  id VARCHAR(100) PRIMARY KEY, task_id VARCHAR(100) NOT NULL, session_id VARCHAR(100) NOT NULL,
  kind VARCHAR(64) NOT NULL, occurred_at VARCHAR(32) NOT NULL, data_json LONGTEXT NOT NULL,
  INDEX records_by_task(task_id,session_id,kind,occurred_at), FOREIGN KEY(task_id,session_id) REFERENCES sessions(task_id,id)
);
CREATE TABLE IF NOT EXISTS verdicts (
  task_id VARCHAR(100) PRIMARY KEY, status VARCHAR(48) NOT NULL, verified_at VARCHAR(32) NOT NULL,
  data_json LONGTEXT NOT NULL, FOREIGN KEY(task_id) REFERENCES tasks(id)
);
CREATE TABLE IF NOT EXISTS business_state (
  kind VARCHAR(32) NOT NULL, id VARCHAR(100) NOT NULL, session_id VARCHAR(100) NOT NULL,
  data_json LONGTEXT NOT NULL, PRIMARY KEY(kind,id), FOREIGN KEY(session_id) REFERENCES sessions(id)
);
