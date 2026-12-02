-- 0026: canonical source/profile archive lifecycle.
-- Archive is explicit, reversible by a later lifecycle operation, and does not
-- delete source identity, profile revisions, events, or transcripts.
ALTER TABLE fina_site_profiles ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
