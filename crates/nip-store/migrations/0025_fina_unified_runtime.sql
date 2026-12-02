-- 0025: first additive foundation for the unified fina-scraper runtime.
-- NIP source identity and existing event/transcript/claim tables remain canonical
-- during this phase. This migration creates no user/profile rows and imports no
-- YAML, SQLite, or Parquet data.

-- Site-specific acquisition/extraction settings extend a canonical NIP source;
-- source identity, locator, rights and display-name remain in existing registry tables.
CREATE TABLE IF NOT EXISTS fina_site_profiles (
    source_id VARCHAR PRIMARY KEY REFERENCES nip_sources(source_id),
    site_kind VARCHAR NOT NULL CHECK (site_kind IN ('rss', 'html', 'podcast', 'api', 'bars')),
    profile_schema_version INTEGER NOT NULL CHECK (profile_schema_version > 0),
    profile_json VARCHAR NOT NULL,
    revision_hash VARCHAR NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fina_site_profiles_kind_enabled
    ON fina_site_profiles(site_kind, enabled);
CREATE TABLE IF NOT EXISTS fina_site_profile_revisions (
    source_id VARCHAR NOT NULL REFERENCES nip_sources(source_id),
    revision_hash VARCHAR NOT NULL,
    site_kind VARCHAR NOT NULL CHECK (site_kind IN ('rss', 'html', 'podcast', 'api', 'bars')),
    profile_schema_version INTEGER NOT NULL CHECK (profile_schema_version > 0),
    profile_json VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source_id, revision_hash)
);

