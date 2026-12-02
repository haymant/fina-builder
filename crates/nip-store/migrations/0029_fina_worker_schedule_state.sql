-- 0029: durable scheduler watermark for exactly-once due-slot reservation.
-- This operational cursor is intentionally empty after migration; existing
-- worker/job history is neither copied nor replayed.
CREATE TABLE IF NOT EXISTS fina_worker_schedule_state (
    worker_id VARCHAR PRIMARY KEY REFERENCES fina_workers(worker_id),
    revision_hash VARCHAR NOT NULL,
    last_scheduled_for TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
