CREATE TABLE IF NOT EXISTS nip_podcast_transcription_jobs (
    job_id VARCHAR PRIMARY KEY,
    source_id VARCHAR NOT NULL,
    source_native_id VARCHAR,
    canonical_url VARCHAR,
    status VARCHAR NOT NULL,
    stage VARCHAR NOT NULL,
    chunk_index INTEGER NOT NULL DEFAULT 0,
    chunk_total INTEGER,
    progress_millis INTEGER NOT NULL DEFAULT 0,
    audio_path VARCHAR,
    audio_size_bytes BIGINT,
    audio_duration_ms BIGINT,
    transcript_preview VARCHAR,
    safe_error_code VARCHAR,
    safe_error_message VARCHAR,
    cancellation_requested BOOLEAN NOT NULL DEFAULT FALSE,
    artifact_delete_requested BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP NOT NULL,
    started_at TIMESTAMP,
    finished_at TIMESTAMP,
    updated_at TIMESTAMP NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_podcast_transcription_jobs_source_created
    ON nip_podcast_transcription_jobs (source_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_podcast_transcription_jobs_status
    ON nip_podcast_transcription_jobs (status, created_at DESC);

CREATE TABLE IF NOT EXISTS nip_podcast_transcription_job_events (
    event_id VARCHAR PRIMARY KEY,
    job_id VARCHAR NOT NULL,
    status VARCHAR NOT NULL,
    stage VARCHAR NOT NULL,
    chunk_index INTEGER NOT NULL,
    chunk_total INTEGER,
    progress_millis INTEGER NOT NULL,
    safe_error_code VARCHAR,
    safe_error_message VARCHAR,
    recorded_at TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_podcast_transcription_job_events_job_time
    ON nip_podcast_transcription_job_events (job_id, recorded_at, event_id);
