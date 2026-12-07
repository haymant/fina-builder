export interface NipHealth {
  service: string
  api_version: number
  readiness: 'ready'
  schema_version: number
}

export interface NipCapabilities {
  service: string
  service_version: string
  api_version: number
  schema_version: number
  /** Older bundled NIP sidecars may omit this; optional features then stay disabled. */
  features?: {
    duckdb_store: boolean
    podcast_rss_subscriptions: boolean
    local_audio_transcription: boolean
    claim_extraction: boolean
    parquet_export: boolean
    semantic_search: boolean
  }
}

export interface NipEventTimes {
  published_at: string | null
  source_updated_at: string | null
  captured_at: string
  ingested_at: string
}

export type ExtractionTier = 'tier0_lexicon' | 'tier1_onnx' | 'tier2_llm'
export type ClaimReviewStatus = 'fast_glance' | 'llm_verified' | 'llm_corrected' | 'llm_rejected' | 'llm_disputed'

export interface NipEvent {
  schema_version: number
  event_id: string
  source_id: string
  source_native_id: string | null
  canonical_url: string | null
  content_hash: string
  content_text: string | null
  times: NipEventTimes
  revision_of: string | null
  /** Mirrored from the producer at import time; null for legacy imports (unlabelled, never verified). */
  extraction_tier?: ExtractionTier | null
  review_status?: ClaimReviewStatus | null
}

export interface NipEventSearchPage {
  events: NipEvent[]
  next_cursor: string | null
}

export interface NipClaimEvidence {
  event_id: string
  quote: string | null
  start_offset: number | null
  end_offset: number | null
}

export interface NipClaim {
  claim_id: string
  claim_text: string
  speaker_or_author: string | null
  confidence_millis: number
  extraction_run_id: string
  provider: string
  model: string
  prompt_version: string
  provider_kind?: string | null
  provider_profile_id?: string | null
  reasoning_effort?: string | null
  extracted_at: string
  /** Mirrored from the producer at record time; null for legacy claims (unlabelled, never verified). */
  extraction_tier?: ExtractionTier | null
  review_status?: ClaimReviewStatus | null
  evidence: NipClaimEvidence[]
}

export interface NipEntityInstrumentMapping {
  mapping_id: string
  mapping_lineage_id: string
  revision: number
  entity_id: string
  tradeac_instrument_id: string
  symbol: string
  venue: string
  market: string
  asset_class: string
  instrument_type: string
  review_status: 'pending' | 'accepted' | 'rejected' | string
  valid_from: string | null
  valid_to: string | null
  known_at: string
  supersedes_mapping_id: string | null
  reviewer: string
  reason: string
  evidence_refs: string[]
  mapping_hash: string
  eligibility: 'eligible' | 'blocked' | string
  blocking_reasons: string[]
}

export interface NipEntityMentionEvidence {
  payload_kind: string
  payload_hash: string
  quote: string
  start_offset: number
  end_offset: number
}

export interface NipEntityMentionModelProvenance {
  provider_kind: string
  provider_id: string | null
  model: string
  reasoning_effort: string | null
  prompt_version: string
  confidence_millis: number
}

export interface NipEntityMention {
  mention_id: string
  event_id: string
  source_id: string
  worker_site_id: string
  worker_item_id: string
  worker_entity_id: string
  surface_form: string
  producer_entity_type: string
  canonical_id_hint: string
  ticker_hint: string | null
  resolved_entity_id: string | null
  resolution_status: string
  known_at: string
  evidence: NipEntityMentionEvidence[]
  model_provenance?: NipEntityMentionModelProvenance | null
}

export interface NipCanonicalEntity {
  entity_id: string
  entity_kind: string
  display_name: string
  created_by: string
  created_at: string
}

export interface NipFeatureValue {
  feature_key: string
  definition_version: number
  unit: string
  value_numeric: number | null
  availability: string
  sample_count: number
  quality_flags: string[]
}

export interface NipFeatureSnapshot {
  feature_run_id: string
  entity_id: string
  window_start: string
  window_end: string
  as_of: string
  known_at: string
  input_hash: string
  definition_set_hash: string
  claim_count: number
  source_count: number
  features: NipFeatureValue[]
}

export interface NipSymbolMasterBoundary {
  symbol: string
  market: string
  exchange: string
  asset_class: string
  instrument_type: string
  tradable: boolean
  status: string
}