-- A worker is a scheduled/manual acquisition definition. Source membership is
-- direct in the unified catalog; there is no secondary NIP binding workflow.
CREATE TABLE IF NOT EXISTS fina_workers (
    worker_id VARCHAR PRIMARY KEY,
    display_name VARCHAR NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    schedule_kind VARCHAR NOT NULL CHECK (schedule_kind IN ('manual', 'interval', 'cron')),
    schedule_json VARCHAR NOT NULL DEFAULT '{}',
    worker_config_json VARCHAR NOT NULL DEFAULT '{}',
    revision_hash VARCHAR NOT NULL,
    archived_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS fina_worker_revisions (
    worker_id VARCHAR NOT NULL REFERENCES fina_workers(worker_id),
    revision_hash VARCHAR NOT NULL,
    display_name VARCHAR NOT NULL,
    enabled BOOLEAN NOT NULL,
    schedule_kind VARCHAR NOT NULL CHECK (schedule_kind IN ('manual', 'interval', 'cron')),
    schedule_json VARCHAR NOT NULL,
    worker_config_json VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (worker_id, revision_hash)
);
CREATE TABLE IF NOT EXISTS fina_worker_sources (
    worker_id VARCHAR NOT NULL REFERENCES fina_workers(worker_id),
    source_id VARCHAR NOT NULL REFERENCES nip_sources(source_id),
    ordinal INTEGER NOT NULL DEFAULT 0 CHECK (ordinal >= 0),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    overrides_json VARCHAR NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (worker_id, source_id)
);
CREATE INDEX IF NOT EXISTS idx_fina_worker_sources_source
    ON fina_worker_sources(source_id, worker_id);

-- One lifecycle/progress ledger for acquisition, transcription, feature builds,
-- and research. Existing NIP tables remain intact while services are ported.
CREATE TABLE IF NOT EXISTS fina_jobs (
    job_id VARCHAR PRIMARY KEY,
    idempotency_key VARCHAR UNIQUE,
    job_kind VARCHAR NOT NULL CHECK (job_kind IN ('acquisition', 'transcription', 'narrative_build', 'research_experiment')),
    trigger_kind VARCHAR NOT NULL CHECK (trigger_kind IN ('scheduled', 'manual', 'system')),
    state VARCHAR NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
    worker_id VARCHAR REFERENCES fina_workers(worker_id),
    source_id VARCHAR REFERENCES nip_sources(source_id),
    request_json VARCHAR NOT NULL DEFAULT '{}',
    progress_json VARCHAR NOT NULL DEFAULT '{}',
    result_json VARCHAR,
    error_code VARCHAR,
    safe_error_message VARCHAR,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_fina_jobs_state_created
    ON fina_jobs(state, created_at);
CREATE INDEX IF NOT EXISTS idx_fina_jobs_worker_created
    ON fina_jobs(worker_id, created_at);
CREATE INDEX IF NOT EXISTS idx_fina_jobs_source_created
    ON fina_jobs(source_id, created_at);

CREATE TABLE IF NOT EXISTS fina_job_items (
    job_id VARCHAR NOT NULL REFERENCES fina_jobs(job_id),
    item_key VARCHAR NOT NULL,
    source_id VARCHAR REFERENCES nip_sources(source_id),
    event_id VARCHAR REFERENCES nip_events(event_id),
    state VARCHAR NOT NULL CHECK (state IN ('queued', 'running', 'succeeded', 'skipped', 'failed')),
    outcome_json VARCHAR NOT NULL DEFAULT '{}',
    error_code VARCHAR,
    safe_error_message VARCHAR,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    PRIMARY KEY (job_id, item_key)
);
CREATE INDEX IF NOT EXISTS idx_fina_job_items_event
    ON fina_job_items(event_id);

-- Versioned narrative/trading features can be joined to canonical events and
-- point-in-time filtered for experiments without exporting a second feature lake.
CREATE TABLE IF NOT EXISTS fina_feature_definitions (
    feature_key VARCHAR NOT NULL,
    definition_version INTEGER NOT NULL CHECK (definition_version > 0),
    family VARCHAR NOT NULL CHECK (family IN ('entity', 'sentiment', 'radar', 'timeline', 'graph', 'claim', 'hypothesis', 'engineered')),
    definition_json VARCHAR NOT NULL,
    algorithm_version VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (feature_key, definition_version)
);
CREATE TABLE IF NOT EXISTS fina_feature_values (
    feature_value_id VARCHAR PRIMARY KEY,
    event_id VARCHAR NOT NULL REFERENCES nip_events(event_id),
    feature_key VARCHAR NOT NULL,
    definition_version INTEGER NOT NULL,
    value_json VARCHAR NOT NULL,
    unit VARCHAR,
    availability VARCHAR NOT NULL CHECK (availability IN ('live', 'reconstructed')),
    available_at TIMESTAMPTZ NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL,
    input_hash VARCHAR NOT NULL,
    job_id VARCHAR REFERENCES fina_jobs(job_id),
    FOREIGN KEY (feature_key, definition_version)
        REFERENCES fina_feature_definitions(feature_key, definition_version),
    UNIQUE (event_id, feature_key, definition_version, input_hash)
);
CREATE INDEX IF NOT EXISTS idx_fina_feature_values_asof
    ON fina_feature_values(feature_key, definition_version, available_at, event_id);

CREATE TABLE IF NOT EXISTS fina_feature_sets (
    feature_set_id VARCHAR PRIMARY KEY,
    display_name VARCHAR NOT NULL,
    description VARCHAR,
    current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version > 0),
    revision_hash VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS fina_feature_set_revisions (
    feature_set_id VARCHAR NOT NULL REFERENCES fina_feature_sets(feature_set_id),
    version INTEGER NOT NULL CHECK (version > 0),
    revision_hash VARCHAR NOT NULL,
    definition_json VARCHAR NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (feature_set_id, version),
    UNIQUE (feature_set_id, revision_hash)
);
CREATE TABLE IF NOT EXISTS fina_feature_set_members (
    feature_set_id VARCHAR NOT NULL,
    feature_set_version INTEGER NOT NULL,
    feature_key VARCHAR NOT NULL,
    definition_version INTEGER NOT NULL,
    ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
    required BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (feature_set_id, feature_set_version, feature_key, definition_version),
    FOREIGN KEY (feature_set_id, feature_set_version)
        REFERENCES fina_feature_set_revisions(feature_set_id, version),
    FOREIGN KEY (feature_key, definition_version)
        REFERENCES fina_feature_definitions(feature_key, definition_version)
);

CREATE TABLE IF NOT EXISTS fina_research_experiments (
    experiment_id VARCHAR PRIMARY KEY,
    display_name VARCHAR NOT NULL,
    state VARCHAR NOT NULL CHECK (state IN ('draft', 'queued', 'running', 'completed', 'partial', 'failed', 'cancelled')),
    dataset_spec_json VARCHAR NOT NULL,
    evaluation_spec_json VARCHAR NOT NULL,
    reproducibility_hash VARCHAR,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS fina_research_variants (
    variant_id VARCHAR PRIMARY KEY,
    experiment_id VARCHAR NOT NULL REFERENCES fina_research_experiments(experiment_id),
    variant_key VARCHAR NOT NULL,
    variant_kind VARCHAR NOT NULL CHECK (variant_kind IN ('baseline', 'ablation', 'control', 'treatment')),
    feature_set_id VARCHAR,
    feature_set_version INTEGER,
    config_json VARCHAR NOT NULL,
    metrics_json VARCHAR,
    artifact_manifest_json VARCHAR,
    state VARCHAR NOT NULL CHECK (state IN ('draft', 'queued', 'running', 'completed', 'failed', 'skipped')),
    job_id VARCHAR REFERENCES fina_jobs(job_id),
    FOREIGN KEY (feature_set_id, feature_set_version)
        REFERENCES fina_feature_set_revisions(feature_set_id, version),
    UNIQUE (experiment_id, variant_key)
);
