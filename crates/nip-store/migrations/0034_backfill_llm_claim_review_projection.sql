-- 0034: Backfill normalized review/snapshot projections for combined LLM
-- claims persisted before store_llm_extraction materialized them inline.
INSERT INTO nip_claim_annotations
    (claim_id, derivation_run_id, worker_site_id, worker_item_id,
     worker_claim_id, subject, predicate, object, claim_text_origin,
     claim_type, polarity, certainty_millis, horizon, magnitude_millis,
     attribution, valid_from, valid_to, availability, known_at, source_output_hash)
SELECT c.claim_id,
       c.extraction_run_id,
       'riga-llm-bridge',
       d.worker_item_id,
       c.claim_id,
       COALESCE(c.speaker_or_author, 'unknown'),
       'asserts',
       c.claim_text,
       'producer_paraphrase',
       'assertion',
       'neutral',
       c.confidence_millis,
       NULL,
       NULL,
       c.speaker_or_author,
       COALESCE(e.published_at, c.extracted_at),
       NULL,
       d.availability,
       d.known_at,
       d.output_hash
FROM nip_claims c
JOIN nip_derivation_runs d ON d.derivation_run_id = c.extraction_run_id
JOIN nip_events e ON e.event_id = d.event_id
WHERE d.producer_name = 'riga_llm_entity_claim_extraction'
  AND NOT EXISTS (
      SELECT 1 FROM nip_claim_annotations a WHERE a.claim_id = c.claim_id
  );

INSERT INTO nip_claim_entity_links
    (claim_id, mention_id, role, derivation_run_id, known_at)
SELECT DISTINCT c.claim_id,
       m.mention_id,
       'other',
       c.extraction_run_id,
       d.known_at
FROM nip_claims c
JOIN nip_derivation_runs d ON d.derivation_run_id = c.extraction_run_id
JOIN nip_claim_evidence ce ON ce.claim_id = c.claim_id
JOIN nip_entity_mentions m
  ON m.derivation_run_id = c.extraction_run_id
 AND m.event_id = ce.event_id
JOIN nip_entity_mention_model_provenance mp ON mp.mention_id = m.mention_id
WHERE d.producer_name = 'riga_llm_entity_claim_extraction'
  AND ce.start_offset IS NOT NULL
  AND ce.end_offset IS NOT NULL
  AND mp.mention_start_offset >= ce.start_offset
  AND mp.mention_end_offset <= ce.end_offset
  AND NOT EXISTS (
      SELECT 1
      FROM nip_claim_entity_links l
      WHERE l.claim_id = c.claim_id
        AND l.mention_id = m.mention_id
        AND l.role = 'other'
  );