export type ThesisBasis = 'llm_verified_only' | 'provisional_fast_glance'
export type ThesisDirection = 'long' | 'short' | 'neutral'
export type ThesisStatus =
  | 'draft'
  | 'llm_reviewed'
  | 'backtested'
  | 'transcript_ready'
  | 'video_ready'
  | 'published'
  | 'rejected'
  | 'invalidated'

export interface NipRejectedClaimRef {
  claim_id: string
  reason: string
}

/** Evidence- and backtest-based investment thesis (revamp §c.5). */
export interface NipThesis {
  thesis_id: string
  title: string
  entity_symbol: string | null
  direction: ThesisDirection
  horizon: string | null
  /** Decision time; every feature/backtest read is point-in-time at this as_of. */
  as_of: string
  thesis_basis: ThesisBasis
  confidence_millis: number | null
  reason: string | null
  status: ThesisStatus
  invalidation_condition: string | null
  what_would_change_mind: string | null
  claim_ids: string[]
  rejected_claims: NipRejectedClaimRef[]
  created_at: string
  updated_at: string
}

export interface NipTranscriptEvidenceRef {
  kind: string
  claim_id?: string | null
  item_id?: string | null
  backtest_id?: string | null
  run_id?: string | null
  evidence_span?: string | null
}

export interface NipTranscriptBeat {
  ordinal: number
  title: string
  script: string
  evidence_refs: NipTranscriptEvidenceRef[]
}

/** Commentary transcript mirrored from fina-scraper (revamp §c.5). */
export interface NipTranscript {
  transcript_id: string
  thesis_id: string
  transcript_hash: string
  summary: string | null
  beats: NipTranscriptBeat[]
  fina_import_path: string | null
  created_at: string
}

export interface NipBacktestMetrics {
  ic?: number | null
  icir?: number | null
  sharpe?: number | null
  total_return?: number | null
  max_drawdown?: number | null
  feature_importances?: Record<string, number>
}

export interface NipBacktestDelta {
  ic?: number | null
  icir?: number | null
  sharpe?: number | null
  total_return?: number | null
  max_drawdown?: number | null
}

export type BacktestVerdict = 'supported' | 'not_supported' | 'could_not_run'

/** Recorded ablation: Run A (TA+macro) vs Run B (TA+macro+$narr_* tier2_llm). */
export interface NipBacktestEvidence {
  backtest_id: string
  thesis_id: string
  run_id_a: string
  run_id_b: string
  config_fingerprint: string | null
  metrics_a: NipBacktestMetrics
  metrics_b: NipBacktestMetrics
  delta: NipBacktestDelta
  verdict: BacktestVerdict
  could_not_run_reason: string | null
  recorded_at: string
  source: string
}

export interface NipProviderStatus {
  configured: boolean
  bridge_state: 'not_configured' | 'unavailable' | 'ready' | string
  provider_kind: string | null
  provider_id: string | null
  model: string | null
  reasoning_effort: string | null
  provider_api: string | null
  /** `open_ai_compatible` or `opencode_open_ai_compatible`. */
  provider_type?: string | null
  remote: boolean
  consent: 'granted' | 'missing' | 'revoked' | 'not_required' | string
  consent_recorded_at: string | null
  disclosure: string | null
  extraction_state: 'available' | 'consent_required' | 'unavailable' | string
  warnings: string[]
}

export interface NipProviderConsent {
  consent_id: string
  action: 'granted' | 'revoked' | string
  provider_kind: string
  provider_id: string | null
  model: string
  scope: string
  disclosure: string
  actor: string
  reason: string | null
  recorded_at: string
}

export interface NipEditorialReviewAudit {
  review_id: string
  candidate_id: string
  review_status: string
  review_reason: string
  reviewer: string
  reviewed_at: string
  recorded_at: string
}

export interface NipApiError {
  code: string
  message: string
}

export type NipSubscriptionState = 'active' | 'paused' | 'removed'

export interface NipPodcastSubscription {
  source_id: string
  feed_url: string
  show_name: string
  rights_statement: string
  rights_confirmed_at: string
  state: NipSubscriptionState
  last_checked_at: string | null
  next_poll_at: string | null
  last_error_code: string | null
  consecutive_failures: number
}

export type NipAcquisitionBindingState = 'bound' | 'unresolved' | 'ambiguous' | 'unbound'

