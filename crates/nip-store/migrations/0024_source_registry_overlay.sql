-- DuckDB rejects updates to a parent row once phase-5 child tables reference it.
-- Keep mutable registry values separately so source metadata/lifecycle remain editable.
CREATE TABLE IF NOT EXISTS nip_source_registry_overlay (
    source_id VARCHAR PRIMARY KEY,
    display_name VARCHAR,
    locator VARCHAR,
    rights_statement VARCHAR,
    topics_json VARCHAR,
    state VARCHAR,
    poll_interval_minutes INTEGER,
    per_scan_limit INTEGER,
    notes VARCHAR,
    updated_at TIMESTAMP
);
