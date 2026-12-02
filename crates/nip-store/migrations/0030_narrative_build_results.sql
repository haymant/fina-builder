-- Additive persisted results for versioned event-linked narrative family builds.
-- Existing NIP events and histories are read-only inputs; this migration imports nothing.
CREATE TABLE IF NOT EXISTS fina_narrative_build_results (
    build_id VARCHAR NOT NULL,
    family VARCHAR NOT NULL CHECK (family IN ('entities','sentiment','radar','timeline','graph','claims','hypotheses','engineered_features')),
    event_id VARCHAR NOT NULL REFERENCES nip_events(event_id),
    state VARCHAR NOT NULL CHECK (state IN ('succeeded','failed')),
    result_json VARCHAR NOT NULL,
    provenance_json VARCHAR NOT NULL,
    input_hash VARCHAR NOT NULL,
    algorithm_version VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (build_id, family, event_id)
);
CREATE INDEX IF NOT EXISTS idx_fina_narrative_build_created
    ON fina_narrative_build_results(created_at, build_id);