/** NIP's read-only report for an observed worker profile and any reviewed mapping. */
export interface NipAcquisitionSourceBinding {
  worker_site_id: string
  worker_kind: string
  worker_locator: string | null
  source_id: string | null
  state: NipAcquisitionBindingState
  match_basis: string | null
  detail: string
  explicit: boolean
  reviewed_by: string | null
  review_note: string | null
}

export interface NipAcquisitionItemOutcome {
  worker_item_id: string | null
  status: string
  event_id: string | null
  replay: boolean
  detail: string | null
}

export interface NipAcquisitionJob {
  job_id: string
  source_id: string
  worker_site_id: string
  trigger_origin: string
  state: string
  requested_since: string | null
  requested_as_of: string
  max_items: number
  worker_run_id: string | null
  started_at: string
  completed_at: string | null
  accepted_items: number
  rejected_items: number
  item_outcomes: NipAcquisitionItemOutcome[]
  diagnostics: string[]
}

export interface NipAcquisitionSubmission {
  job_id: string
  source_id: string
  worker_site_id: string
  status: string
  poll_tool: string
}

export interface NipPodcastEpisode {
  source_id: string
  source_native_id: string | null
  canonical_url: string | null
  title: string | null
  enclosure_url: string | null
  published_at: string | null
  discovered_at: string
  state: string
  /** Publisher-provided transcript advertised by `<podcast:transcript>`. */
  transcript_url?: string | null
  transcript_type?: string | null
}

export interface NipEpisodePage {
  episodes: NipPodcastEpisode[]
  total: number
  limit: number
  offset: number
  next_offset: number | null
}

export interface NipSemanticResult {
  event: NipEvent
  score: number
  index_id: string
}

export interface NipEmbeddingManifest {
  index_id: string
  model_id: string
  model_revision: string
  dimensions: number
  chunking_version: string
  collection_name: string
  status: string
  event_count: number
  created_at: string
  completed_at: string | null
}

export interface NipNarrativeClusterMember {
  event_id: string
  similarity_millis: number
  rank: number
}

export interface NipNarrativeCluster {
  cluster_id: string
  derivation_run_id: string
  label: string
  algorithm_version: string
  member_count: number
  created_at: string
  members: NipNarrativeClusterMember[]
}

export interface NipNarrativeGraphNode {
  node_id: string
  node_type: string
  label: string
  evidence_event_ids: string[]
}

export interface NipNarrativeGraphEdge {
  edge_id: string
  from_node_id: string
  to_node_id: string
  edge_type: string
  evidence_event_ids: string[]
  confidence_millis: number
  derivation_run_id: string
}

export interface NipNarrativeGraph {
  graph_id: string
  derivation_run_id: string
  algorithm_version: string
  created_at: string
  nodes: NipNarrativeGraphNode[]
  edges: NipNarrativeGraphEdge[]
}

export interface NipResourceStatus {
  observed_at: string
  database_path: string
  database_bytes: number
  event_count: number
  claim_count: number
  extraction_run_count: number
  cluster_count: number
  graph_edge_count: number
  scheduler_interval_seconds: number
  scheduler_state: string
  semantic_index_state: string
  semantic_model: string | null
  warnings: string[]
}

export interface NipExtractionStatus {
  observed_at: string
  state: string
  claim_count: number
  extraction_run_count: number
  latest_run_id: string | null
  latest_provider: string | null
  latest_model: string | null
  latest_prompt_version: string | null
  latest_extracted_at: string | null
  evidence_linked_claim_count: number
  warnings: string[]
}

export interface NipNarrativeSignal {
  narrative_id: string
  label: string
  current_week_start: string
  current_week_end: string
  prior_week_start: string
  prior_week_end: string
  current_count: number
  prior_count: number
  mentions_per_day: number
  prior_mentions_per_day: number
  delta_mentions_per_day: number
  percent_change: number | null
  distinct_source_categories: number
  category_counts: Record<string, number>
  persistence_complete_weeks: number
  first_published_at: string | null
  first_ingested_at: string | null
  evidence_event_ids: string[]
  coverage: string
  data_quality_flags: string[]
}

export interface NipNarrativeSignalSnapshot {
  formula_version: string
  source_category_taxonomy_version: string
  derivation_run_id: string
  as_of: string
  current_week_start: string
  current_week_end: string
  coverage: string
  signals: NipNarrativeSignal[]
}

