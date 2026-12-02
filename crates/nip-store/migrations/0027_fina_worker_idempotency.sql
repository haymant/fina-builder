-- 0027: idempotency ledger for canonical worker definition mutations.
-- Additive only: existing workers, jobs, legacy records, and user data are untouched.
CREATE TABLE IF NOT EXISTS fina_worker_mutations (
    idempotency_key VARCHAR PRIMARY KEY,
    worker_id VARCHAR NOT NULL REFERENCES fina_workers(worker_id),
    request_hash VARCHAR NOT NULL,
    resulting_revision_hash VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fina_worker_mutations_worker_created
    ON fina_worker_mutations(worker_id, created_at);
