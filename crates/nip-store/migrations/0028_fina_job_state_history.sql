-- 0028: append-only canonical job state transitions.
-- DuckDB rejects updates to a referenced parent row; retain the original fina_jobs
-- row and project its latest transition from this additive history table instead.
-- No existing jobs or per-source records are copied, rewritten, or backfilled.
CREATE TABLE IF NOT EXISTS fina_job_state_history (
    job_id VARCHAR NOT NULL REFERENCES fina_jobs(job_id),
    sequence_no INTEGER NOT NULL CHECK (sequence_no > 0),
    state VARCHAR NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
    progress_json VARCHAR NOT NULL DEFAULT '{}',
    result_json VARCHAR,
    error_code VARCHAR,
    safe_error_message VARCHAR,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (job_id, sequence_no)
);
CREATE INDEX IF NOT EXISTS idx_fina_job_state_history_latest
    ON fina_job_state_history(job_id, sequence_no);