export interface NipEtfMapping {
  mapping_id: string
  narrative_id: string
  ticker: string
  rationale: string
  evidence_event_ids: string[]
  author: string
  reviewer: string | null
  version: number
  effective_from: string
  effective_to: string | null
  known_at: string
  review_status: string
  ticker_status: string
  market_data_coverage: string
  mapping_validity: string
  supersedes_mapping_id: string | null
  created_at: string
}

export interface NipEditorialCandidate {
  candidate_id: string
  title_angle: string
  narrative_ids: string[]
  claim_ids: string[]
  evidence_event_ids: string[]
  rank: number
  component_values: Record<string, number>
  derivation_run_id: string
  review_status: string
  review_reason: string | null
  reviewer: string | null
  reviewed_at: string | null
  created_at: string
}

export type NipSourceKind = 'podcast' | 'company_meeting' | 'filing' | 'reddit' | 'x' | 'web' | 'local_document' | 'other'

export type NipSourceState = 'active' | 'paused' | 'removed'

/** Registry view of a source, independent of the fetch adapter. */
export interface NipSource {
  source_id: string
  kind: NipSourceKind
  display_name: string
  locator: string | null
  rights_status: string
  rights_statement: string | null
  topics: string[]
  state: NipSourceState
  poll_interval_minutes: number
  per_scan_limit: number
  notes: string | null
  created_at: string
  updated_at: string
  event_count: number
  episode_count: number
}

export interface NipAsrStatus {
  ready: boolean
  configured: boolean
  comfyui_url: string | null
  workspace: string
  workspace_present: boolean
  render_script: string
  render_script_present: boolean
  repo_url: string | null
  chunk_seconds: number
  python: string
  python_present: boolean
  ffmpeg_present: boolean
  server_reachable: boolean
  server_device: string | null
  asr_nodes_present: boolean
  pack_commit: string | null
  blockers: string[]
  next_actions: string[]
}

export interface NipTranscriptionJobEvent {
  at: string
  level: string
  step: string
  detail: string
}

export interface NipTranscriptionJob {
  job_id: string
  source_id: string
  source_native_id: string | null
  canonical_url: string | null
  title: string | null
  state: string
  step: string
  detail: string | null
  error_code: string | null
  error_message: string | null
  audio_bytes: number | null
  audio_content_type: string | null
  audio_path: string | null
  audio_url_path: string | null
  audio_duration_seconds: number | null
  chunks_total: number | null
  chunks_completed: number
  transcript_characters: number | null
  transcript_preview: string | null
  transcript_path: string | null
  event_id: string | null
  warnings: string[]
  started_at: string
  updated_at: string
  finished_at: string | null
  events: NipTranscriptionJobEvent[]
}

export interface NipMediaArtifact {
  job_id: string
  name: string
  url_path: string
  kind: 'audio' | 'video' | string
  mime: string
  bytes: number
  modified_at: string
  title: string | null
  source_id: string | null
}

export interface NipComfyWorkspaceReport {
  workspace: string
  render_script: string
  cloned: boolean
  commit: string | null
  message: string
}

export interface NipEpisodeEventLookup {
  event: NipEvent | null
}

export interface NipAgentEntityDraft {
  canonical_name: string
  entity_type: 'person' | 'organization' | 'company' | 'product' | 'place' | 'country' | 'government_body' | 'concept' | 'other'
  surface_form: string
  evidence_quote: string
}

export interface NipAgentClaimDraft {
  claim_text: string
  claim_type: 'fact' | 'measurement' | 'causal' | 'forecast' | 'guidance' | 'risk' | 'opinion' | 'other'
  speaker_or_author?: string | null
  confidence_millis: number
  evidence_quote: string
  entity_names: string[]
  polarity?: 'positive' | 'negative' | 'neutral' | 'mixed' | 'unknown' | null
  horizon?: string | null
}

/** JSON payload accepted by build_agent_narrative_graph; evidence validation remains server-authoritative. */
export interface NipAgentNarrativeGraphImport {
  event_id: string
  producer: string
  model: string
  prompt_version: string
  narrative_title: string
  narrative_thesis: string
  narrative_summary: string
  entities: NipAgentEntityDraft[]
  claims: NipAgentClaimDraft[]
}
