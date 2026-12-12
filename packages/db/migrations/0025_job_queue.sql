-- Event-driven background job queue (ADR 0006).
-- Jobs are claimed atomically by worker instances via SELECT ... FOR UPDATE SKIP LOCKED.
-- hv_app can enqueue and inspect jobs of its own tenant; hv_auth (the worker)
-- processes jobs across organizations; hv_dump reads everything for backups.

CREATE TABLE job_queue (
  id           bigserial PRIMARY KEY,
  tenant_id    uuid REFERENCES organization (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (length(kind) BETWEEN 1 AND 80),
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  dedup_key    text CHECK (dedup_key IS NULL OR length(dedup_key) BETWEEN 1 AND 200),
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  run_at       timestamptz NOT NULL DEFAULT now(),
  locked_at    timestamptz,
  locked_by    text,
  completed_at timestamptz,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX job_queue_pending_idx ON job_queue (run_at, id) WHERE status = 'pending';
CREATE INDEX job_queue_running_idx ON job_queue (locked_at) WHERE status = 'running';
CREATE INDEX job_queue_tenant_idx ON job_queue (tenant_id, created_at DESC) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX job_queue_dedup_idx
  ON job_queue (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, dedup_key)
  WHERE dedup_key IS NOT NULL AND status IN ('pending', 'running');

ALTER TABLE job_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_queue FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON job_queue TO hv_app
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());
CREATE POLICY worker_queue ON job_queue TO hv_auth
  USING (true)
  WITH CHECK (true);
CREATE POLICY backup_read ON job_queue FOR SELECT TO hv_dump
  USING (true);

GRANT SELECT, INSERT ON job_queue TO hv_app;
GRANT USAGE, SELECT ON SEQUENCE job_queue_id_seq TO hv_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON job_queue TO hv_auth;
GRANT USAGE, SELECT ON SEQUENCE job_queue_id_seq TO hv_auth;
GRANT SELECT ON job_queue TO hv_dump;
GRANT SELECT ON SEQUENCE job_queue_id_seq TO hv_dump;
