-- Keep LLM entity suggestions reviewable and auditable without treating them as canonical mappings.
CREATE TABLE IF NOT EXISTS nip_entity_mention_model_provenance (
    mention_id VARCHAR PRIMARY KEY,
    provider_kind VARCHAR NOT NULL,
    provider_id VARCHAR,
    model VARCHAR NOT NULL,
    reasoning_effort VARCHAR,
    prompt_version VARCHAR NOT NULL,
    confidence_millis INTEGER NOT NULL CHECK (confidence_millis BETWEEN 0 AND 1000),
    mention_start_offset INTEGER NOT NULL CHECK (mention_start_offset >= 0),
    mention_end_offset INTEGER NOT NULL CHECK (mention_end_offset > mention_start_offset),
    FOREIGN KEY (mention_id) REFERENCES nip_entity_mentions(mention_id)
);
