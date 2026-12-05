-- Phase 1: activate the existing NIP entity-to-instrument crosswalk.
-- The legacy columns remain intact for compatibility; every new decision is
-- append-only and identified by a lineage/revision pair.
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS mapping_lineage_id VARCHAR;
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS revision INTEGER DEFAULT 1;
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS supersedes_mapping_id VARCHAR;
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS market VARCHAR;
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS asset_class VARCHAR;
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS instrument_type VARCHAR;
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS evidence_json VARCHAR DEFAULT '[]';
ALTER TABLE nip_entity_instruments ADD COLUMN IF NOT EXISTS mapping_hash VARCHAR;

CREATE INDEX IF NOT EXISTS idx_nip_entity_instruments_lineage
    ON nip_entity_instruments(mapping_lineage_id, revision);
CREATE INDEX IF NOT EXISTS idx_nip_entity_instruments_asof
    ON nip_entity_instruments(entity_id, known_at, valid_from, valid_to);
CREATE INDEX IF NOT EXISTS idx_nip_entity_instruments_symbol
    ON nip_entity_instruments(market, symbol, venue);
