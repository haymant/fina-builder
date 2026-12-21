use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Datelike, NaiveDate, Utc};
use duckdb::{params, Connection, OptionalExt, Transaction};
use nip_domain::{
    AcquisitionAvailability, AcquisitionBatch, AcquisitionClaim, AcquisitionClaimType,
    AcquisitionCompleteness, AcquisitionContentKind, AcquisitionEntityRole, AcquisitionItem,
    AcquisitionPolarity, AgentNarrativeAnalysis, BacktestDelta, BacktestEvidenceRecord,
    BacktestMetrics, BacktestVerdict, ClaimEvidence, ClaimRecord, ClaimReviewStatus,
    EditorialCandidate, EditorialReviewAudit, EmbeddingIndexManifest, EtfMapping, EventRecord,
    EventSearchPage, EventSearchQuery, ExtractionTier, LocalEventImport, NarrativeCluster,
    NarrativeClusterMember, NarrativeGraph, NarrativeSource, PodcastEpisode, PodcastEpisodeState,
    PodcastSubscription, PodcastSubscriptionState, PodcastTranscript, PodcastTranscriptionJob,
    PodcastTranscriptionJobEvent, ProviderConsent, SourceId, SourceKind, SourceState, SourceUpdate,
    ThesisBasis, ThesisDirection, ThesisRecord, ThesisStatus, TranscriptRecord, VideoAnalysisMode,
    VideoAsset, VideoAssetLineage, VideoAssetUpstreamKind, VideoAudioCue, VideoEpisode,
    VideoEpisodeOrigin, VideoEpisodeStatus, VideoEvidenceRef, VideoExportFile, VideoExportManifest,
    VideoExportManifestV1, VideoJob, VideoNarrative, VideoProject, VideoProjectStatus,
    VideoQaFinding, VideoQaReport, VideoQaSeverity, VideoQaStatus, VideoReviewStatus, VideoScene,
    VideoShot, VideoShotStatus, VideoStoryboard, VideoTimeline, VideoVisualSource,
    VideoVisualSourceKind, VideoVisualSpec, VideoWorkflow,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;

const MIGRATION_1: &str = include_str!("../migrations/0001_core.sql");
const MIGRATION_2: &str = include_str!("../migrations/0002_podcast_feeds.sql");
const MIGRATION_3: &str = include_str!("../migrations/0003_podcast_transcripts.sql");
const MIGRATION_4: &str = include_str!("../migrations/0004_claims.sql");
const MIGRATION_5: &str = include_str!("../migrations/0005_semantic_indexes.sql");
const MIGRATION_6: &str = include_str!("../migrations/0006_phase3_research.sql");
const MIGRATION_7: &str = include_str!("../migrations/0007_phase2_graph.sql");
const MIGRATION_8: &str = include_str!("../migrations/0008_provider_consent_audit.sql");
const MIGRATION_9: &str = include_str!("../migrations/0009_source_registry.sql");
const MIGRATION_10: &str = include_str!("../migrations/0010_publisher_transcripts.sql");
const MIGRATION_11: &str = include_str!("../migrations/0011_video_workspace.sql");
const MIGRATION_12: &str = include_str!("../migrations/0012_video_visual_specs_and_exports.sql");
const MIGRATION_13: &str = include_str!("../migrations/0013_agent_narrative_graph.sql");
const MIGRATION_14: &str = include_str!("../migrations/0014_video_edl.sql");
const MIGRATION_15: &str = include_str!("../migrations/0015_video_qa_reports.sql");
const MIGRATION_16: &str = include_str!("../migrations/0016_video_audio_cues.sql");
const MIGRATION_17: &str = include_str!("../migrations/0017_video_export_producer.sql");
const MIGRATION_19: &str = include_str!("../migrations/0019_f2_thesis_transcript_backtest.sql");
const MIGRATION_20: &str = include_str!("../migrations/0020_f7_5_thesis_backtest_check.sql");
const MIGRATION_21: &str = include_str!("../migrations/0021_acquisition_bindings.sql");
const MIGRATION_22: &str = include_str!("../migrations/0022_single_item_acquisition.sql");
const MIGRATION_23: &str = include_str!("../migrations/0023_nip_phase5.sql");
const MIGRATION_24: &str = include_str!("../migrations/0024_source_registry_overlay.sql");
const MIGRATION_25: &str = include_str!("../migrations/0025_fina_unified_runtime.sql");
const MIGRATION_26: &str = include_str!("../migrations/0026_fina_source_archive.sql");
const MIGRATION_27: &str = include_str!("../migrations/0027_fina_worker_idempotency.sql");
const MIGRATION_28: &str = include_str!("../migrations/0028_fina_job_state_history.sql");
const MIGRATION_29: &str = include_str!("../migrations/0029_fina_worker_schedule_state.sql");
const MIGRATION_30: &str = include_str!("../migrations/0030_narrative_build_results.sql");
const MIGRATION_31: &str = include_str!("../migrations/0031_podcast_transcription_jobs.sql");
const MIGRATION_32: &str = include_str!("../migrations/0032_nip_entity_instrument_bridge.sql");
const MIGRATION_33: &str = include_str!("../migrations/0033_llm_entity_provenance.sql");
const MIGRATION_34: &str =
    include_str!("../migrations/0034_backfill_llm_claim_review_projection.sql");
const LATEST_SCHEMA_VERSION: u32 = 34;
mod fina_runtime;
mod fina_runtime_ext;
pub use fina_runtime::{FinaJob, FinaJobItem, FinaWorker, FinaWorkerDraft, FinaWorkerSource};
pub use fina_runtime_ext::{
    FinaFeatureSet, FinaFeatureSetDraft, FinaResearchExperiment, FinaResearchExperimentDraft,
    FinaResearchVariant, FinaResearchVariantDraft, NarrativeBuild, NarrativeFamilyResult,
};

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("NIP database path is empty")]
    EmptyDatabasePath,
    #[error("NIP database directory could not be prepared")]
    PrepareDirectory(#[source] std::io::Error),
    #[error("NIP DuckDB operation failed")]
    Database(#[from] duckdb::Error),
    #[error("NIP database schema version {found} is newer than supported version {supported}")]
    FutureSchema { found: u32, supported: u32 },
    #[error("stored NIP data contains an unsupported podcast state")]
    InvalidStoredState,
    #[error("podcast episode has neither an RSS GUID nor an episode URL")]
    MissingEpisodeIdentity,
    #[error("podcast transcript is invalid")]
    InvalidTranscript,
    #[error("podcast transcription job was not found")]
    PodcastTranscriptionJobNotFound,
    #[error("podcast transcription job cannot be deleted in its current state")]
    PodcastTranscriptionJobCannotDelete,
    #[error("podcast transcription job is invalid")]
    InvalidPodcastTranscriptionJob,
    #[error("local import requires explicit rights confirmation")]
    RightsConfirmationRequired,
    #[error("local event content is invalid")]
    InvalidEvent,
    #[error("manual research record is invalid")]
    InvalidResearchRecord,
    #[error("external-agent narrative analysis is invalid")]
    InvalidAgentAnalysis,
    #[error("thesis record is invalid")]
    InvalidThesis,
    #[error("a provisional thesis cannot advance to a backtested or later stage")]
    ProvisionalThesisCannotAdvance,
    #[error("transcript record is invalid")]
    InvalidTranscriptRecord,
    #[error("backtest evidence record is invalid")]
    InvalidBacktestEvidence,
    #[error("video record is invalid")]
    InvalidVideoRecord,
    #[error("video evidence reference is invalid")]
    InvalidVideoEvidence,
    #[error("acquisition binding persistence is invalid")]
    InvalidAcquisitionBinding,
    #[error("single-item acquisition payload is invalid")]
    InvalidAcquisitionPayload,
    #[error("single-item acquisition requires a current, rights-approved NIP binding")]
    AcquisitionBindingRejected,
    #[error("worker item identity was replayed with changed payload")]
    AcquisitionIdentityConflict,
    #[error("worker item collides with an existing canonical NIP event")]
    AcquisitionEventCollision,
    #[error("worker run identity was replayed with changed provenance")]
    AcquisitionRunConflict,
    #[error("derivation run identity was replayed with changed output")]
    DerivationRunConflict,
    #[error("NIP claim review request is invalid")]
    InvalidNipClaimReview,
    #[error("NIP claim relation request is invalid")]
    InvalidNipClaimRelation,
    #[error("NIP entity resolution request is invalid")]
    InvalidNipEntityResolution,
    #[error("NIP feature snapshot request is invalid")]
    InvalidNipFeatureRequest,
    #[error("NIP entity instrument mapping request is invalid")]
    InvalidNipEntityInstrumentMapping,
    #[error("NIP equity export request is invalid")]
    InvalidNipEquityExport,
    #[error("acquisition payload serialization failed")]
    AcquisitionPayloadSerialization(serde_json::Error),
    #[error("Video project was not found")]
    VideoProjectNotFound,
    #[error("confirmation name does not exactly match the current Video project title")]
    VideoProjectConfirmationMismatch,
    #[error("Video project deletion is blocked while queued or running Video jobs exist")]
    ActiveVideoJobs,
    #[error("EDL project, episode, or storyboard revision ownership is invalid")]
    InvalidEdlOwnership,
    #[error("EDL build request ID was reused with a different payload")]
    EdlIdempotencyConflict,
    #[error("snapshot path is invalid")]
    InvalidSnapshotPath,
    #[error("snapshot manifest is invalid")]
    InvalidSnapshotManifest,
    #[error("snapshot database already exists")]
    SnapshotDatabaseExists,
    #[error("snapshot file operation failed")]
    SnapshotIo(#[source] std::io::Error),
    #[error("snapshot manifest serialization failed")]
    SnapshotJson(#[from] serde_json::Error),
    #[error("unified site profile is invalid")]
    InvalidFinaSiteProfile,
    #[error("site profile source record was not found")]
    FinaSiteProfileSourceNotFound,
    #[error("unified site profile revision conflict")]
    FinaSiteProfileRevisionConflict,
    #[error("unified site profile was not found")]
    FinaSiteProfileNotFound,
    #[error("archiving a unified site profile requires explicit confirmation")]
    FinaSiteProfileArchiveConfirmationRequired,
    #[error("unified site profile is already archived")]
    FinaSiteProfileAlreadyArchived,
    #[error("unified worker definition is invalid")]
    InvalidFinaWorker,
    #[error("unified worker was not found")]
    FinaWorkerNotFound,
    #[error("unified worker revision conflict")]
    FinaWorkerRevisionConflict,
    #[error("unified worker is disabled or archived")]
    FinaWorkerInactive,
    #[error("worker idempotency key was reused with a different request")]
    FinaWorkerIdempotencyConflict,
    #[error("worker archival requires explicit confirmation")]
    FinaWorkerArchiveConfirmationRequired,
    #[error("unified job was not found")]
    FinaJobNotFound,
    #[error("unified job cannot be cancelled in its current state")]
    FinaJobCannotCancel,
    #[error("job idempotency key was reused with a different request")]
    FinaJobIdempotencyConflict,
    #[error("unified job is not in a dispatchable state")]
    FinaJobTransitionConflict,
    #[error("unified job item transition is invalid")]
    InvalidFinaJobItem,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaSiteProfile {
    pub source_id: String,
    pub site_kind: String,
    pub profile_schema_version: u32,
    pub profile_json: String,
    pub revision_hash: String,
    pub enabled: bool,
    pub archived_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotManifest {
    pub format: String,
    pub schema_version: u32,
    pub exported_at: DateTime<Utc>,
    pub event_count: u64,
    pub file_count: u64,
    pub content_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEdlRef {
    pub id: String,
    pub revision: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoProjectDeleteResult {
    pub project_id: String,
    pub deleted: bool,
    pub retained_global_media_and_job_history: bool,
    pub retention_note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEdlAssetFact {
    pub asset: VideoEdlRef,
    pub content_hash: Option<String>,
    pub relative_path: Option<String>,
    pub mime_type: Option<String>,
    pub capability_state: String,
    pub license_state: String,
    pub asset_kind: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
    pub related_shots: Vec<VideoEdlRef>,
    pub visual_spec: Option<VideoEdlRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEdlShotFact {
    pub shot: VideoEdlRef,
    pub claiming: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEdlCueFact {
    pub cue: VideoEdlRef,
    pub project: VideoEdlRef,
    pub episode: VideoEdlRef,
    pub storyboard: VideoEdlRef,
    pub scene: Option<VideoEdlRef>,
    pub asset: VideoEdlRef,
    pub duration_ms: u64,
    pub sample_count: u64,
    pub sample_rate: u32,
    pub channels: u16,
    pub evidence: Vec<VideoEvidenceRef>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEdlInventory {
    pub storyboard_shots: Vec<VideoEdlShotFact>,
    pub selected_shots: Vec<VideoEdlShotFact>,
    pub assets: Vec<VideoEdlAssetFact>,
    pub cues: Vec<VideoEdlCueFact>,
    pub evidence: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoEdlRevision {
    pub timeline_id: String,
    pub revision: u32,
    pub project_id: String,
    pub project_revision: u32,
    pub episode_id: String,
    pub episode_revision: u32,
    pub storyboard_id: String,
    pub storyboard_revision: u32,
    pub profile_id: String,
    pub profile_revision: u32,
    pub schema_version: String,
    pub build_version: String,
    pub build_status: String,
    pub timeline_hash: String,
    pub input_fingerprint: String,
    pub manifest_json: String,
    pub findings_json: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoQaStoredReport {
    pub report_id: String,
    pub timeline_id: String,
    pub timeline_revision: u32,
    pub project_id: String,
    pub input_fingerprint: String,
    pub evaluator_version: String,
    pub profile_id: String,
    pub profile_revision: u32,
    pub report_json: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone)]
pub struct SubscriptionFetchStateUpdate<'a> {
    pub source_id: &'a SourceId,
    pub etag: Option<&'a str>,
    pub last_modified: Option<&'a str>,
    pub checked_at: DateTime<Utc>,
    pub next_poll_at: DateTime<Utc>,
    pub last_error_code: Option<&'a str>,
    pub consecutive_failures: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcquisitionBinding {
    pub worker_site_id: String,
    pub source_id: String,
    pub worker_kind: String,
    pub worker_locator: String,
    pub state: String,
    pub reviewed_by: String,
    pub review_note: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcquisitionIngestResult {
    pub event_id: String,
    pub ingestion_run_id: String,
    pub worker_site_id: String,
    pub worker_item_id: String,
    pub content_hash: String,
    pub transcript_stored: bool,
    pub replay: bool,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcquisitionTranscriptRecord {
    pub event_id: String,
    pub transcript_text: String,
    pub content_hash: String,
    pub language: Option<String>,
    pub method: String,
    pub model: Option<String>,
    pub model_version: Option<String>,
    pub transcribed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcquisitionDerivationResult {
    pub event_id: String,
    pub derivation_run_id: String,
    pub worker_site_id: String,
    pub worker_item_id: String,
    pub replay: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipClaimAnnotationRecord {
    pub claim_id: String,
    pub event_id: String,
    pub source_id: String,
    pub derivation_run_id: String,
    pub worker_site_id: String,
    pub worker_item_id: String,
    pub worker_claim_id: String,
    pub subject: String,
    pub predicate: String,
    pub object: String,
    pub claim_text: String,
    pub claim_text_origin: String,
    pub claim_type: Option<String>,
    pub polarity: Option<String>,
    pub producer_review_status: Option<String>,
    pub nip_review_status: String,
    pub extraction_tier: Option<String>,
    pub known_at: DateTime<Utc>,
    pub evidence_quote: String,
    pub evidence_payload_kind: Option<String>,
    pub evidence_payload_hash: Option<String>,
    pub evidence_start_offset: Option<u32>,
    pub evidence_end_offset: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipClaimRelationRecord {
    pub relation_id: String,
    pub source_claim_id: String,
    pub target_claim_id: String,
    pub relation_kind: String,
    pub provenance: String,
    pub producer: String,
    pub known_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipClaimReviewRecord {
    pub review_id: String,
    pub claim_id: String,
    pub review_status: String,
    pub reviewer: String,
    pub reason: Option<String>,
    pub known_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityResolutionRecord {
    pub resolution_id: String,
    pub mention_id: String,
    pub entity_id: Option<String>,
    pub decision_kind: String,
    pub reviewer: String,
    pub reason: String,
    pub known_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipClaimEntityLinkRecord {
    pub claim_id: String,
    pub mention_id: String,
    pub role: String,
    pub derivation_run_id: String,
    pub known_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityMentionEvidenceRecord {
    pub payload_kind: String,
    pub payload_hash: String,
    pub quote: String,
    pub start_offset: u32,
    pub end_offset: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityMentionModelProvenance {
    pub provider_kind: String,
    pub provider_id: Option<String>,
    pub model: String,
    pub reasoning_effort: Option<String>,
    pub prompt_version: String,
    pub confidence_millis: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityMentionRecord {
    pub mention_id: String,
    pub event_id: String,
    pub source_id: String,
    pub worker_site_id: String,
    pub worker_item_id: String,
    pub worker_entity_id: String,
    pub surface_form: String,
    pub producer_entity_type: String,
    pub canonical_id_hint: String,
    pub ticker_hint: Option<String>,
    pub resolved_entity_id: Option<String>,
    pub resolution_status: String,
    pub known_at: DateTime<Utc>,
    pub evidence: Vec<NipEntityMentionEvidenceRecord>,
    pub model_provenance: Option<NipEntityMentionModelProvenance>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipLlmEntityCandidateDraft {
    pub surface_form: String,
    pub canonical_name_hint: Option<String>,
    pub entity_type: String,
    pub ticker_hint: Option<String>,
    pub confidence_millis: u16,
    pub quote: String,
    pub quote_start_offset: u32,
    pub quote_end_offset: u32,
    pub start_offset: u32,
    pub end_offset: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NipLlmExtractionDraft {
    pub event_id: String,
    pub extraction_run_id: String,
    pub provider_kind: String,
    pub provider_id: Option<String>,
    pub model: String,
    pub reasoning_effort: Option<String>,
    pub prompt_version: String,
    pub claims: Vec<ClaimRecord>,
    pub entities: Vec<NipLlmEntityCandidateDraft>,
    pub extracted_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityRecord {
    pub entity_id: String,
    pub entity_kind: String,
    pub display_name: String,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipSymbolMasterBoundary {
    pub symbol: String,
    pub market: String,
    pub exchange: String,
    pub asset_class: String,
    pub instrument_type: String,
    pub tradable: bool,
    pub status: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityInstrumentDraft {
    pub mapping_lineage_id: String,
    pub revision: u32,
    pub entity_id: String,
    pub tradeac_instrument_id: String,
    pub symbol: String,
    pub venue: String,
    pub market: String,
    pub asset_class: String,
    pub instrument_type: String,
    pub review_status: String,
    pub valid_from: Option<DateTime<Utc>>,
    pub valid_to: Option<DateTime<Utc>>,
    pub supersedes_mapping_id: Option<String>,
    pub reviewer: String,
    pub reason: String,
    pub evidence_refs: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEntityInstrumentRecord {
    pub mapping_id: String,
    pub mapping_lineage_id: String,
    pub revision: u32,
    pub entity_id: String,
    pub tradeac_instrument_id: String,
    pub symbol: String,
    pub venue: String,
    pub market: String,
    pub asset_class: String,
    pub instrument_type: String,
    pub review_status: String,
    pub valid_from: Option<DateTime<Utc>>,
    pub valid_to: Option<DateTime<Utc>>,
    pub known_at: DateTime<Utc>,
    pub supersedes_mapping_id: Option<String>,
    pub reviewer: String,
    pub reason: String,
    pub evidence_refs: Vec<String>,
    pub mapping_hash: String,
    pub eligibility: String,
    pub blocking_reasons: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NipFeatureValueRecord {
    pub feature_key: String,
    pub definition_version: u32,
    pub unit: String,
    pub value_numeric: Option<f64>,
    pub availability: String,
    pub sample_count: u32,
    pub quality_flags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NipFeatureSnapshotRecord {
    pub feature_run_id: String,
    pub entity_id: String,
    pub window_start: DateTime<Utc>,
    pub window_end: DateTime<Utc>,
    pub as_of: DateTime<Utc>,
    pub known_at: DateTime<Utc>,
    pub input_hash: String,
    pub definition_set_hash: String,
    pub claim_count: u32,
    pub source_count: u32,
    pub features: Vec<NipFeatureValueRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEquityExportPlanRequest {
    pub symbols: Vec<String>,
    pub start: NaiveDate,
    pub end: NaiveDate,
    pub trading_days: Vec<NaiveDate>,
    pub market: String,
    pub as_of: DateTime<Utc>,
    pub reconstruction: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEquityExportPlanMapping {
    pub symbol: String,
    pub entity_id: String,
    pub mapping_id: String,
    pub mapping_lineage_id: String,
    pub revision: u32,
    pub mapping_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NipEquityExportPlan {
    pub schema: String,
    pub feature_family: String,
    pub market: String,
    pub timeframe: String,
    pub window: String,
    pub as_of: DateTime<Utc>,
    pub reconstruction: bool,
    pub start: NaiveDate,
    pub end: NaiveDate,
    pub trading_days: Vec<NaiveDate>,
    pub mappings: Vec<NipEquityExportPlanMapping>,
    pub skipped_symbols: Vec<String>,
    pub planned_rows: u32,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NipEquityFeatureRow {
    pub t: DateTime<Utc>,
    pub nip_claim_observation_count_24h: Option<i64>,
    pub nip_distinct_source_count_24h: Option<i64>,
    pub nip_positive_claim_count_24h: Option<i64>,
    pub nip_neutral_claim_count_24h: Option<i64>,
    pub nip_negative_claim_count_24h: Option<i64>,
    pub nip_observation_coverage_24h: Option<i8>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NipEquityExportFile {
    pub symbol: String,
    pub path: String,
    pub rows: u32,
    pub columns: Vec<String>,
    pub sha256: String,
    pub snapshots: Vec<Value>,
    pub mapping_revision_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NipEquityExportManifest {
    pub manifest_version: u32,
    pub schema: String,
    pub feature_family: String,
    pub as_of: DateTime<Utc>,
    pub market: String,
    pub timeframe: String,
    pub window: String,
    pub snapshot_convention: String,
    pub snapshot_time: String,
    pub attachment: String,
    pub reconstruction: bool,
    pub definition_set_hash: String,
    pub mapping_snapshot_hash: String,
    pub symbols: Vec<String>,
    pub files: Vec<NipEquityExportFile>,
    pub skipped_symbols: Vec<String>,
    pub rows_total: u32,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NipEquityExportResult {
    pub manifest_path: String,
    pub manifest_sha256: String,
    pub export_dir: String,
    pub manifest: NipEquityExportManifest,
}

/// One local DuckDB ledger. The connection remains owned by the store and is
/// intentionally not shared with UI or transport code.
pub struct Store {
    connection: Connection,
    schema_version: u32,
    database_path: PathBuf,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, StoreError> {
        let database_path = path.as_ref();
        if database_path.as_os_str().is_empty() {
            return Err(StoreError::EmptyDatabasePath);
        }
        if let Some(parent) = database_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent).map_err(StoreError::PrepareDirectory)?;
        }

        let mut connection = Connection::open(database_path)?;
        let schema_version = apply_migrations(&mut connection)?;
        Ok(Self {
            connection,
            schema_version,
            database_path: database_path.to_path_buf(),
        })
    }

    pub fn schema_version(&self) -> u32 {
        self.schema_version
    }

    pub fn database_path(&self) -> &Path {
        &self.database_path
    }

    /// Export the complete DuckDB ledger and projections as an atomic Parquet
    /// snapshot. The export directory is immutable after the manifest is
    /// written; DuckDB remains the canonical store.
    pub fn export_parquet_snapshot(
        &self,
        lake_dir: impl AsRef<Path>,
    ) -> Result<(PathBuf, SnapshotManifest), StoreError> {
        let lake_dir = lake_dir.as_ref();
        if lake_dir.as_os_str().is_empty() {
            return Err(StoreError::InvalidSnapshotPath);
        }
        fs::create_dir_all(lake_dir).map_err(StoreError::SnapshotIo)?;
        let stamp = Utc::now().timestamp_nanos_opt().unwrap_or_default();
        let staging = lake_dir.join(format!(".staging-{stamp}"));
        let final_dir = lake_dir.join(format!("snapshot-{stamp}"));
        fs::create_dir_all(&staging).map_err(StoreError::SnapshotIo)?;
        let result = (|| {
            let event_count: u64 =
                self.connection
                    .query_row("SELECT COUNT(*) FROM nip_events", [], |row| row.get(0))?;
            let export_path = sql_string_literal(&staging);
            self.connection.execute(
                &format!("EXPORT DATABASE {export_path} (FORMAT PARQUET)"),
                [],
            )?;
            let (file_count, content_sha256) = snapshot_digest(&staging)?;
            let manifest = SnapshotManifest {
                format: "nip-duckdb-export-parquet-v1".into(),
                schema_version: self.schema_version,
                exported_at: Utc::now(),
                event_count,
                file_count,
                content_sha256,
            };
            fs::write(
                staging.join("nip-snapshot-manifest.json"),
                serde_json::to_vec_pretty(&manifest)?,
            )
            .map_err(StoreError::SnapshotIo)?;
            fs::rename(&staging, &final_dir).map_err(StoreError::SnapshotIo)?;
            Ok((final_dir, manifest))
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    /// Restore an immutable snapshot into a new DuckDB path after verifying
    /// its manifest and file digest. Existing databases are never overwritten.
    pub fn restore_parquet_snapshot(
        snapshot_dir: impl AsRef<Path>,
        database_path: impl AsRef<Path>,
    ) -> Result<SnapshotManifest, StoreError> {
        let snapshot_dir = snapshot_dir.as_ref();
        let database_path = database_path.as_ref();
        let manifest_path = snapshot_dir.join("nip-snapshot-manifest.json");
        let manifest: SnapshotManifest =
            serde_json::from_slice(&fs::read(&manifest_path).map_err(StoreError::SnapshotIo)?)?;
        if manifest.format != "nip-duckdb-export-parquet-v1"
            || manifest.schema_version > LATEST_SCHEMA_VERSION
        {
            return Err(StoreError::InvalidSnapshotManifest);
        }
        let (file_count, content_sha256) = snapshot_digest(snapshot_dir)?;
        if file_count != manifest.file_count || content_sha256 != manifest.content_sha256 {
            return Err(StoreError::InvalidSnapshotManifest);
        }
        if database_path.exists() {
            return Err(StoreError::SnapshotDatabaseExists);
        }
        if let Some(parent) = database_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent).map_err(StoreError::SnapshotIo)?;
        }
        let connection = Connection::open(database_path)?;
        let snapshot_path = sql_string_literal(snapshot_dir);
        connection.execute(&format!("IMPORT DATABASE {snapshot_path}"), [])?;
        drop(connection);
        let restored = Self::open(database_path)?;
        let restored_count: u64 =
            restored
                .connection
                .query_row("SELECT COUNT(*) FROM nip_events", [], |row| row.get(0))?;
        if restored_count != manifest.event_count {
            return Err(StoreError::InvalidSnapshotManifest);
        }
        Ok(manifest)
    }

    /// Persist an already user-approved feed. There is deliberately no default
    /// catalog or implicit approval path.
    pub fn add_approved_subscription(
        &mut self,
        subscription: &PodcastSubscription,
    ) -> Result<(), StoreError> {
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO nip_sources
                (source_id, source_type, source_kind, display_name, locator, rights_status,
                 rights_statement, state)
             VALUES (?, 'podcast', 'podcast', ?, ?, 'approved', ?, ?)",
            params![
                subscription.source_id.as_str(),
                subscription.show_name,
                subscription.feed_url,
                subscription.rights_statement,
                registry_state_as_str(match subscription.state {
                    PodcastSubscriptionState::Active => SourceState::Active,
                    PodcastSubscriptionState::Paused => SourceState::Paused,
                    PodcastSubscriptionState::Removed => SourceState::Removed,
                }),
            ],
        )?;
        transaction.execute(
            "INSERT INTO nip_podcast_subscriptions
                (source_id, feed_url, show_name, rights_statement, rights_confirmed_at, state)
             VALUES (?, ?, ?, ?, ?, ?)",
            params![
                subscription.source_id.as_str(),
                subscription.feed_url,
                subscription.show_name,
                subscription.rights_statement,
                subscription.rights_confirmed_at,
                subscription_state_as_str(subscription.state)
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn subscription(
        &self,
        source_id: &SourceId,
    ) -> Result<Option<PodcastSubscription>, StoreError> {
        let raw = self
            .connection
            .query_row(
                "SELECT source_id, feed_url, show_name, rights_statement, rights_confirmed_at,
                        state, etag, last_modified, last_checked_at, next_poll_at, last_error_code,
                        consecutive_failures
                 FROM nip_podcast_subscriptions WHERE source_id = ?",
                params![source_id.as_str()],
                raw_subscription_from_row,
            )
            .optional()?;
        raw.map(TryInto::try_into).transpose()
    }

    pub fn subscriptions(&self) -> Result<Vec<PodcastSubscription>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT source_id, feed_url, show_name, rights_statement, rights_confirmed_at,
                    state, etag, last_modified, last_checked_at, next_poll_at, last_error_code,
                    consecutive_failures
             FROM nip_podcast_subscriptions ORDER BY rights_confirmed_at, source_id",
        )?;
        let rows = statement.query_map([], raw_subscription_from_row)?;
        rows.map(|row| row?.try_into()).collect()
    }

    pub fn set_subscription_state(
        &mut self,
        source_id: &SourceId,
        state: PodcastSubscriptionState,
    ) -> Result<bool, StoreError> {
        let changed = self.connection.execute(
            "UPDATE nip_podcast_subscriptions SET state = ? WHERE source_id = ? AND state <> 'removed'",
            params![subscription_state_as_str(state), source_id.as_str()],
        )?;
        Ok(changed == 1)
    }

    /// All registry rows. Removed sources are retained for audit and are only
    /// returned when explicitly requested.
    pub fn sources(&self, include_removed: bool) -> Result<Vec<NarrativeSource>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT s.source_id, s.source_kind, COALESCE(o.display_name, s.display_name), COALESCE(o.locator, s.locator), s.rights_status,
                    COALESCE(o.rights_statement, s.rights_statement), COALESCE(o.topics_json, s.topics_json), COALESCE(o.state, s.state), COALESCE(o.poll_interval_minutes, s.poll_interval_minutes),
                    COALESCE(o.per_scan_limit, s.per_scan_limit), COALESCE(o.notes, s.notes), s.created_at, COALESCE(o.updated_at, s.updated_at),
                    (SELECT COUNT(*) FROM nip_events e WHERE e.source_id = s.source_id),
                    (SELECT COUNT(*) FROM nip_podcast_episodes p WHERE p.source_id = s.source_id)
             FROM nip_sources s LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id
             WHERE (? OR COALESCE(o.state, s.state) <> 'removed')
             ORDER BY s.display_name, s.source_id",
        )?;
        let rows = statement.query_map(params![include_removed], raw_source_from_row)?;
        rows.map(|row| row?.try_into()).collect()
    }

    pub fn source(&self, source_id: &SourceId) -> Result<Option<NarrativeSource>, StoreError> {
        let raw = self
            .connection
            .query_row(
                "SELECT s.source_id, s.source_kind, COALESCE(o.display_name, s.display_name), COALESCE(o.locator, s.locator), s.rights_status,
                        COALESCE(o.rights_statement, s.rights_statement), COALESCE(o.topics_json, s.topics_json), COALESCE(o.state, s.state), COALESCE(o.poll_interval_minutes, s.poll_interval_minutes),
                        COALESCE(o.per_scan_limit, s.per_scan_limit), COALESCE(o.notes, s.notes), s.created_at, COALESCE(o.updated_at, s.updated_at),
                        (SELECT COUNT(*) FROM nip_events e WHERE e.source_id = s.source_id),
                        (SELECT COUNT(*) FROM nip_podcast_episodes p WHERE p.source_id = s.source_id)
                 FROM nip_sources s LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id WHERE s.source_id = ?",
                params![source_id.as_str()],
                raw_source_from_row,
            )
            .optional()?;
        raw.map(TryInto::try_into).transpose()
    }

    pub fn fina_site_profiles(&self) -> Result<Vec<FinaSiteProfile>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT source_id, site_kind, profile_schema_version, profile_json,
                    revision_hash, enabled, archived_at, created_at, updated_at
             FROM fina_site_profiles ORDER BY source_id",
        )?;
        let rows = statement.query_map([], fina_site_profile_from_row)?;
        rows.map(|row| row.map_err(StoreError::from)).collect()
    }

    /// Record explicit operator approval for a canonical source. Profile
    /// creation never grants rights implicitly.
    pub fn approve_fina_source_rights(
        &mut self,
        source_id: &str,
        rights_statement: &str,
        confirmed: bool,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        if !confirmed || rights_statement.trim().is_empty() || rights_statement.len() > 2000 {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let changed = self.connection.execute(
            "UPDATE nip_sources SET rights_status = 'approved', rights_statement = ?, updated_at = ?
             WHERE source_id = ? AND state = 'active'",
            params![rights_statement.trim(), now, source_id],
        )?;
        Ok(changed == 1)
    }

    /// Set the canonical rights review status for an existing active source.
    pub fn set_fina_source_rights_status(
        &mut self,
        source_id: &str,
        rights_status: &str,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        if !matches!(rights_status, "unreviewed" | "approved" | "blocked") {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let changed = self.connection.execute(
            "UPDATE nip_sources SET rights_status = ?, updated_at = ? WHERE source_id = ? AND state = 'active'",
            params![rights_status, now, source_id],
        )?;
        Ok(changed == 1)
    }

    pub fn fina_site_profile(
        &self,
        source_id: &str,
    ) -> Result<Option<FinaSiteProfile>, StoreError> {
        self.connection
            .query_row(
                "SELECT source_id, site_kind, profile_schema_version, profile_json,
                        revision_hash, enabled, archived_at, created_at, updated_at
                 FROM fina_site_profiles WHERE source_id = ?",
                params![source_id],
                fina_site_profile_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// Create the unified source/site aggregate in one transaction. The
    /// source registry row and the first complete profile revision must never
    /// become visible independently, otherwise a profile can be listed without
    /// an acquisition identity (or vice versa).
    #[allow(clippy::too_many_arguments)]
    pub fn create_fina_source_site(
        &mut self,
        source_id: &str,
        source_kind: SourceKind,
        display_name: &str,
        locator: Option<&str>,
        rights_statement: Option<&str>,
        profile_site_kind: &str,
        profile_schema_version: u32,
        profile_json: &str,
        enabled: bool,
        now: DateTime<Utc>,
    ) -> Result<FinaSiteProfile, StoreError> {
        if source_id.trim().is_empty()
            || display_name.trim().is_empty()
            || profile_schema_version == 0
            || !matches!(
                profile_site_kind,
                "rss" | "html" | "podcast" | "api" | "bars"
            )
        {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let profile_value: Value =
            serde_json::from_str(profile_json).map_err(|_| StoreError::InvalidFinaSiteProfile)?;
        if !profile_value.is_object() {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let normalized_json = serde_json::to_string(&profile_value)?;
        let revision_payload = serde_json::to_vec(&(
            source_id,
            profile_site_kind,
            profile_schema_version,
            enabled,
            &profile_value,
        ))?;
        let revision_hash = format!("{:x}", Sha256::digest(revision_payload));
        let source =
            SourceId::new(source_id.to_owned()).map_err(|_| StoreError::InvalidFinaSiteProfile)?;
        let transaction = self.connection.transaction()?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_sources WHERE source_id = ?)",
            params![source_id],
            |row| row.get(0),
        )?;
        if exists {
            return Err(StoreError::FinaSiteProfileRevisionConflict);
        }
        transaction.execute(
            "INSERT INTO nip_sources
                (source_id, source_type, source_kind, display_name, locator, rights_status,
                 rights_statement, topics_json, state, poll_interval_minutes, per_scan_limit,
                 notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'unreviewed', ?, '[]', 'active', 360, 3, NULL, ?, ?)",
            params![
                source.as_str(),
                source_kind.coarse_type(),
                source_kind.as_str(),
                display_name,
                locator,
                rights_statement,
                now,
                now,
            ],
        )?;
        transaction.execute(
            "INSERT INTO fina_site_profile_revisions
                (source_id, revision_hash, site_kind, profile_schema_version, profile_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)",
            params![
                source_id,
                revision_hash,
                profile_site_kind,
                profile_schema_version as i32,
                normalized_json,
                now,
            ],
        )?;
        transaction.execute(
            "INSERT INTO fina_site_profiles
                (source_id, site_kind, profile_schema_version, profile_json, revision_hash,
                 enabled, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                source_id,
                profile_site_kind,
                profile_schema_version as i32,
                normalized_json,
                revision_hash,
                enabled,
                now,
                now,
            ],
        )?;
        transaction.commit()?;
        self.fina_site_profile(source_id)?
            .ok_or(StoreError::InvalidFinaSiteProfile)
    }

    /// Create a bounded set of canonical source/profile aggregates in one
    /// transaction. `rights_statement` means the caller already collected an
    /// explicit approval; `None` leaves the source unreviewed.
    pub fn create_fina_source_sites_atomic(
        &mut self,
        rows: &[(
            String,
            SourceKind,
            String,
            Option<String>,
            Option<String>,
            String,
            u32,
            String,
            bool,
        )],
        now: DateTime<Utc>,
    ) -> Result<Vec<FinaSiteProfile>, StoreError> {
        if rows.is_empty() || rows.len() > 50 {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let transaction = self.connection.transaction()?;
        let mut ids = HashSet::new();
        for (
            source_id,
            source_kind,
            display_name,
            locator,
            rights_statement,
            site_kind,
            schema,
            profile_json,
            enabled,
        ) in rows
        {
            if source_id.trim().is_empty()
                || display_name.trim().is_empty()
                || *schema == 0
                || !ids.insert(source_id.as_str())
                || !matches!(
                    site_kind.as_str(),
                    "rss" | "html" | "podcast" | "api" | "bars"
                )
                || rights_statement
                    .as_deref()
                    .is_some_and(|s| s.trim().is_empty() || s.len() > 2000)
            {
                return Err(StoreError::InvalidFinaSiteProfile);
            }
            let source =
                SourceId::new(source_id.clone()).map_err(|_| StoreError::InvalidFinaSiteProfile)?;
            let value: Value = serde_json::from_str(profile_json)
                .map_err(|_| StoreError::InvalidFinaSiteProfile)?;
            if !value.is_object() {
                return Err(StoreError::InvalidFinaSiteProfile);
            }
            let normalized = serde_json::to_string(&value)?;
            let revision = format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&(
                    source_id, site_kind, schema, enabled, &value
                ))?)
            );
            let exists: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM nip_sources WHERE source_id = ?)",
                params![source_id],
                |r| r.get(0),
            )?;
            if exists {
                return Err(StoreError::FinaSiteProfileRevisionConflict);
            }
            transaction.execute(
                "INSERT INTO nip_sources (source_id, source_type, source_kind, display_name, locator, rights_status, rights_statement, topics_json, state, poll_interval_minutes, per_scan_limit, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'active', 360, 3, NULL, ?, ?)",
                params![source.as_str(), source_kind.coarse_type(), source_kind.as_str(), display_name, locator, if rights_statement.is_some() { "approved" } else { "unreviewed" }, rights_statement.as_deref().unwrap_or("pending source rights review"), now, now],
            )?;
            transaction.execute("INSERT INTO fina_site_profile_revisions (source_id, revision_hash, site_kind, profile_schema_version, profile_json, created_at) VALUES (?, ?, ?, ?, ?, ?)", params![source_id, revision, site_kind, *schema as i32, normalized, now])?;
            transaction.execute("INSERT INTO fina_site_profiles (source_id, site_kind, profile_schema_version, profile_json, revision_hash, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", params![source_id, site_kind, *schema as i32, normalized, revision, enabled, now, now])?;
        }
        transaction.commit()?;
        rows.iter()
            .map(|row| {
                self.fina_site_profile(&row.0)?
                    .ok_or(StoreError::InvalidFinaSiteProfile)
            })
            .collect()
    }

    /// Persist a complete profile snapshot in the canonical store. Creates
    /// require no current row; updates must supply its current revision hash.
    /// Revision snapshots and the active profile row are committed atomically.
    #[allow(clippy::too_many_arguments)]
    pub fn save_fina_site_profile(
        &mut self,
        source_id: &str,
        site_kind: &str,
        profile_schema_version: u32,
        profile_json: &str,
        enabled: bool,
        expected_revision: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<FinaSiteProfile, StoreError> {
        if source_id.trim().is_empty()
            || source_id.len() > 256
            || !matches!(site_kind, "rss" | "html" | "podcast" | "api" | "bars")
            || profile_schema_version == 0
            || profile_json.len() > 1_048_576
        {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let profile_value: Value =
            serde_json::from_str(profile_json).map_err(|_| StoreError::InvalidFinaSiteProfile)?;
        if !profile_value.is_object() {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let normalized_json = serde_json::to_string(&profile_value)?;
        let revision_payload = serde_json::to_vec(&(
            source_id,
            site_kind,
            profile_schema_version,
            enabled,
            &profile_value,
        ))?;
        let revision_hash = format!("{:x}", Sha256::digest(revision_payload));

        let transaction = self.connection.transaction()?;
        let source_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_sources WHERE source_id = ?)",
            params![source_id],
            |row| row.get(0),
        )?;
        if !source_exists {
            return Err(StoreError::FinaSiteProfileSourceNotFound);
        }
        let current_revision: Option<String> = transaction
            .query_row(
                "SELECT revision_hash FROM fina_site_profiles WHERE source_id = ?",
                params![source_id],
                |row| row.get(0),
            )
            .optional()?;
        match (current_revision.as_deref(), expected_revision) {
            (None, None) => {}
            (Some(current), Some(expected)) if current == expected => {}
            _ => return Err(StoreError::FinaSiteProfileRevisionConflict),
        }

        transaction.execute(
            "INSERT INTO fina_site_profile_revisions
                (source_id, revision_hash, site_kind, profile_schema_version, profile_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (source_id, revision_hash) DO NOTHING",
            params![
                source_id,
                revision_hash,
                site_kind,
                profile_schema_version as i32,
                normalized_json,
                now,
            ],
        )?;
        transaction.execute(
            "INSERT INTO fina_site_profiles
                (source_id, site_kind, profile_schema_version, profile_json, revision_hash,
                 enabled, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (source_id) DO UPDATE SET
                site_kind = excluded.site_kind,
                profile_schema_version = excluded.profile_schema_version,
                profile_json = excluded.profile_json,
                revision_hash = excluded.revision_hash,
                enabled = excluded.enabled,
                updated_at = excluded.updated_at",
            params![
                source_id,
                site_kind,
                profile_schema_version as i32,
                normalized_json,
                revision_hash,
                enabled,
                now,
                now,
            ],
        )?;
        transaction.commit()?;
        self.fina_site_profile(source_id)?
            .ok_or(StoreError::InvalidFinaSiteProfile)
    }
    /// Archive the source/profile aggregate without deleting identity,
    /// revisions, events, or transcripts. The source becomes removed through
    /// the canonical registry overlay and the profile remains queryable with
    /// its archive timestamp for recovery/history views.
    pub fn archive_fina_source_site(
        &mut self,
        source_id: &str,
        expected_revision: &str,
        confirm: bool,
        now: DateTime<Utc>,
    ) -> Result<FinaSiteProfile, StoreError> {
        if !confirm {
            return Err(StoreError::FinaSiteProfileArchiveConfirmationRequired);
        }
        if source_id.trim().is_empty() || expected_revision.trim().is_empty() {
            return Err(StoreError::InvalidFinaSiteProfile);
        }
        let transaction = self.connection.transaction()?;
        let current: Option<(String, Option<DateTime<Utc>>)> = transaction
            .query_row(
                "SELECT revision_hash, archived_at FROM fina_site_profiles WHERE source_id = ?",
                params![source_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((current_revision, archived_at)) = current else {
            return Err(StoreError::FinaSiteProfileNotFound);
        };
        if archived_at.is_some() {
            return Err(StoreError::FinaSiteProfileAlreadyArchived);
        }
        if current_revision != expected_revision {
            return Err(StoreError::FinaSiteProfileRevisionConflict);
        }
        let source_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_sources WHERE source_id = ?)",
            params![source_id],
            |row| row.get(0),
        )?;
        if !source_exists {
            return Err(StoreError::FinaSiteProfileSourceNotFound);
        }
        transaction.execute(
            "UPDATE fina_site_profiles
             SET enabled = FALSE, archived_at = ?, updated_at = ?
             WHERE source_id = ?",
            params![now, now, source_id],
        )?;
        transaction.execute(
            "INSERT INTO nip_source_registry_overlay (source_id, state, updated_at)
             VALUES (?, 'removed', ?)
             ON CONFLICT (source_id) DO UPDATE SET
               state = excluded.state, updated_at = excluded.updated_at",
            params![source_id, now],
        )?;
        transaction.execute(
            "UPDATE nip_podcast_subscriptions SET state = 'removed' WHERE source_id = ?",
            params![source_id],
        )?;
        transaction.commit()?;
        self.fina_site_profile(source_id)?
            .ok_or(StoreError::FinaSiteProfileNotFound)
    }

    pub fn acquisition_bindings(&self) -> Result<Vec<AcquisitionBinding>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT worker_site_id, source_id, worker_kind, worker_locator, state,
                    reviewed_by, review_note, created_at, updated_at
             FROM nip_acquisition_bindings ORDER BY worker_site_id",
        )?;
        let rows = statement.query_map([], raw_acquisition_binding_from_row)?;
        rows.map(|row| row.map_err(StoreError::from)).collect()
    }

    pub fn acquisition_binding(
        &self,
        worker_site_id: &str,
    ) -> Result<Option<AcquisitionBinding>, StoreError> {
        self.connection
            .query_row(
                "SELECT worker_site_id, source_id, worker_kind, worker_locator, state,
                        reviewed_by, review_note, created_at, updated_at
                 FROM nip_acquisition_bindings WHERE worker_site_id = ?",
                params![worker_site_id],
                raw_acquisition_binding_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_acquisition_binding(
        &mut self,
        worker_site_id: &str,
        source_id: &str,
        worker_kind: &str,
        worker_locator: &str,
        expected_source_locator: &str,
        reviewed_by: &str,
        review_note: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<AcquisitionBinding, StoreError> {
        if worker_kind != "podcast"
            || worker_locator.trim().is_empty()
            || expected_source_locator.trim().is_empty()
            || canonical_acquisition_locator(worker_locator)
                != canonical_acquisition_locator(expected_source_locator)
        {
            return Err(StoreError::InvalidAcquisitionBinding);
        }
        let transaction = self.connection.transaction()?;
        let authorized: bool = transaction.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM nip_sources s
                LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id
                WHERE s.source_id = ? AND s.source_type = 'podcast'
                  AND s.source_kind = 'podcast' AND s.rights_status = 'approved'
                  AND COALESCE(o.state, s.state) = 'active'
                  AND COALESCE(o.locator, s.locator) = ?
            )",
            params![source_id, expected_source_locator],
            |row| row.get(0),
        )?;
        if !authorized {
            return Err(StoreError::AcquisitionBindingRejected);
        }
        transaction.execute(
            "INSERT INTO nip_acquisition_bindings
                (worker_site_id, source_id, worker_kind, worker_locator, state,
                 reviewed_by, review_note, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'bound', ?, ?, ?, ?)
             ON CONFLICT (worker_site_id) DO UPDATE SET
                source_id = excluded.source_id,
                worker_kind = excluded.worker_kind,
                worker_locator = excluded.worker_locator,
                state = 'bound',
                reviewed_by = excluded.reviewed_by,
                review_note = excluded.review_note,
                updated_at = excluded.updated_at",
            params![
                worker_site_id,
                source_id,
                worker_kind,
                worker_locator,
                reviewed_by,
                review_note,
                now,
                now,
            ],
        )?;
        transaction.commit()?;
        self.acquisition_binding(worker_site_id)?
            .ok_or(StoreError::InvalidAcquisitionBinding)
    }

    pub fn unbind_acquisition_binding(
        &mut self,
        worker_site_id: &str,
        reviewed_by: &str,
        review_note: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let changed = self.connection.execute(
            "UPDATE nip_acquisition_bindings
             SET state = 'unbound', reviewed_by = ?, review_note = ?, updated_at = ?
             WHERE worker_site_id = ?",
            params![reviewed_by, review_note, now, worker_site_id],
        )?;
        Ok(changed == 1)
    }

    /// Register a source that has no podcast adapter row (all non-podcast kinds).
    pub fn insert_source(&mut self, source: &NarrativeSource) -> Result<(), StoreError> {
        self.connection.execute(
            "INSERT INTO nip_sources
                (source_id, source_type, source_kind, display_name, locator, rights_status,
                 rights_statement, topics_json, state, poll_interval_minutes, per_scan_limit,
                 notes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                source.source_id.as_str(),
                source.kind.coarse_type(),
                source.kind.as_str(),
                source.display_name,
                source.locator,
                source.rights_status,
                source.rights_statement,
                serde_json::to_string(&source.topics)?,
                registry_state_as_str(source.state),
                source.poll_interval_minutes.min(i32::MAX as u32) as i32,
                source.per_scan_limit.min(i32::MAX as u32) as i32,
                source.notes,
                source.created_at,
                source.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn update_source(
        &mut self,
        source_id: &SourceId,
        update: &SourceUpdate,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let topics = update
            .topics
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_sources s LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id WHERE s.source_id = ? AND COALESCE(o.state, s.state) <> 'removed')",
            params![source_id.as_str()], |row| row.get(0),
        )?;
        if !exists {
            return Ok(false);
        }
        let changed = update.display_name.is_some()
            || update.locator.is_some()
            || update.rights_statement.is_some()
            || update.topics.is_some()
            || update.poll_interval_minutes.is_some()
            || update.per_scan_limit.is_some()
            || update.notes.is_some();
        if !changed {
            return Ok(true);
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO nip_source_registry_overlay (source_id, display_name, locator, rights_statement, topics_json, poll_interval_minutes, per_scan_limit, notes, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (source_id) DO UPDATE SET
               display_name = COALESCE(excluded.display_name, nip_source_registry_overlay.display_name),
               locator = COALESCE(excluded.locator, nip_source_registry_overlay.locator),
               rights_statement = COALESCE(excluded.rights_statement, nip_source_registry_overlay.rights_statement),
               topics_json = COALESCE(excluded.topics_json, nip_source_registry_overlay.topics_json),
               poll_interval_minutes = COALESCE(excluded.poll_interval_minutes, nip_source_registry_overlay.poll_interval_minutes),
               per_scan_limit = COALESCE(excluded.per_scan_limit, nip_source_registry_overlay.per_scan_limit),
               notes = COALESCE(excluded.notes, nip_source_registry_overlay.notes), updated_at = excluded.updated_at",
            params![source_id.as_str(), update.display_name, update.locator, update.rights_statement, topics,
                update.poll_interval_minutes.map(|v| v.min(i32::MAX as u32) as i32),
                update.per_scan_limit.map(|v| v.min(i32::MAX as u32) as i32), update.notes, now],
        )?;
        if let Some(locator) = update.locator.as_deref() {
            transaction.execute(
                "UPDATE nip_podcast_subscriptions SET feed_url = ?, show_name = COALESCE(?, show_name), etag = NULL, last_modified = NULL, next_poll_at = NULL, last_error_code = NULL, consecutive_failures = 0 WHERE source_id = ?",
                params![locator, update.display_name, source_id.as_str()],
            )?;
        }
        transaction.commit()?;
        Ok(true)
    }

    /// Change the registry state and mirror it into the podcast adapter so a
    /// paused or removed feed is never refreshed.
    pub fn set_source_state(
        &mut self,
        source_id: &SourceId,
        state: SourceState,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_sources WHERE source_id = ?)",
            params![source_id.as_str()],
            |row| row.get(0),
        )?;
        if !exists {
            return Ok(false);
        }
        let transaction = self.connection.transaction()?;
        let prior: Option<String> = transaction.query_row(
            "SELECT COALESCE(o.state, s.state) FROM nip_sources s LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id WHERE s.source_id = ?",
            params![source_id.as_str()], |row| row.get(0),
        )?;
        if prior.as_deref() == Some(registry_state_as_str(state)) {
            transaction.commit()?;
            return Ok(false);
        }
        transaction.execute(
            "INSERT INTO nip_source_registry_overlay (source_id, state, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (source_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
            params![source_id.as_str(), registry_state_as_str(state), now],
        )?;
        transaction.execute(
            "UPDATE nip_podcast_subscriptions SET state = ? WHERE source_id = ?",
            params![registry_state_as_str(state), source_id.as_str()],
        )?;
        transaction.commit()?;
        Ok(true)
    }

    /// Correct a podcast locator and forget the conditional-fetch bookkeeping so
    /// the next refresh fetches the feed in full.
    pub fn update_podcast_locator(
        &mut self,
        source_id: &SourceId,
        feed_url: &str,
        show_name: &str,
        now: DateTime<Utc>,
    ) -> Result<bool, StoreError> {
        let transaction = self.connection.transaction()?;
        let subscription_changed = transaction.execute(
            "UPDATE nip_podcast_subscriptions
             SET feed_url = ?, show_name = ?, etag = NULL, last_modified = NULL,
                 next_poll_at = NULL, last_error_code = NULL, consecutive_failures = 0
             WHERE source_id = ?",
            params![feed_url, show_name, source_id.as_str()],
        )?;
        transaction.execute(
            "INSERT INTO nip_source_registry_overlay (source_id, locator, display_name, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (source_id) DO UPDATE SET locator = excluded.locator,
                 display_name = excluded.display_name, updated_at = excluded.updated_at",
            params![source_id.as_str(), feed_url, show_name, now],
        )?;
        transaction.commit()?;
        Ok(subscription_changed == 1)
    }

    /// Hard delete is only permitted when the source owns no retained events.
    /// Returns the event count when deletion is refused.
    pub fn delete_source(&mut self, source_id: &SourceId) -> Result<u64, StoreError> {
        let events: i64 = self.connection.query_row(
            "SELECT COUNT(*) FROM nip_events WHERE source_id = ?",
            params![source_id.as_str()],
            |row| row.get(0),
        )?;
        if events > 0 {
            return Ok(events.max(0) as u64);
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "UPDATE nip_acquisition_bindings
             SET state = 'unbound', reviewed_by = 'system:source-deletion',
                 review_note = CASE
                    WHEN review_note IS NULL OR trim(review_note) = ''
                    THEN 'Source deleted; explicit rebinding required'
                    ELSE review_note || '; source deleted; explicit rebinding required'
                 END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE source_id = ? AND state = 'bound'",
            params![source_id.as_str()],
        )?;
        transaction.execute(
            "DELETE FROM nip_podcast_transcripts
             WHERE episode_id IN (SELECT episode_id FROM nip_podcast_episodes WHERE source_id = ?)",
            params![source_id.as_str()],
        )?;
        transaction.execute(
            "DELETE FROM nip_podcast_episodes WHERE source_id = ?",
            params![source_id.as_str()],
        )?;
        transaction.execute(
            "DELETE FROM nip_podcast_subscriptions WHERE source_id = ?",
            params![source_id.as_str()],
        )?;
        transaction.execute(
            "DELETE FROM nip_source_registry_overlay WHERE source_id = ?",
            params![source_id.as_str()],
        )?;
        transaction.execute(
            "DELETE FROM nip_sources WHERE source_id = ?",
            params![source_id.as_str()],
        )?;
        transaction.commit()?;
        Ok(0)
    }

    pub fn update_subscription_fetch_state(
        &mut self,
        update: SubscriptionFetchStateUpdate<'_>,
    ) -> Result<bool, StoreError> {
        let SubscriptionFetchStateUpdate {
            source_id,
            etag,
            last_modified,
            checked_at,
            next_poll_at,
            last_error_code,
            consecutive_failures,
        } = update;
        let changed = self.connection.execute(
            "UPDATE nip_podcast_subscriptions
             SET etag = COALESCE(?, etag), last_modified = COALESCE(?, last_modified),
                 last_checked_at = ?, next_poll_at = ?, last_error_code = ?, consecutive_failures = ?
             WHERE source_id = ? AND state = 'active'",
            params![
                etag,
                last_modified,
                checked_at,
                next_poll_at,
                last_error_code,
                consecutive_failures.min(i32::MAX as u32) as i32,
                source_id.as_str()
            ],
        )?;
        Ok(changed == 1)
    }

    /// Record feed metadata idempotently. A repeated `(source, GUID)` or, when
    /// GUID is absent, `(source, canonical URL)` is a no-op.
    pub fn record_discovered_episodes(
        &mut self,
        episodes: &[PodcastEpisode],
    ) -> Result<u32, StoreError> {
        let transaction = self.connection.transaction()?;
        let mut inserted = 0_u32;
        for episode in episodes {
            let identity_key = episode_identity(episode)?;
            let exists: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM nip_podcast_episodes WHERE source_id = ? AND identity_key = ?)",
                params![episode.source_id.as_str(), identity_key],
                |row| row.get(0),
            )?;
            if exists {
                // Publisher transcript references are backfilled when a feed
                // starts advertising one: rows recorded before this column
                // existed would otherwise never see it. Identity metadata
                // stays first-observation-wins.
                if episode.transcript_url.is_some() {
                    transaction.execute(
                        "UPDATE nip_podcast_episodes
                         SET transcript_url = COALESCE(transcript_url, ?),
                             transcript_type = COALESCE(transcript_type, ?)
                         WHERE source_id = ? AND identity_key = ?",
                        params![
                            episode.transcript_url,
                            episode.transcript_type,
                            episode.source_id.as_str(),
                            identity_key
                        ],
                    )?;
                }
                continue;
            }
            let episode_id = stable_episode_id(episode.source_id.as_str(), &identity_key);
            transaction.execute(
                "INSERT INTO nip_podcast_episodes
                    (episode_id, source_id, identity_key, source_native_id, canonical_url, title,
                     enclosure_url, published_at, discovered_at, state,
                     transcript_url, transcript_type)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    episode_id,
                    episode.source_id.as_str(),
                    identity_key,
                    episode.source_native_id,
                    episode.canonical_url,
                    episode.title,
                    episode.enclosure_url,
                    episode.published_at,
                    episode.discovered_at,
                    episode_state_as_str(episode.state),
                    episode.transcript_url,
                    episode.transcript_type
                ],
            )?;
            inserted += 1;
        }
        transaction.commit()?;
        Ok(inserted)
    }

    pub fn discovered_episodes(
        &self,
        source_id: &SourceId,
    ) -> Result<Vec<PodcastEpisode>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT source_id, source_native_id, canonical_url, title, enclosure_url,
                    published_at, discovered_at, state, transcript_url, transcript_type
             FROM nip_podcast_episodes WHERE source_id = ? ORDER BY discovered_at, episode_id",
        )?;
        let rows = statement.query_map(params![source_id.as_str()], raw_episode_from_row)?;
        rows.map(|row| row?.try_into()).collect()
    }

    /// Stable, filtered page over discovered RSS metadata. The page is ordered
    /// before `LIMIT`/`OFFSET` so infinite scrolling cannot skip or duplicate a
    /// row when new episodes are discovered between requests.
    pub fn discovered_episodes_page(
        &self,
        source_id: Option<&SourceId>,
        title_contains: Option<&str>,
        sort: &str,
        limit: u32,
        offset: u32,
    ) -> Result<(Vec<PodcastEpisode>, u64), StoreError> {
        let source_filter = source_id.map(SourceId::as_str);
        let title_filter = title_contains
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_lowercase);
        let title_filter = title_filter.as_deref();
        let filter = "WHERE (? IS NULL OR source_id = ?)
                        AND (? IS NULL OR title ILIKE '%' || ? || '%')";
        let total: i64 = self.connection.query_row(
            &format!("SELECT COUNT(*) FROM nip_podcast_episodes {filter}"),
            params![source_filter, source_filter, title_filter, title_filter],
            |row| row.get(0),
        )?;
        let order = if sort == "title_asc" {
            "lower(COALESCE(title, source_native_id, '')) ASC, episode_id ASC"
        } else {
            "published_at DESC NULLS LAST, episode_id DESC"
        };
        let sql = format!(
            "SELECT source_id, source_native_id, canonical_url, title, enclosure_url,
                    published_at, discovered_at, state, transcript_url, transcript_type
             FROM nip_podcast_episodes
             {filter}
             ORDER BY {order}
             LIMIT ? OFFSET ?"
        );
        let mut statement = self.connection.prepare(&sql)?;
        let rows = statement.query_map(
            params![
                source_filter,
                source_filter,
                title_filter,
                title_filter,
                i64::from(limit),
                i64::from(offset)
            ],
            raw_episode_from_row,
        )?;
        let episodes = rows
            .map(|row| row?.try_into())
            .collect::<Result<Vec<PodcastEpisode>, StoreError>>()?;
        Ok((episodes, total.max(0) as u64))
    }

    pub fn store_transcript(
        &mut self,
        episode: &PodcastEpisode,
        transcript: &PodcastTranscript,
    ) -> Result<(), StoreError> {
        if episode.source_id != transcript.source_id
            || transcript.transcript_text.trim().is_empty()
            || transcript.content_hash.trim().is_empty()
            || transcript.provenance_json.trim().is_empty()
        {
            return Err(StoreError::InvalidTranscript);
        }
        let identity_key = episode_identity(episode)?;
        let transaction = self.connection.transaction()?;
        let episode_id: String = transaction.query_row(
            "SELECT episode_id FROM nip_podcast_episodes WHERE source_id = ? AND identity_key = ?",
            params![episode.source_id.as_str(), identity_key],
            |row| row.get(0),
        )?;
        let event_id = format!(
            "event-{}",
            &hex_digest(format!("{}\0{}", episode_id, transcript.content_hash).as_bytes())[..32]
        );
        transaction.execute(
            "INSERT INTO nip_events (event_id, source_id, source_native_id, canonical_url,
                content_hash, content_text, published_at, source_updated_at, captured_at,
                ingested_at, schema_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
             ON CONFLICT (event_id) DO NOTHING",
            params![
                event_id,
                episode.source_id.as_str(),
                episode.source_native_id,
                episode.canonical_url,
                transcript.content_hash,
                transcript.transcript_text,
                episode.published_at,
                Option::<DateTime<Utc>>::None,
                episode.discovered_at,
                transcript.transcribed_at,
            ],
        )?;
        transaction.execute(
            "INSERT INTO nip_podcast_transcripts
                (episode_id, transcript_text, content_hash, detected_language, provenance_json, transcribed_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT (episode_id) DO UPDATE SET
                transcript_text = excluded.transcript_text,
                content_hash = excluded.content_hash,
                detected_language = excluded.detected_language,
                provenance_json = excluded.provenance_json,
                transcribed_at = excluded.transcribed_at",
            params![
                episode_id,
                transcript.transcript_text,
                transcript.content_hash,
                transcript.detected_language,
                transcript.provenance_json,
                transcript.transcribed_at,
            ],
        )?;
        transaction.execute(
            "UPDATE nip_podcast_episodes SET state = 'transcribed' WHERE episode_id = ?",
            params![episode_id],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn set_episode_state(
        &mut self,
        episode: &PodcastEpisode,
        state: PodcastEpisodeState,
    ) -> Result<bool, StoreError> {
        let identity_key = episode_identity(episode)?;
        let changed = self.connection.execute(
            "UPDATE nip_podcast_episodes SET state = ? WHERE source_id = ? AND identity_key = ?",
            params![
                episode_state_as_str(state),
                episode.source_id.as_str(),
                identity_key
            ],
        )?;
        Ok(changed == 1)
    }

    pub fn create_podcast_transcription_job(
        &mut self,
        job: &PodcastTranscriptionJob,
    ) -> Result<(), StoreError> {
        if job.job_id.trim().is_empty()
            || job.source_id.as_str().trim().is_empty()
            || job.status != "queued"
            || job.stage != "queued"
            || job.progress_millis > 1000
            || job.cancellation_requested
        {
            return Err(StoreError::InvalidPodcastTranscriptionJob);
        }
        let transaction = self.connection.transaction()?;
        let episode_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_podcast_episodes WHERE source_id = ? AND ((? IS NOT NULL AND source_native_id = ?) OR (? IS NOT NULL AND canonical_url = ?)))",
            params![job.source_id.as_str(), job.source_native_id, job.source_native_id, job.canonical_url, job.canonical_url],
            |row| row.get(0),
        )?;
        if !episode_exists {
            return Err(StoreError::InvalidPodcastTranscriptionJob);
        }
        transaction.execute(
            "INSERT INTO nip_podcast_transcription_jobs
             (job_id, source_id, source_native_id, canonical_url, status, stage,
              chunk_index, chunk_total, progress_millis, audio_path, audio_size_bytes,
              audio_duration_ms, transcript_preview, safe_error_code, safe_error_message,
              cancellation_requested, artifact_delete_requested, created_at, started_at,
              finished_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                job.job_id,
                job.source_id.as_str(),
                job.source_native_id,
                job.canonical_url,
                job.status,
                job.stage,
                job.chunk_index as i32,
                job.chunk_total.map(|v| v as i32),
                job.progress_millis as i32,
                job.audio_path,
                job.audio_size_bytes.map(|v| v as i64),
                job.audio_duration_ms.map(|v| v as i64),
                job.transcript_preview,
                job.safe_error_code,
                job.safe_error_message,
                job.cancellation_requested,
                job.artifact_delete_requested,
                job.created_at,
                job.started_at,
                job.finished_at,
                job.updated_at,
            ],
        )?;
        insert_transcription_job_event(
            &transaction,
            &PodcastTranscriptionJobEvent {
                event_id: format!("{}-created", job.job_id),
                job_id: job.job_id.clone(),
                status: job.status.clone(),
                stage: job.stage.clone(),
                chunk_index: job.chunk_index,
                chunk_total: job.chunk_total,
                progress_millis: job.progress_millis,
                safe_error_code: job.safe_error_code.clone(),
                safe_error_message: job.safe_error_message.clone(),
                recorded_at: job.created_at,
            },
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn update_podcast_transcription_job(
        &mut self,
        job_id: &str,
        status: &str,
        stage: &str,
        chunk_index: u32,
        chunk_total: Option<u32>,
        progress_millis: u32,
        transcript_preview: Option<String>,
        safe_error_code: Option<String>,
        safe_error_message: Option<String>,
        now: DateTime<Utc>,
    ) -> Result<PodcastTranscriptionJob, StoreError> {
        if !matches!(
            status,
            "queued" | "running" | "completed" | "failed" | "cancelled"
        ) || stage.trim().is_empty()
            || progress_millis > 1000
        {
            return Err(StoreError::InvalidPodcastTranscriptionJob);
        }
        let transaction = self.connection.transaction()?;
        let mut job = transaction
            .query_row(
                "SELECT job_id, source_id, source_native_id, canonical_url, status, stage,
                        chunk_index, chunk_total, progress_millis, audio_path, audio_size_bytes,
                        audio_duration_ms, transcript_preview, safe_error_code, safe_error_message,
                        cancellation_requested, artifact_delete_requested, created_at, started_at,
                        finished_at, updated_at FROM nip_podcast_transcription_jobs WHERE job_id = ?",
                params![job_id],
                raw_podcast_transcription_job,
            )
            .optional()?
            .ok_or(StoreError::PodcastTranscriptionJobNotFound)?;
        if job.cancellation_requested && status != "cancelled" {
            return Err(StoreError::PodcastTranscriptionJobCannotDelete);
        }
        if matches!(job.status.as_str(), "completed" | "failed" | "cancelled")
            && status != job.status
        {
            return Err(StoreError::InvalidPodcastTranscriptionJob);
        }
        job.status = status.into();
        job.stage = stage.into();
        job.chunk_index = chunk_index;
        job.chunk_total = chunk_total;
        job.progress_millis = progress_millis;
        job.transcript_preview = transcript_preview;
        job.safe_error_code = safe_error_code;
        job.safe_error_message = safe_error_message;
        if status == "running" && job.started_at.is_none() {
            job.started_at = Some(now);
        }
        if matches!(status, "completed" | "failed" | "cancelled") {
            job.finished_at = Some(now);
        }
        job.updated_at = now;
        transaction.execute(
            "UPDATE nip_podcast_transcription_jobs SET status=?, stage=?, chunk_index=?, chunk_total=?, progress_millis=?, transcript_preview=?, safe_error_code=?, safe_error_message=?, started_at=?, finished_at=?, updated_at=? WHERE job_id=?",
            params![
                job.status, job.stage, job.chunk_index as i32, job.chunk_total.map(|v| v as i32),
                job.progress_millis as i32, job.transcript_preview, job.safe_error_code,
                job.safe_error_message, job.started_at, job.finished_at, job.updated_at, job_id
            ],
        )?;
        insert_transcription_job_event(
            &transaction,
            &PodcastTranscriptionJobEvent {
                event_id: format!(
                    "{}-{}-{}",
                    job_id,
                    status,
                    now.timestamp_nanos_opt().unwrap_or_default()
                ),
                job_id: job_id.into(),
                status: job.status.clone(),
                stage: job.stage.clone(),
                chunk_index: job.chunk_index,
                chunk_total: job.chunk_total,
                progress_millis: job.progress_millis,
                safe_error_code: job.safe_error_code.clone(),
                safe_error_message: job.safe_error_message.clone(),
                recorded_at: now,
            },
        )?;
        transaction.commit()?;
        Ok(job)
    }

    pub fn podcast_transcription_job(
        &self,
        job_id: &str,
    ) -> Result<Option<PodcastTranscriptionJob>, StoreError> {
        self.connection
            .query_row(
                "SELECT job_id, source_id, source_native_id, canonical_url, status, stage,
                        chunk_index, chunk_total, progress_millis, audio_path, audio_size_bytes,
                        audio_duration_ms, transcript_preview, safe_error_code, safe_error_message,
                        cancellation_requested, artifact_delete_requested, created_at, started_at,
                        finished_at, updated_at FROM nip_podcast_transcription_jobs WHERE job_id = ?",
                params![job_id],
                raw_podcast_transcription_job,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn set_podcast_transcription_audio(
        &mut self,
        job_id: &str,
        audio_path: &Path,
        audio_size_bytes: u64,
        now: DateTime<Utc>,
    ) -> Result<PodcastTranscriptionJob, StoreError> {
        let changed = self.connection.execute(
            "UPDATE nip_podcast_transcription_jobs
             SET audio_path = ?, audio_size_bytes = ?, updated_at = ?
             WHERE job_id = ?",
            params![
                audio_path.to_string_lossy().as_ref(),
                audio_size_bytes as i64,
                now,
                job_id
            ],
        )?;
        if changed != 1 {
            return Err(StoreError::PodcastTranscriptionJobNotFound);
        }
        self.podcast_transcription_job(job_id)?
            .ok_or(StoreError::PodcastTranscriptionJobNotFound)
    }

    pub fn podcast_transcription_jobs(
        &self,
        limit: u32,
        source_id: Option<&SourceId>,
    ) -> Result<Vec<PodcastTranscriptionJob>, StoreError> {
        let limit = limit.clamp(1, 200) as i64;
        let mut statement = self.connection.prepare(
            "SELECT job_id, source_id, source_native_id, canonical_url, status, stage,
                    chunk_index, chunk_total, progress_millis, audio_path, audio_size_bytes,
                    audio_duration_ms, transcript_preview, safe_error_code, safe_error_message,
                    cancellation_requested, artifact_delete_requested, created_at, started_at,
                    finished_at, updated_at FROM nip_podcast_transcription_jobs
             WHERE (? IS NULL OR source_id = ?) ORDER BY created_at DESC, job_id DESC LIMIT ?",
        )?;
        let rows = statement.query_map(
            params![
                source_id.map(SourceId::as_str),
                source_id.map(SourceId::as_str),
                limit
            ],
            raw_podcast_transcription_job,
        )?;
        rows.collect::<duckdb::Result<Vec<_>>>()
            .map_err(StoreError::from)
    }

    pub fn cancel_podcast_transcription_job(
        &mut self,
        job_id: &str,
        now: DateTime<Utc>,
    ) -> Result<PodcastTranscriptionJob, StoreError> {
        let transaction = self.connection.transaction()?;
        let mut job: PodcastTranscriptionJob = transaction
            .query_row(
                "SELECT job_id, source_id, source_native_id, canonical_url, status, stage,
                        chunk_index, chunk_total, progress_millis, audio_path, audio_size_bytes,
                        audio_duration_ms, transcript_preview, safe_error_code, safe_error_message,
                        cancellation_requested, artifact_delete_requested, created_at, started_at,
                        finished_at, updated_at FROM nip_podcast_transcription_jobs WHERE job_id = ?",
                params![job_id], raw_podcast_transcription_job,
            )
            .optional()?.ok_or(StoreError::PodcastTranscriptionJobNotFound)?;
        if !matches!(job.status.as_str(), "queued" | "running") {
            return Err(StoreError::PodcastTranscriptionJobCannotDelete);
        }
        job.status = "cancelled".into();
        job.stage = "cancelled".into();
        job.cancellation_requested = true;
        job.finished_at = Some(now);
        job.updated_at = now;
        transaction.execute(
            "UPDATE nip_podcast_transcription_jobs SET status=?, stage=?, cancellation_requested=TRUE, finished_at=?, updated_at=? WHERE job_id=?",
            params![job.status, job.stage, now, now, job_id],
        )?;
        insert_transcription_job_event(
            &transaction,
            &PodcastTranscriptionJobEvent {
                event_id: format!(
                    "{}-cancelled-{}",
                    job_id,
                    now.timestamp_nanos_opt().unwrap_or_default()
                ),
                job_id: job_id.into(),
                status: "cancelled".into(),
                stage: "cancelled".into(),
                chunk_index: job.chunk_index,
                chunk_total: job.chunk_total,
                progress_millis: job.progress_millis,
                safe_error_code: Some("cancellation_requested".into()),
                safe_error_message: Some("transcription cancellation requested".into()),
                recorded_at: now,
            },
        )?;
        transaction.commit()?;
        Ok(job)
    }

    pub fn delete_podcast_transcription_job(
        &mut self,
        job_id: &str,
        delete_artifacts: bool,
    ) -> Result<bool, StoreError> {
        let transaction = self.connection.transaction()?;
        let status: String = transaction
            .query_row(
                "SELECT status FROM nip_podcast_transcription_jobs WHERE job_id = ?",
                params![job_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(StoreError::PodcastTranscriptionJobNotFound)?;
        if matches!(status.as_str(), "queued" | "running") {
            return Err(StoreError::PodcastTranscriptionJobCannotDelete);
        }
        transaction.execute(
            "DELETE FROM nip_podcast_transcription_job_events WHERE job_id = ?",
            params![job_id],
        )?;
        let changed = transaction.execute(
            "DELETE FROM nip_podcast_transcription_jobs WHERE job_id = ?",
            params![job_id],
        )?;
        let _ = delete_artifacts;
        transaction.commit()?;
        Ok(changed == 1)
    }

    /// Persist exactly one typed worker item after repeating the authorization
    /// and integrity checks at the canonical-store boundary. Evidence-backed
    /// claims and unresolved mentions are appended as one derivation; worker
    /// feature values remain rejected.
    #[allow(clippy::too_many_arguments)]
    pub fn ingest_acquisition_item(
        &mut self,
        batch: &AcquisitionBatch,
        worker_site_id: &str,
        expected_source_id: &str,
        expected_worker_kind: &str,
        expected_worker_locator: &str,
        expected_source_locator: &str,
        received_at: DateTime<Utc>,
    ) -> Result<AcquisitionIngestResult, StoreError> {
        batch
            .validate()
            .map_err(|_| StoreError::InvalidAcquisitionPayload)?;
        if batch.items.len() != 1 || batch.producer.name != "fina-scraper" {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        let item = &batch.items[0];
        let (expected_source_type, expected_source_kind) = match expected_worker_kind {
            "podcast" => ("podcast", "podcast"),
            "rss" => ("other", "web"),
            "api" | "edgar" => ("other", "other"),
            _ => return Err(StoreError::InvalidAcquisitionPayload),
        };
        if item.source_id.as_str() != expected_source_id
            || item.worker_source_key != worker_site_id
            || expected_worker_locator.trim().is_empty()
            || expected_source_locator.trim().is_empty()
            || (expected_worker_kind == "rss"
                && item.content_kind != AcquisitionContentKind::Article)
            || (expected_worker_kind == "podcast"
                && item.content_kind == AcquisitionContentKind::Article)
            || ((expected_worker_kind == "api" || expected_worker_kind == "edgar")
                && item.content_kind != AcquisitionContentKind::Filing)
            || !item.features.is_empty()
            || batch.completed_at > received_at
            || item.ingested_at > batch.completed_at
            || item
                .published_at
                .is_some_and(|published_at| published_at > received_at)
            || item.valid_from > received_at
            || item
                .transcript
                .as_ref()
                .is_some_and(|transcript| transcript.transcribed_at > batch.completed_at)
        {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        let parsed_url =
            url::Url::parse(&item.source_url).map_err(|_| StoreError::InvalidAcquisitionPayload)?;
        if !matches!(parsed_url.scheme(), "http" | "https") || parsed_url.host_str().is_none() {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        if canonical_acquisition_locator(expected_worker_locator)
            != canonical_acquisition_locator(expected_source_locator)
        {
            return Err(StoreError::AcquisitionBindingRejected);
        }

        let content_hash = normalized_text_sha256(&item.content_text);
        if !valid_content_sha256(&item.content_hash) || item.content_hash != content_hash {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        if let Some(transcript) = &item.transcript {
            let transcript_hash = normalized_text_sha256(&transcript.transcript_text);
            if !valid_content_sha256(&transcript.content_hash)
                || transcript.content_hash != transcript_hash
            {
                return Err(StoreError::InvalidAcquisitionPayload);
            }
        }

        let payload_hash = stable_acquisition_payload_hash(item)?;
        let ingestion_run_id = format!(
            "acq-{}",
            &hex_digest(format!("{}\0{}", worker_site_id, batch.run_id).as_bytes())[..32]
        );
        let identity = format!(
            "{}\0{}\0{}",
            expected_source_id, worker_site_id, item.worker_item_id
        );
        let event_id = format!("event-{}", &hex_digest(identity.as_bytes())[..32]);
        let source_native_id = format!("fina-scraper:{}:{}", worker_site_id, item.worker_item_id);

        let transaction = self.connection.transaction()?;
        let authorized: bool = transaction.query_row(
            "SELECT EXISTS(
                SELECT 1
                FROM nip_sources s
                LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id
                WHERE s.source_id = ?
                  AND s.source_type = ? AND s.source_kind = ?
                  AND s.rights_status = 'approved' AND COALESCE(o.state, s.state) = 'active'
                  AND COALESCE(o.locator, s.locator) = ?
            )",
            params![
                expected_source_id,
                expected_source_type,
                expected_source_kind,
                expected_source_locator
            ],
            |row| row.get(0),
        )?;
        if !authorized {
            return Err(StoreError::AcquisitionBindingRejected);
        }

        let existing_item: Option<(String, String, String, String)> = transaction
            .query_row(
                "SELECT event_id, payload_hash, worker_content_hash, run_id
                 FROM nip_acquisition_items
                 WHERE worker_site_id = ? AND worker_item_id = ?",
                params![worker_site_id, item.worker_item_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        if let Some((
            existing_event_id,
            existing_payload_hash,
            existing_content_hash,
            original_run_id,
        )) = existing_item
        {
            if existing_payload_hash != payload_hash || existing_content_hash != item.content_hash {
                return Err(StoreError::AcquisitionIdentityConflict);
            }
            transaction.rollback()?;
            return Ok(AcquisitionIngestResult {
                event_id: existing_event_id,
                ingestion_run_id: original_run_id,
                worker_site_id: worker_site_id.to_owned(),
                worker_item_id: item.worker_item_id.clone(),
                content_hash: item.content_hash.clone(),
                transcript_stored: item.transcript.is_some(),
                replay: true,
            });
        }

        let event_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_events WHERE event_id = ?)",
            params![event_id],
            |row| row.get(0),
        )?;
        if event_exists {
            return Err(StoreError::AcquisitionEventCollision);
        }

        type ExistingAcquisitionRunRow =
            (String, String, String, String, DateTime<Utc>, DateTime<Utc>);
        let existing_run: Option<ExistingAcquisitionRunRow> =
            transaction
                .query_row(
                    "SELECT run_id, source_id, producer_name, producer_version, started_at, completed_at
                     FROM nip_acquisition_runs
                     WHERE worker_site_id = ? AND worker_run_id = ?",
                    params![worker_site_id, batch.run_id],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                            row.get(5)?,
                        ))
                    },
                )
                .optional()?;
        if let Some((
            run_id,
            source_id,
            producer_name,
            producer_version,
            started_at,
            completed_at,
        )) = &existing_run
        {
            if run_id != &ingestion_run_id
                || source_id != expected_source_id
                || producer_name != &batch.producer.name
                || producer_version != &batch.producer.version
                || started_at != &batch.started_at
                || completed_at != &batch.completed_at
            {
                return Err(StoreError::AcquisitionRunConflict);
            }
        } else {
            let run_id_collision: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM nip_ingestion_runs WHERE run_id = ?)",
                params![ingestion_run_id],
                |row| row.get(0),
            )?;
            if run_id_collision {
                return Err(StoreError::AcquisitionRunConflict);
            }
            transaction.execute(
                "INSERT INTO nip_ingestion_runs
                    (run_id, source_id, status, started_at, finished_at)
                 VALUES (?, ?, 'succeeded', ?, ?)",
                params![
                    ingestion_run_id,
                    expected_source_id,
                    batch.started_at,
                    batch.completed_at
                ],
            )?;
            transaction.execute(
                "INSERT INTO nip_acquisition_runs
                    (run_id, worker_site_id, worker_run_id, source_id, producer_name,
                     producer_version, started_at, completed_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    ingestion_run_id,
                    worker_site_id,
                    batch.run_id,
                    expected_source_id,
                    batch.producer.name,
                    batch.producer.version,
                    batch.started_at,
                    batch.completed_at,
                    received_at,
                ],
            )?;
        }

        transaction.execute(
            "INSERT INTO nip_events
                (event_id, source_id, source_native_id, canonical_url, content_hash,
                 content_text, published_at, source_updated_at, captured_at, ingested_at,
                 revision_of, schema_version, extraction_tier, review_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, 1, NULL, NULL)",
            params![
                event_id,
                expected_source_id,
                source_native_id,
                item.source_url,
                item.content_hash,
                item.content_text,
                item.published_at,
                received_at,
                received_at,
            ],
        )?;
        transaction.execute(
            "INSERT INTO nip_acquisition_items
                (worker_site_id, worker_item_id, worker_source_key, source_id, event_id,
                 run_id, source_url, title, content_kind, availability, worker_content_hash,
                 payload_hash, worker_ingested_at, valid_from, valid_to, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                worker_site_id,
                item.worker_item_id,
                item.worker_source_key,
                expected_source_id,
                event_id,
                ingestion_run_id,
                item.source_url,
                item.title,
                acquisition_content_kind_as_str(item.content_kind),
                acquisition_availability_as_str(item.availability),
                item.content_hash,
                payload_hash,
                item.ingested_at,
                item.valid_from,
                item.valid_to,
                received_at,
            ],
        )?;
        if let Some(transcript) = &item.transcript {
            transaction.execute(
                "INSERT INTO nip_acquisition_transcripts
                    (event_id, transcript_text, content_hash, language, method, model,
                     model_version, transcribed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    event_id,
                    transcript.transcript_text,
                    transcript.content_hash,
                    transcript.language,
                    transcript.method,
                    transcript.model,
                    transcript.model_version,
                    transcript.transcribed_at,
                ],
            )?;
        }
        persist_item_derivation(
            &transaction,
            batch,
            item,
            worker_site_id,
            &event_id,
            expected_source_id,
            Utc::now(),
        )?;
        transaction.commit()?;

        Ok(AcquisitionIngestResult {
            event_id,
            ingestion_run_id,
            worker_site_id: worker_site_id.to_owned(),
            worker_item_id: item.worker_item_id.clone(),
            content_hash: item.content_hash.clone(),
            transcript_stored: item.transcript.is_some(),
            replay: false,
        })
    }

    pub fn acquisition_transcript(
        &self,
        event_id: &str,
    ) -> Result<Option<AcquisitionTranscriptRecord>, StoreError> {
        self.connection
            .query_row(
                "SELECT event_id, transcript_text, content_hash, language, method, model,
                        model_version, transcribed_at
                 FROM nip_acquisition_transcripts WHERE event_id = ?",
                params![event_id],
                |row| {
                    Ok(AcquisitionTranscriptRecord {
                        event_id: row.get(0)?,
                        transcript_text: row.get(1)?,
                        content_hash: row.get(2)?,
                        language: row.get(3)?,
                        method: row.get(4)?,
                        model: row.get(5)?,
                        model_version: row.get(6)?,
                        transcribed_at: row.get(7)?,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// Record a new immutable derivation against an already-retained acquisition item.
    /// The retained event and transcript are read-only; changing their bytes is rejected.
    #[allow(clippy::too_many_arguments)]
    pub fn derive_acquisition_item(
        &mut self,
        batch: &AcquisitionBatch,
        worker_site_id: &str,
        expected_source_id: &str,
        expected_worker_kind: &str,
        expected_worker_locator: &str,
        expected_source_locator: &str,
        received_at: DateTime<Utc>,
    ) -> Result<AcquisitionDerivationResult, StoreError> {
        batch
            .validate()
            .map_err(|_| StoreError::InvalidAcquisitionPayload)?;
        if batch.items.len() != 1 || batch.producer.name != "fina-scraper" {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        let item = &batch.items[0];
        let (expected_source_type, expected_source_kind) = match expected_worker_kind {
            "podcast" => ("podcast", "podcast"),
            "rss" => ("other", "web"),
            "api" | "edgar" => ("other", "other"),
            _ => return Err(StoreError::InvalidAcquisitionPayload),
        };
        if item.source_id.as_str() != expected_source_id
            || item.worker_source_key != worker_site_id
            || expected_worker_locator.trim().is_empty()
            || expected_source_locator.trim().is_empty()
            || (expected_worker_kind == "rss"
                && item.content_kind != AcquisitionContentKind::Article)
            || (expected_worker_kind == "podcast"
                && item.content_kind == AcquisitionContentKind::Article)
            || ((expected_worker_kind == "api" || expected_worker_kind == "edgar")
                && item.content_kind != AcquisitionContentKind::Filing)
            || !item.features.is_empty()
            || batch.completed_at > received_at
            || item.ingested_at > batch.completed_at
            || item.published_at.is_some_and(|value| value > received_at)
            || item.valid_from > received_at
            || item
                .transcript
                .as_ref()
                .is_some_and(|value| value.transcribed_at > batch.completed_at)
        {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        let url =
            url::Url::parse(&item.source_url).map_err(|_| StoreError::InvalidAcquisitionPayload)?;
        if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        if canonical_acquisition_locator(expected_worker_locator)
            != canonical_acquisition_locator(expected_source_locator)
        {
            return Err(StoreError::AcquisitionBindingRejected);
        }
        if !valid_content_sha256(&item.content_hash)
            || normalized_text_sha256(&item.content_text) != item.content_hash
        {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        if let Some(transcript) = &item.transcript {
            if !valid_content_sha256(&transcript.content_hash)
                || normalized_text_sha256(&transcript.transcript_text) != transcript.content_hash
            {
                return Err(StoreError::InvalidAcquisitionPayload);
            }
        }
        let identity = format!(
            "{}\0{}\0{}",
            expected_source_id, worker_site_id, item.worker_item_id
        );
        let expected_event_id = format!("event-{}", &hex_digest(identity.as_bytes())[..32]);
        let output_hash = hex_digest(
            &serde_json::to_vec(&(&item.claims, &item.entities))
                .map_err(StoreError::AcquisitionPayloadSerialization)?,
        );
        let run_payload_hash = derivation_run_payload_hash(
            batch,
            item,
            worker_site_id,
            &expected_event_id,
            expected_source_id,
            &output_hash,
        )?;
        let derivation_id = format!(
            "derivation-{}",
            &hex_digest(
                format!("{worker_site_id}\0{expected_event_id}\0{}", batch.run_id).as_bytes()
            )[..32]
        );

        let transaction = self.connection.transaction()?;
        let authorized: bool = transaction.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM nip_sources s
                LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id
                WHERE s.source_id = ?
                  AND s.source_type = ? AND s.source_kind = ?
                  AND s.rights_status = 'approved' AND COALESCE(o.state, s.state) = 'active'
                  AND COALESCE(o.locator, s.locator) = ?
            )",
            params![
                expected_source_id,
                expected_source_type,
                expected_source_kind,
                expected_source_locator
            ],
            |row| row.get(0),
        )?;
        if !authorized {
            return Err(StoreError::AcquisitionBindingRejected);
        }
        let retained: Option<(String, String, String)> = transaction
            .query_row(
                "SELECT i.event_id, i.worker_content_hash, e.content_text
                 FROM nip_acquisition_items i JOIN nip_events e ON e.event_id = i.event_id
                 WHERE i.worker_site_id = ? AND i.worker_item_id = ? AND i.source_id = ?",
                params![worker_site_id, item.worker_item_id, expected_source_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let (event_id, retained_hash, retained_text) =
            retained.ok_or(StoreError::InvalidAcquisitionPayload)?;
        if event_id != expected_event_id
            || retained_hash != item.content_hash
            || retained_text != item.content_text
        {
            return Err(StoreError::InvalidAcquisitionPayload);
        }
        if let Some(transcript) = &item.transcript {
            let retained_transcript: Option<(String, String)> = transaction
                .query_row(
                    "SELECT transcript_text, content_hash FROM nip_acquisition_transcripts WHERE event_id = ?",
                    params![event_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if retained_transcript.as_ref().is_none_or(|(text, hash)| {
                text != &transcript.transcript_text || hash != &transcript.content_hash
            }) {
                return Err(StoreError::InvalidAcquisitionPayload);
            }
        }
        let existing: Option<(String, String)> = transaction
            .query_row(
                "SELECT output_hash, run_payload_hash FROM nip_derivation_runs WHERE derivation_run_id = ?",
                params![derivation_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((existing_output_hash, existing_run_payload_hash)) = existing {
            if existing_output_hash != output_hash || existing_run_payload_hash != run_payload_hash
            {
                return Err(StoreError::DerivationRunConflict);
            }
            transaction.rollback()?;
            return Ok(AcquisitionDerivationResult {
                event_id,
                derivation_run_id: derivation_id,
                worker_site_id: worker_site_id.to_owned(),
                worker_item_id: item.worker_item_id.clone(),
                replay: true,
            });
        }
        persist_item_derivation(
            &transaction,
            batch,
            item,
            worker_site_id,
            &event_id,
            expected_source_id,
            Utc::now(),
        )?;
        transaction.commit()?;
        Ok(AcquisitionDerivationResult {
            event_id,
            derivation_run_id: derivation_id,
            worker_site_id: worker_site_id.to_owned(),
            worker_item_id: item.worker_item_id.clone(),
            replay: false,
        })
    }

    pub fn list_nip_claim_annotations(
        &self,
        limit: u32,
        offset: u32,
        review_status: Option<&str>,
    ) -> Result<Vec<NipClaimAnnotationRecord>, StoreError> {
        if limit == 0
            || limit > 200
            || review_status.is_some_and(|value| {
                !matches!(
                    value,
                    "pending" | "accepted" | "rejected" | "correction_requested"
                )
            })
        {
            return Err(StoreError::InvalidNipClaimReview);
        }
        let mut statement = self.connection.prepare(
            "SELECT a.claim_id, d.event_id, d.source_id, a.derivation_run_id, a.worker_site_id,
                    a.worker_item_id, a.worker_claim_id, a.subject, a.predicate, a.object,
                    c.claim_text, a.claim_text_origin, a.claim_type, a.polarity, c.review_status,
                    COALESCE((SELECT r.review_status FROM nip_claim_review_history r
                              WHERE r.claim_id = a.claim_id ORDER BY r.known_at DESC, r.review_id DESC LIMIT 1), 'pending'),
                    c.extraction_tier, a.known_at, COALESCE(e.quote, ''), e.payload_kind,
                    e.payload_hash, e.start_offset, e.end_offset
             FROM nip_claim_annotations a
             JOIN nip_derivation_runs d ON d.derivation_run_id = a.derivation_run_id
             JOIN nip_claims c ON c.claim_id = a.claim_id
             LEFT JOIN nip_claim_evidence e ON e.claim_id = a.claim_id
             WHERE (? IS NULL OR COALESCE((SELECT r.review_status FROM nip_claim_review_history r
                      WHERE r.claim_id = a.claim_id ORDER BY r.known_at DESC, r.review_id DESC LIMIT 1), 'pending') = ?)
             ORDER BY a.known_at DESC, a.claim_id LIMIT ? OFFSET ?",
        )?;
        let rows = statement.query_map(
            params![
                review_status,
                review_status,
                i64::from(limit),
                i64::from(offset)
            ],
            |row| {
                let start: Option<i32> = row.get(21)?;
                let end: Option<i32> = row.get(22)?;
                Ok(NipClaimAnnotationRecord {
                    claim_id: row.get(0)?,
                    event_id: row.get(1)?,
                    source_id: row.get(2)?,
                    derivation_run_id: row.get(3)?,
                    worker_site_id: row.get(4)?,
                    worker_item_id: row.get(5)?,
                    worker_claim_id: row.get(6)?,
                    subject: row.get(7)?,
                    predicate: row.get(8)?,
                    object: row.get(9)?,
                    claim_text: row.get(10)?,
                    claim_text_origin: row.get(11)?,
                    claim_type: row.get(12)?,
                    polarity: row.get(13)?,
                    producer_review_status: row.get(14)?,
                    nip_review_status: row.get(15)?,
                    extraction_tier: row.get(16)?,
                    known_at: row.get(17)?,
                    evidence_quote: row.get(18)?,
                    evidence_payload_kind: row.get(19)?,
                    evidence_payload_hash: row.get(20)?,
                    evidence_start_offset: start.and_then(|v| u32::try_from(v).ok()),
                    evidence_end_offset: end.and_then(|v| u32::try_from(v).ok()),
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn review_nip_claim(
        &mut self,
        claim_id: &str,
        review_status: &str,
        reviewer: &str,
        reason: Option<&str>,
    ) -> Result<(), StoreError> {
        if claim_id.trim().is_empty()
            || reviewer.trim().is_empty()
            || !matches!(
                review_status,
                "accepted" | "rejected" | "correction_requested"
            )
            || reason.is_some_and(|value| value.len() > 4096)
        {
            return Err(StoreError::InvalidNipClaimReview);
        }
        let transaction = self.connection.transaction()?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM nip_claims c
                 JOIN nip_claim_annotations a ON a.claim_id = c.claim_id
                 WHERE c.claim_id = ?
             )",
            params![claim_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(StoreError::InvalidNipClaimReview);
        }
        let known_at = Utc::now();
        let review_id = format!(
            "nip-review-{}",
            &hex_digest(
                format!(
                    "{claim_id}\0{review_status}\0{reviewer}\0{}\0{}",
                    reason.unwrap_or(""),
                    known_at.timestamp_nanos_opt().unwrap_or_default()
                )
                .as_bytes()
            )[..32]
        );
        transaction.execute(
            "INSERT INTO nip_claim_review_history (review_id, claim_id, review_status, reviewer, reason, known_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (review_id) DO NOTHING",
            params![review_id, claim_id, review_status, reviewer, reason, known_at],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn list_nip_claim_review_history(
        &self,
        claim_id: &str,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<NipClaimReviewRecord>, StoreError> {
        if claim_id.trim().is_empty() || limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipClaimReview);
        }
        let mut statement = self.connection.prepare(
            "SELECT review_id, claim_id, review_status, reviewer, reason, known_at
             FROM nip_claim_review_history WHERE claim_id = ?
             ORDER BY known_at DESC, review_id DESC LIMIT ? OFFSET ?",
        )?;
        let rows = statement.query_map(
            params![claim_id, i64::from(limit), i64::from(offset)],
            |row| {
                Ok(NipClaimReviewRecord {
                    review_id: row.get(0)?,
                    claim_id: row.get(1)?,
                    review_status: row.get(2)?,
                    reviewer: row.get(3)?,
                    reason: row.get(4)?,
                    known_at: row.get(5)?,
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn add_nip_claim_relation(
        &mut self,
        source_claim_id: &str,
        target_claim_id: &str,
        relation_kind: &str,
        provenance: &str,
        producer: &str,
    ) -> Result<NipClaimRelationRecord, StoreError> {
        if source_claim_id.trim().is_empty()
            || target_claim_id.trim().is_empty()
            || source_claim_id == target_claim_id
            || provenance.trim().is_empty()
            || producer.trim().is_empty()
            || !matches!(
                relation_kind,
                "restates" | "supports" | "contradicts" | "supersedes" | "duplicate_candidate"
            )
        {
            return Err(StoreError::InvalidNipClaimRelation);
        }
        let known_at = Utc::now();
        let relation_id = format!("nip-relation-{}", &hex_digest(format!("{source_claim_id}\0{target_claim_id}\0{relation_kind}\0{provenance}\0{producer}\0{}", known_at.timestamp_nanos_opt().unwrap_or_default()).as_bytes())[..32]);
        self.connection.execute(
            "INSERT INTO nip_claim_relations (relation_id, source_claim_id, target_claim_id, relation_kind, provenance, producer, known_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![relation_id, source_claim_id, target_claim_id, relation_kind, provenance, producer, known_at],
        ).map_err(|error| if error.to_string().contains("Constraint Error") { StoreError::InvalidNipClaimRelation } else { StoreError::Database(error) })?;
        Ok(NipClaimRelationRecord {
            relation_id,
            source_claim_id: source_claim_id.to_owned(),
            target_claim_id: target_claim_id.to_owned(),
            relation_kind: relation_kind.to_owned(),
            provenance: provenance.to_owned(),
            producer: producer.to_owned(),
            known_at,
        })
    }

    pub fn list_nip_claim_relations(
        &self,
        claim_id: &str,
        limit: u32,
    ) -> Result<Vec<NipClaimRelationRecord>, StoreError> {
        if claim_id.trim().is_empty() || limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipClaimRelation);
        }
        let mut statement = self.connection.prepare(
            "SELECT relation_id, source_claim_id, target_claim_id, relation_kind, provenance, producer, known_at
             FROM nip_claim_relations WHERE source_claim_id = ? OR target_claim_id = ?
             ORDER BY known_at DESC, relation_id LIMIT ?",
        )?;
        let rows = statement.query_map(params![claim_id, claim_id, i64::from(limit)], |row| {
            Ok(NipClaimRelationRecord {
                relation_id: row.get(0)?,
                source_claim_id: row.get(1)?,
                target_claim_id: row.get(2)?,
                relation_kind: row.get(3)?,
                provenance: row.get(4)?,
                producer: row.get(5)?,
                known_at: row.get(6)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn list_nip_entity_mentions(
        &self,
        limit: u32,
        unresolved_only: bool,
    ) -> Result<Vec<NipEntityMentionRecord>, StoreError> {
        if limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipEntityResolution);
        }
        let mut statement = self.connection.prepare(
            "SELECT m.mention_id, m.event_id, m.source_id, m.worker_site_id, m.worker_item_id,
                    m.worker_entity_id, m.surface_form, m.producer_entity_type, m.canonical_id_hint,
                    m.ticker_hint,
                    (SELECT r.entity_id FROM nip_entity_resolution_history r WHERE r.mention_id = m.mention_id
                     ORDER BY r.known_at DESC, r.resolution_id DESC LIMIT 1),
                    COALESCE((SELECT r.decision_kind FROM nip_entity_resolution_history r WHERE r.mention_id = m.mention_id
                     ORDER BY r.known_at DESC, r.resolution_id DESC LIMIT 1), 'unresolved'), m.known_at
             FROM nip_entity_mentions m
             WHERE (? = false OR (
                     COALESCE((SELECT r.decision_kind FROM nip_entity_resolution_history r WHERE r.mention_id = m.mention_id
                         ORDER BY r.known_at DESC, r.resolution_id DESC LIMIT 1), 'unresolved') = 'unresolved'
                     AND m.mention_id = (
                         SELECT candidate.mention_id FROM nip_entity_mentions candidate
                         WHERE candidate.event_id = m.event_id
                           AND lower(trim(candidate.surface_form)) = lower(trim(m.surface_form))
                         ORDER BY candidate.known_at, candidate.mention_id LIMIT 1
                     )
                     AND NOT EXISTS (
                         SELECT 1 FROM nip_entity_mentions duplicate
                         WHERE duplicate.event_id = m.event_id
                           AND lower(trim(duplicate.surface_form)) = lower(trim(m.surface_form))
                           AND EXISTS (SELECT 1 FROM nip_entity_resolution_history reviewed
                                       WHERE reviewed.mention_id = duplicate.mention_id)
                     )
                 ))
             ORDER BY m.known_at DESC, m.mention_id LIMIT ?",
        )?;
        let rows = statement.query_map(params![unresolved_only, i64::from(limit)], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, DateTime<Utc>>(12)?,
            ))
        })?;
        let mut mentions = Vec::new();
        for row in rows {
            let (
                mention_id,
                event_id,
                source_id,
                worker_site_id,
                worker_item_id,
                worker_entity_id,
                surface_form,
                producer_entity_type,
                canonical_id_hint,
                ticker_hint,
                resolved_entity_id,
                decision,
                known_at,
            ) = row?;
            let mut evidence_statement = self.connection.prepare(
                "SELECT payload_kind, payload_hash, quote, start_offset, end_offset FROM nip_entity_mention_evidence
                 WHERE mention_id = ? ORDER BY evidence_ordinal",
            )?;
            let evidence_rows = evidence_statement.query_map(params![mention_id], |row| {
                let start: i32 = row.get(3)?;
                let end: i32 = row.get(4)?;
                Ok(NipEntityMentionEvidenceRecord {
                    payload_kind: row.get(0)?,
                    payload_hash: row.get(1)?,
                    quote: row.get(2)?,
                    start_offset: u32::try_from(start).unwrap_or_default(),
                    end_offset: u32::try_from(end).unwrap_or_default(),
                })
            })?;
            let evidence = evidence_rows.collect::<Result<Vec<_>, _>>()?;
            let resolution_status = match decision.as_str() {
                "resolve" => "resolved",
                "reject" => "rejected",
                _ => "unresolved",
            }
            .to_owned();
            let model_provenance = self.connection.query_row(
                "SELECT provider_kind, provider_id, model, reasoning_effort, prompt_version, confidence_millis
                 FROM nip_entity_mention_model_provenance WHERE mention_id = ?",
                params![mention_id],
                |row| Ok(NipEntityMentionModelProvenance {
                    provider_kind: row.get(0)?,
                    provider_id: row.get(1)?,
                    model: row.get(2)?,
                    reasoning_effort: row.get(3)?,
                    prompt_version: row.get(4)?,
                    confidence_millis: row.get::<_, i32>(5)?.clamp(0, 1000) as u16,
                }),
            ).optional()?;
            mentions.push(NipEntityMentionRecord {
                mention_id,
                event_id,
                source_id,
                worker_site_id,
                worker_item_id,
                worker_entity_id,
                surface_form,
                producer_entity_type,
                canonical_id_hint,
                ticker_hint,
                resolved_entity_id: if resolution_status == "resolved" {
                    resolved_entity_id
                } else {
                    None
                },
                resolution_status,
                known_at,
                evidence,
                model_provenance,
            });
        }
        Ok(mentions)
    }

    pub fn list_nip_entities(&self, limit: u32) -> Result<Vec<NipEntityRecord>, StoreError> {
        if limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipEntityResolution);
        }
        let mut statement = self.connection.prepare("SELECT entity_id, entity_kind, display_name, created_by, created_at FROM nip_entities ORDER BY created_at, entity_id LIMIT ?")?;
        let rows = statement.query_map(params![i64::from(limit)], |row| {
            Ok(NipEntityRecord {
                entity_id: row.get(0)?,
                entity_kind: row.get(1)?,
                display_name: row.get(2)?,
                created_by: row.get(3)?,
                created_at: row.get(4)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn list_nip_entity_instruments(
        &self,
        entity_id: Option<&str>,
        as_of: Option<DateTime<Utc>>,
        include_history: bool,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<NipEntityInstrumentRecord>, StoreError> {
        if entity_id.is_some_and(|value| value.trim().is_empty()) || limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipEntityInstrumentMapping);
        }
        let snapshot = as_of.unwrap_or_else(Utc::now);
        let query = if include_history {
            "SELECT mapping_id, COALESCE(mapping_lineage_id, mapping_id), COALESCE(revision, 1), entity_id,
                    tradeac_instrument_id, symbol, venue, COALESCE(market, ''), COALESCE(asset_class, ''),
                    COALESCE(instrument_type, ''), review_status, valid_from, valid_to, known_at,
                    supersedes_mapping_id, reviewer, reason, COALESCE(evidence_json, '[]'), COALESCE(mapping_hash, '')
             FROM nip_entity_instruments WHERE (? IS NULL OR entity_id = ?) AND known_at <= ?
             ORDER BY known_at DESC, mapping_lineage_id, revision DESC, mapping_id LIMIT ? OFFSET ?"
        } else {
            "SELECT mapping_id, COALESCE(mapping_lineage_id, mapping_id), COALESCE(revision, 1), entity_id,
                    tradeac_instrument_id, symbol, venue, COALESCE(market, ''), COALESCE(asset_class, ''),
                    COALESCE(instrument_type, ''), review_status, valid_from, valid_to, known_at,
                    supersedes_mapping_id, reviewer, reason, COALESCE(evidence_json, '[]'), COALESCE(mapping_hash, '')
             FROM nip_entity_instruments WHERE (? IS NULL OR entity_id = ?) AND known_at <= ?
               AND revision = (SELECT MAX(previous.revision) FROM nip_entity_instruments previous
                               WHERE previous.mapping_lineage_id = nip_entity_instruments.mapping_lineage_id
                                 AND previous.known_at <= ?)
             ORDER BY known_at DESC, mapping_lineage_id, revision DESC, mapping_id LIMIT ? OFFSET ?"
        };
        let mut statement = self.connection.prepare(query)?;
        let rows = if include_history {
            statement.query_map(
                params![
                    entity_id,
                    entity_id,
                    snapshot,
                    i64::from(limit),
                    i64::from(offset)
                ],
                mapping_row,
            )
        } else {
            statement.query_map(
                params![
                    entity_id,
                    entity_id,
                    snapshot,
                    snapshot,
                    i64::from(limit),
                    i64::from(offset)
                ],
                mapping_row,
            )
        }?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
            .map(|records| {
                records
                    .into_iter()
                    .map(|record| mapping_with_eligibility(record, snapshot))
                    .collect()
            })
    }

    /// Validate the PIT inputs for the NIP-native equity export before any
    /// feature rows or files are materialized. The TAC calendar and symbol
    /// master remain caller-owned boundaries; this method never guesses them.
    pub fn plan_nip_equity_feature_export(
        &self,
        request: &NipEquityExportPlanRequest,
    ) -> Result<NipEquityExportPlan, StoreError> {
        let market = request.market.trim().to_ascii_uppercase();
        if market != "US"
            || request.symbols.is_empty()
            || request.symbols.len() > 200
            || request.start > request.end
            || request.trading_days.is_empty()
            || request
                .trading_days
                .windows(2)
                .any(|days| days[0] >= days[1])
            || request
                .trading_days
                .iter()
                .any(|day| *day < request.start || *day > request.end)
            || request
                .trading_days
                .iter()
                .any(|day| matches!(day.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun))
            || request.symbols.iter().any(|symbol| {
                let normalized = symbol.trim().to_ascii_uppercase();
                normalized.is_empty()
                    || normalized.len() > 20
                    || !normalized.chars().all(|character| {
                        character.is_ascii_alphanumeric() || character == '.' || character == '-'
                    })
            })
        {
            return Err(StoreError::InvalidNipEquityExport);
        }
        let records = self.list_nip_entity_instruments(None, Some(request.as_of), false, 200, 0)?;
        let mut mappings = Vec::new();
        let mut skipped_symbols = Vec::new();
        let mut diagnostics = vec![
            "feature rows are not written by the planning call".to_owned(),
            "the next export step must compute per-day snapshots at 09:00 America/New_York and attach them to the prior trading day at 16:00".to_owned(),
        ];
        for symbol_raw in &request.symbols {
            let symbol = symbol_raw.trim().to_ascii_uppercase();
            let matches: Vec<_> = records
                .iter()
                .filter(|record| {
                    record.symbol == symbol
                        && record.market == market
                        && record.review_status == "accepted"
                        && record.eligibility == "eligible"
                })
                .collect();
            if matches.is_empty() {
                skipped_symbols.push(symbol);
                continue;
            }
            for record in matches {
                mappings.push(NipEquityExportPlanMapping {
                    symbol: record.symbol.clone(),
                    entity_id: record.entity_id.clone(),
                    mapping_id: record.mapping_id.clone(),
                    mapping_lineage_id: record.mapping_lineage_id.clone(),
                    revision: record.revision,
                    mapping_hash: record.mapping_hash.clone(),
                });
            }
        }
        if mappings.is_empty() {
            diagnostics.push(
                "no accepted point-in-time mapping is available; export must fail closed"
                    .to_owned(),
            );
        }
        Ok(NipEquityExportPlan {
            schema: "nip-v1".to_owned(),
            feature_family: "nip".to_owned(),
            market,
            timeframe: "1d".to_owned(),
            window: "24h".to_owned(),
            as_of: request.as_of,
            reconstruction: request.reconstruction,
            start: request.start,
            end: request.end,
            trading_days: request.trading_days.clone(),
            planned_rows: (mappings.len() * request.trading_days.len()) as u32,
            mappings,
            skipped_symbols,
            diagnostics,
        })
    }

    /// Materialize the planned NIP rows into NIP-owned staging only. The
    /// caller supplies the trading calendar; this method never opens a TAC
    /// path and never writes `family=narr` or the TAC lake.
    pub fn export_nip_equity_features(
        &mut self,
        request: &NipEquityExportPlanRequest,
        staging_root: impl AsRef<Path>,
    ) -> Result<NipEquityExportResult, StoreError> {
        let plan = self.plan_nip_equity_feature_export(request)?;
        if plan.mappings.is_empty() {
            return Err(StoreError::InvalidNipEquityExport);
        }
        let staging_root = staging_root.as_ref();
        if staging_root.as_os_str().is_empty() {
            return Err(StoreError::InvalidSnapshotPath);
        }
        let mapping_snapshot_hash = hex_digest(
            &serde_json::to_vec(&plan.mappings)
                .map_err(StoreError::AcquisitionPayloadSerialization)?,
        );
        let export_key = hex_digest(
            &serde_json::to_vec(&(request, &mapping_snapshot_hash))
                .map_err(StoreError::AcquisitionPayloadSerialization)?,
        );
        let export_base = staging_root.join("_exports").join("nip-features");
        let final_dir = export_base.join(format!("export-{}", &export_key[..24]));
        let manifest_path = final_dir.join("manifest.json");
        if manifest_path.exists() {
            let manifest: NipEquityExportManifest =
                serde_json::from_slice(&fs::read(&manifest_path).map_err(StoreError::SnapshotIo)?)?;
            return Ok(NipEquityExportResult {
                manifest_path: manifest_path.to_string_lossy().into_owned(),
                manifest_sha256: file_sha256(&manifest_path)?,
                export_dir: final_dir.to_string_lossy().into_owned(),
                manifest,
            });
        }
        fs::create_dir_all(&export_base).map_err(StoreError::SnapshotIo)?;
        let staging = export_base.join(format!(".staging-{}", &export_key[..24]));
        if staging.exists() {
            fs::remove_dir_all(&staging).map_err(StoreError::SnapshotIo)?;
        }
        fs::create_dir_all(&staging).map_err(StoreError::SnapshotIo)?;
        let result = (|| {
            let mut files = Vec::new();
            let mut diagnostics = plan.diagnostics.clone();
            let mut definition_hashes = HashSet::new();
            let mut rows_total = 0u32;
            let mut mappings_by_symbol: HashMap<String, Vec<&NipEquityExportPlanMapping>> =
                HashMap::new();
            for mapping in &plan.mappings {
                mappings_by_symbol
                    .entry(mapping.symbol.clone())
                    .or_default()
                    .push(mapping);
            }
            for (symbol, mappings) in mappings_by_symbol {
                let mut rows = Vec::new();
                let mut snapshots = Vec::new();
                for trading_day in &plan.trading_days {
                    let snapshot_at = new_york_wall_clock_utc(*trading_day, 9)?;
                    if snapshot_at > plan.as_of {
                        diagnostics.push(format!(
                            "{symbol}: snapshot {snapshot_at} is after as_of and was skipped"
                        ));
                        continue;
                    }
                    let previous_day = plan
                        .trading_days
                        .iter()
                        .rev()
                        .find(|candidate| **candidate < *trading_day)
                        .copied();
                    let Some(previous_day) = previous_day else {
                        diagnostics.push(format!(
                            "{symbol}: no prior trading day for {trading_day}; row skipped"
                        ));
                        continue;
                    };
                    let attachment = new_york_wall_clock_utc(previous_day, 16)?;
                    let window_start = snapshot_at - chrono::Duration::hours(24);
                    let mut totals = [0i64; 5];
                    let mut all_available = true;
                    let mut observed = false;
                    let mut row_definition_hash = None;
                    for mapping in &mappings {
                        let snapshot = self.compute_nip_feature_snapshot(
                            &mapping.entity_id,
                            window_start,
                            snapshot_at,
                            snapshot_at,
                        )?;
                        definition_hashes.insert(snapshot.definition_set_hash.clone());
                        row_definition_hash = Some(snapshot.definition_set_hash.clone());
                        for (index, key) in [
                            "nip.claim_observation_count",
                            "nip.distinct_source_count",
                            "nip.positive_claim_count",
                            "nip.neutral_claim_count",
                            "nip.negative_claim_count",
                        ]
                        .iter()
                        .enumerate()
                        {
                            let feature = snapshot
                                .features
                                .iter()
                                .find(|feature| feature.feature_key == *key);
                            if feature.and_then(|feature| feature.value_numeric).is_none() {
                                all_available = false;
                            } else {
                                totals[index] += feature
                                    .and_then(|feature| feature.value_numeric)
                                    .unwrap_or_default()
                                    as i64;
                                observed = true;
                            }
                        }
                    }
                    rows.push(NipEquityFeatureRow {
                        t: attachment,
                        nip_claim_observation_count_24h: all_available.then_some(totals[0]),
                        nip_distinct_source_count_24h: all_available.then_some(totals[1]),
                        nip_positive_claim_count_24h: all_available.then_some(totals[2]),
                        nip_neutral_claim_count_24h: all_available.then_some(totals[3]),
                        nip_negative_claim_count_24h: all_available.then_some(totals[4]),
                        nip_observation_coverage_24h: Some(if observed { 1 } else { 0 }),
                    });
                    snapshots.push(serde_json::json!({
                        "trading_day": trading_day.to_string(),
                        "snapshot_at": snapshot_at.to_rfc3339(),
                        "t": attachment.to_rfc3339(),
                        "definition_set_hash": row_definition_hash,
                    }));
                }
                if rows.is_empty() {
                    diagnostics.push(format!(
                        "{symbol}: no rows were eligible at the requested as_of"
                    ));
                    continue;
                }
                self.connection.execute(
                    "CREATE OR REPLACE TEMP TABLE nip_equity_export_rows (t TIMESTAMP, nip_claim_observation_count_24h BIGINT, nip_distinct_source_count_24h BIGINT, nip_positive_claim_count_24h BIGINT, nip_neutral_claim_count_24h BIGINT, nip_negative_claim_count_24h BIGINT, nip_observation_coverage_24h TINYINT)",
                    [],
                )?;
                for row in &rows {
                    self.connection.execute(
                        "INSERT INTO nip_equity_export_rows VALUES (?, ?, ?, ?, ?, ?, ?)",
                        params![
                            row.t,
                            row.nip_claim_observation_count_24h,
                            row.nip_distinct_source_count_24h,
                            row.nip_positive_claim_count_24h,
                            row.nip_neutral_claim_count_24h,
                            row.nip_negative_claim_count_24h,
                            row.nip_observation_coverage_24h,
                        ],
                    )?;
                }
                let relative = format!(
                    "features/market={}/timeframe=1d/family=nip/symbol={symbol}.parquet",
                    plan.market
                );
                let output = staging.join(&relative);
                if let Some(parent) = output.parent() {
                    fs::create_dir_all(parent).map_err(StoreError::SnapshotIo)?;
                }
                self.connection.execute(
                    &format!(
                        "COPY nip_equity_export_rows TO {} (FORMAT PARQUET, COMPRESSION ZSTD)",
                        sql_string_literal(&output)
                    ),
                    [],
                )?;
                let mapping_revision_ids = mappings
                    .iter()
                    .map(|mapping| mapping.mapping_id.clone())
                    .collect::<Vec<_>>();
                files.push(NipEquityExportFile {
                    symbol: symbol.clone(),
                    path: relative,
                    rows: rows.len() as u32,
                    columns: vec![
                        "t".into(),
                        "nip_claim_observation_count_24h".into(),
                        "nip_distinct_source_count_24h".into(),
                        "nip_positive_claim_count_24h".into(),
                        "nip_neutral_claim_count_24h".into(),
                        "nip_negative_claim_count_24h".into(),
                        "nip_observation_coverage_24h".into(),
                    ],
                    sha256: file_sha256(&output)?,
                    snapshots,
                    mapping_revision_ids,
                });
                rows_total += rows.len() as u32;
            }
            if files.is_empty() {
                return Err(StoreError::InvalidNipEquityExport);
            }
            let mut definition_hashes = definition_hashes.into_iter().collect::<Vec<_>>();
            definition_hashes.sort();
            let manifest = NipEquityExportManifest {
                manifest_version: 1,
                schema: plan.schema,
                feature_family: plan.feature_family,
                as_of: plan.as_of,
                market: plan.market,
                timeframe: plan.timeframe,
                window: plan.window,
                snapshot_convention: "t_minus_1".into(),
                snapshot_time: "09:00 America/New_York".into(),
                attachment: "16:00 America/New_York on previous trading day".into(),
                reconstruction: plan.reconstruction,
                definition_set_hash: hex_digest(definition_hashes.join("\0").as_bytes()),
                mapping_snapshot_hash,
                symbols: request
                    .symbols
                    .iter()
                    .map(|symbol| symbol.trim().to_ascii_uppercase())
                    .collect(),
                files,
                skipped_symbols: plan.skipped_symbols,
                rows_total,
                diagnostics,
            };
            let manifest_path = staging.join("manifest.json");
            fs::write(&manifest_path, serde_json::to_vec_pretty(&manifest)?)
                .map_err(StoreError::SnapshotIo)?;
            fs::rename(&staging, &final_dir).map_err(StoreError::SnapshotIo)?;
            Ok(NipEquityExportResult {
                manifest_path: final_dir
                    .join("manifest.json")
                    .to_string_lossy()
                    .into_owned(),
                manifest_sha256: file_sha256(&final_dir.join("manifest.json"))?,
                export_dir: final_dir.to_string_lossy().into_owned(),
                manifest,
            })
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&staging);
        }
        result
    }

    pub fn record_nip_entity_instrument_decision(
        &mut self,
        draft: &NipEntityInstrumentDraft,
        symbol_master: &NipSymbolMasterBoundary,
    ) -> Result<NipEntityInstrumentRecord, StoreError> {
        self.record_nip_entity_instrument_decision_at(draft, symbol_master, Utc::now())
    }
    pub fn record_nip_entity_instrument_decision_at(
        &mut self,
        draft: &NipEntityInstrumentDraft,
        symbol_master: &NipSymbolMasterBoundary,
        known_at: DateTime<Utc>,
    ) -> Result<NipEntityInstrumentRecord, StoreError> {
        let nonempty = |value: &str| !value.trim().is_empty();
        let symbol = draft.symbol.trim().to_ascii_uppercase();
        let master_symbol = symbol_master.symbol.trim().to_ascii_uppercase();
        let supported_asset = matches!(draft.asset_class.as_str(), "equity" | "us_equity" | "etf");
        if !nonempty(&draft.mapping_lineage_id)
            || draft.revision == 0
            || !nonempty(&draft.entity_id)
            || !nonempty(&draft.tradeac_instrument_id)
            || !nonempty(&symbol)
            || !nonempty(&draft.venue)
            || !nonempty(&draft.market)
            || !nonempty(&draft.asset_class)
            || !nonempty(&draft.instrument_type)
            || !matches!(
                draft.review_status.as_str(),
                "pending" | "accepted" | "rejected"
            )
            || !nonempty(&draft.reviewer)
            || !nonempty(&draft.reason)
            || draft
                .valid_to
                .zip(draft.valid_from)
                .is_some_and(|(to, from)| to <= from)
            || symbol != master_symbol
            || draft.market != symbol_master.market
            || draft.venue != symbol_master.exchange
            || draft.asset_class != symbol_master.asset_class
            || draft.instrument_type != symbol_master.instrument_type
            || !symbol_master.tradable
            || !matches!(
                symbol_master.status.as_str(),
                "active" | "listed" | "tradable"
            )
            || !supported_asset
            || draft.evidence_refs.iter().any(|value| !nonempty(value))
        {
            return Err(StoreError::InvalidNipEntityInstrumentMapping);
        }
        let transaction = self.connection.transaction()?;
        let entity_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_entities WHERE entity_id = ?)",
            params![draft.entity_id],
            |row| row.get(0),
        )?;
        if !entity_exists {
            return Err(StoreError::InvalidNipEntityInstrumentMapping);
        }
        let previous: Option<(String, i32)> = transaction.query_row(
            "SELECT mapping_id, revision FROM nip_entity_instruments WHERE COALESCE(mapping_lineage_id, mapping_id) = ? AND revision = ?",
            params![draft.mapping_lineage_id, i64::from(draft.revision.saturating_sub(1))],
            |row| Ok((row.get(0)?, row.get(1)?))).optional()?;
        if draft.revision == 1 {
            if draft.supersedes_mapping_id.is_some() {
                return Err(StoreError::InvalidNipEntityInstrumentMapping);
            }
        } else if previous
            .as_ref()
            .is_none_or(|row| draft.supersedes_mapping_id.as_deref() != Some(row.0.as_str()))
        {
            return Err(StoreError::InvalidNipEntityInstrumentMapping);
        }
        let mapping_hash = mapping_hash(draft, &symbol);
        if let Some((mapping_id, existing_hash)) = transaction.query_row(
            "SELECT mapping_id, COALESCE(mapping_hash, '') FROM nip_entity_instruments WHERE COALESCE(mapping_lineage_id, mapping_id) = ? AND revision = ?",
            params![draft.mapping_lineage_id, i64::from(draft.revision)],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).optional()? {
            if existing_hash == mapping_hash {
                let record = transaction.query_row(MAPPING_SELECT, params![mapping_id], mapping_row)?;
                transaction.commit()?;
                return Ok(mapping_with_eligibility(record, known_at));
            }
            return Err(StoreError::InvalidNipEntityInstrumentMapping);
        }
        if draft.review_status == "accepted" {
            let conflict: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM nip_entity_instruments existing WHERE existing.entity_id = ?
                 AND existing.review_status = 'accepted' AND COALESCE(existing.mapping_lineage_id, existing.mapping_id) <> ?
                 AND COALESCE(existing.valid_from, TIMESTAMP '1970-01-01') < COALESCE(?, TIMESTAMP '9999-12-31')
                 AND COALESCE(?, TIMESTAMP '9999-12-31') > COALESCE(existing.valid_from, TIMESTAMP '1970-01-01')
                 AND existing.known_at <= ?)",
                params![draft.entity_id, draft.mapping_lineage_id, draft.valid_to, draft.valid_from, known_at], |row| row.get(0))?;
            if conflict {
                return Err(StoreError::InvalidNipEntityInstrumentMapping);
            }
        }
        let mapping_id = format!("nip-instrument-mapping-{}", &mapping_hash[7..39]);
        let evidence_json = serde_json::to_string(&draft.evidence_refs)
            .map_err(StoreError::AcquisitionPayloadSerialization)?;
        transaction.execute(
            "INSERT INTO nip_entity_instruments (mapping_id, mapping_lineage_id, revision, entity_id, tradeac_instrument_id, symbol, venue, market, asset_class, instrument_type, review_status, valid_from, valid_to, known_at, supersedes_mapping_id, reviewer, reason, evidence_json, mapping_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![mapping_id, draft.mapping_lineage_id, i64::from(draft.revision), draft.entity_id, draft.tradeac_instrument_id, symbol, draft.venue, draft.market, draft.asset_class, draft.instrument_type, draft.review_status, draft.valid_from, draft.valid_to, known_at, draft.supersedes_mapping_id, draft.reviewer, draft.reason, evidence_json, mapping_hash])?;
        transaction.commit()?;
        let record = NipEntityInstrumentRecord {
            mapping_id,
            mapping_lineage_id: draft.mapping_lineage_id.clone(),
            revision: draft.revision,
            entity_id: draft.entity_id.clone(),
            tradeac_instrument_id: draft.tradeac_instrument_id.clone(),
            symbol,
            venue: draft.venue.clone(),
            market: draft.market.clone(),
            asset_class: draft.asset_class.clone(),
            instrument_type: draft.instrument_type.clone(),
            review_status: draft.review_status.clone(),
            valid_from: draft.valid_from,
            valid_to: draft.valid_to,
            known_at,
            supersedes_mapping_id: draft.supersedes_mapping_id.clone(),
            reviewer: draft.reviewer.clone(),
            reason: draft.reason.clone(),
            evidence_refs: draft.evidence_refs.clone(),
            mapping_hash,
            eligibility: if draft.review_status == "accepted" {
                "eligible".into()
            } else {
                "blocked".into()
            },
            blocking_reasons: if draft.review_status == "accepted" {
                Vec::new()
            } else {
                vec![format!("review_status:{}", draft.review_status)]
            },
        };
        Ok(record)
    }

    pub fn review_entity_mention(
        &mut self,
        mention_id: &str,
        entity_id: Option<&str>,
        entity_kind: Option<&str>,
        display_name: Option<&str>,
        decision_kind: &str,
        reviewer: &str,
        reason: &str,
    ) -> Result<Option<NipEntityRecord>, StoreError> {
        if mention_id.trim().is_empty()
            || reviewer.trim().is_empty()
            || reason.trim().is_empty()
            || !matches!(decision_kind, "resolve" | "reject")
            || (decision_kind == "resolve"
                && entity_id.is_none()
                && (entity_kind.is_none() || display_name.is_none_or(|v| v.trim().is_empty())))
            || (decision_kind == "reject" && entity_id.is_some())
            || entity_kind.is_some_and(|kind| {
                !matches!(
                    kind,
                    "company" | "security" | "person" | "product" | "theme" | "index" | "other"
                )
            })
        {
            return Err(StoreError::InvalidNipEntityResolution);
        }
        let transaction = self.connection.transaction()?;
        let mention_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_entity_mentions WHERE mention_id = ?)",
            params![mention_id],
            |row| row.get(0),
        )?;
        if !mention_exists {
            return Err(StoreError::InvalidNipEntityResolution);
        }
        let known_at = Utc::now();
        let mut created = None;
        let resolved_id = if decision_kind == "resolve" {
            if let Some(entity_id) = entity_id {
                let entity: Option<NipEntityRecord> = transaction.query_row(
                    "SELECT entity_id, entity_kind, display_name, created_by, created_at FROM nip_entities WHERE entity_id = ?",
                    params![entity_id], |row| Ok(NipEntityRecord { entity_id: row.get(0)?, entity_kind: row.get(1)?, display_name: row.get(2)?, created_by: row.get(3)?, created_at: row.get(4)? }),
                ).optional()?;
                if entity.is_none() {
                    return Err(StoreError::InvalidNipEntityResolution);
                }
                Some(entity_id.to_owned())
            } else {
                let id = format!(
                    "nip-entity-{}",
                    &hex_digest(
                        format!(
                            "{mention_id}\0{}\0{}\0{reviewer}\0{}",
                            entity_kind.unwrap(),
                            display_name.unwrap().trim(),
                            known_at.timestamp_nanos_opt().unwrap_or_default()
                        )
                        .as_bytes()
                    )[..32]
                );
                let entity = NipEntityRecord {
                    entity_id: id.clone(),
                    entity_kind: entity_kind.unwrap().to_owned(),
                    display_name: display_name.unwrap().trim().to_owned(),
                    created_by: reviewer.to_owned(),
                    created_at: known_at,
                };
                transaction.execute("INSERT INTO nip_entities (entity_id, entity_kind, display_name, created_by, created_at) VALUES (?, ?, ?, ?, ?)", params![entity.entity_id, entity.entity_kind, entity.display_name, entity.created_by, entity.created_at])?;
                created = Some(entity);
                Some(id)
            }
        } else {
            None
        };
        let mut mention_ids = vec![mention_id.to_owned()];
        {
            let mut duplicate_statement = transaction.prepare(
                "SELECT duplicate.mention_id
                 FROM nip_entity_mentions selected
                 JOIN nip_entity_mentions duplicate
                   ON duplicate.event_id = selected.event_id
                  AND lower(trim(duplicate.surface_form)) = lower(trim(selected.surface_form))
                 WHERE selected.mention_id = ? AND duplicate.mention_id <> selected.mention_id
                   AND NOT EXISTS (
                       SELECT 1 FROM nip_entity_resolution_history prior
                       WHERE prior.mention_id = duplicate.mention_id
                   )
                 ORDER BY duplicate.mention_id",
            )?;
            let duplicate_rows = duplicate_statement
                .query_map(params![mention_id], |row| row.get::<_, String>(0))?;
            mention_ids.extend(duplicate_rows.collect::<Result<Vec<_>, _>>()?);
        }
        for reviewed_mention_id in mention_ids {
            let resolution_id = format!(
                "nip-resolution-{}",
                &hex_digest(
                    format!(
                        "{reviewed_mention_id}\0{}\0{}\0{}\0{}\0{}",
                        resolved_id.as_deref().unwrap_or(""),
                        decision_kind,
                        reviewer,
                        reason,
                        known_at.timestamp_nanos_opt().unwrap_or_default()
                    )
                    .as_bytes()
                )[..32]
            );
            transaction.execute(
                "INSERT INTO nip_entity_resolution_history
                    (resolution_id, mention_id, entity_id, decision_kind, reviewer, reason, known_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (resolution_id) DO NOTHING",
                params![resolution_id, reviewed_mention_id, resolved_id, decision_kind, reviewer, reason, known_at],
            )?;
        }
        transaction.commit()?;
        Ok(created)
    }

    pub fn list_nip_entity_resolution_history(
        &self,
        mention_id: &str,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<NipEntityResolutionRecord>, StoreError> {
        if mention_id.trim().is_empty() || limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipEntityResolution);
        }
        let mut statement = self.connection.prepare(
            "SELECT resolution_id, mention_id, entity_id, decision_kind, reviewer, reason, known_at
             FROM nip_entity_resolution_history WHERE mention_id = ?
             ORDER BY known_at DESC, resolution_id DESC LIMIT ? OFFSET ?",
        )?;
        let rows = statement.query_map(
            params![mention_id, i64::from(limit), i64::from(offset)],
            |row| {
                Ok(NipEntityResolutionRecord {
                    resolution_id: row.get(0)?,
                    mention_id: row.get(1)?,
                    entity_id: row.get(2)?,
                    decision_kind: row.get(3)?,
                    reviewer: row.get(4)?,
                    reason: row.get(5)?,
                    known_at: row.get(6)?,
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn list_nip_claim_entity_links(
        &self,
        claim_id: Option<&str>,
        mention_id: Option<&str>,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<NipClaimEntityLinkRecord>, StoreError> {
        if claim_id.is_some() == mention_id.is_some()
            || claim_id.is_some_and(|value| value.trim().is_empty())
            || mention_id.is_some_and(|value| value.trim().is_empty())
            || limit == 0
            || limit > 200
        {
            return Err(StoreError::InvalidNipClaimRelation);
        }
        let mut statement = self.connection.prepare(
            "SELECT claim_id, mention_id, role, derivation_run_id, known_at
             FROM nip_claim_entity_links
             WHERE (? IS NULL OR claim_id = ?) AND (? IS NULL OR mention_id = ?)
             ORDER BY known_at DESC, claim_id, mention_id, role LIMIT ? OFFSET ?",
        )?;
        let rows = statement.query_map(
            params![
                claim_id,
                claim_id,
                mention_id,
                mention_id,
                i64::from(limit),
                i64::from(offset)
            ],
            |row| {
                Ok(NipClaimEntityLinkRecord {
                    claim_id: row.get(0)?,
                    mention_id: row.get(1)?,
                    role: row.get(2)?,
                    derivation_run_id: row.get(3)?,
                    known_at: row.get(4)?,
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    /// Build or reuse a deterministic as-of snapshot. Only NIP-accepted claims
    /// linked through a resolution decision known by `as_of` are eligible.
    pub fn compute_nip_feature_snapshot(
        &mut self,
        entity_id: &str,
        window_start: DateTime<Utc>,
        window_end: DateTime<Utc>,
        as_of: DateTime<Utc>,
    ) -> Result<NipFeatureSnapshotRecord, StoreError> {
        if entity_id.trim().is_empty() || window_end <= window_start {
            return Err(StoreError::InvalidNipFeatureRequest);
        }
        let transaction = self.connection.transaction()?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_entities WHERE entity_id = ?)",
            params![entity_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(StoreError::InvalidNipFeatureRequest);
        }
        let mut statement = transaction.prepare(
            "SELECT DISTINCT a.claim_id, d.source_id, d.event_id, a.subject, a.predicate, a.object,
                    a.polarity, a.availability
             FROM nip_claim_annotations a
             JOIN nip_derivation_runs d ON d.derivation_run_id = a.derivation_run_id
             WHERE a.known_at <= ? AND a.valid_from < ? AND (a.valid_to IS NULL OR a.valid_to > ?)
               AND COALESCE((SELECT r.review_status FROM nip_claim_review_history r
                    WHERE r.claim_id = a.claim_id AND r.known_at <= ?
                    ORDER BY r.known_at DESC, r.review_id DESC LIMIT 1), 'pending') = 'accepted'
               AND EXISTS (
                    SELECT 1 FROM nip_claim_entity_links l
                    JOIN nip_entity_resolution_history resolution ON resolution.mention_id = l.mention_id
                    WHERE l.claim_id = a.claim_id AND l.known_at <= ? AND resolution.entity_id = ?
                      AND resolution.decision_kind = 'resolve' AND resolution.known_at <= ?
                      AND resolution.known_at = (SELECT MAX(r2.known_at) FROM nip_entity_resolution_history r2
                          WHERE r2.mention_id = l.mention_id AND r2.known_at <= ?)
                      AND resolution.resolution_id = (SELECT r3.resolution_id FROM nip_entity_resolution_history r3
                          WHERE r3.mention_id = l.mention_id AND r3.known_at <= ?
                          ORDER BY r3.known_at DESC, r3.resolution_id DESC LIMIT 1)
               )
               AND a.known_at <= ?
             ORDER BY d.source_id, d.event_id, a.subject, a.predicate, a.object, a.claim_id",
        )?;
        let rows = statement.query_map(
            params![
                as_of,
                window_end,
                window_start,
                as_of,
                as_of,
                entity_id,
                as_of,
                as_of,
                as_of,
                as_of
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )?;
        let mut facts = rows.collect::<Result<Vec<_>, _>>()?;
        facts.sort();
        let input_hash = hex_digest(
            &serde_json::to_vec(&facts).map_err(StoreError::AcquisitionPayloadSerialization)?,
        );
        let observations: std::collections::BTreeSet<_> = facts
            .iter()
            .map(|(_, source, event, subject, predicate, object, _, _)| {
                (
                    source.clone(),
                    event.clone(),
                    format!(
                        "{}\0{}\0{}",
                        normalize_feature_fact_field(subject),
                        normalize_feature_fact_field(predicate),
                        normalize_feature_fact_field(object)
                    ),
                )
            })
            .collect();
        let sources: std::collections::BTreeSet<_> = facts
            .iter()
            .map(|(_, source, _, _, _, _, _, _)| source.clone())
            .collect();
        let polarity_count = |polarity: &str| -> usize {
            facts
                .iter()
                .filter(|fact| fact.6.as_deref() == Some(polarity))
                .map(
                    |(_, source, event, subject, predicate, object, polarity, _)| {
                        (
                            source.clone(),
                            event.clone(),
                            format!(
                                "{}\0{}\0{}",
                                normalize_feature_fact_field(subject),
                                normalize_feature_fact_field(predicate),
                                normalize_feature_fact_field(object)
                            ),
                            polarity.clone().unwrap_or_default(),
                        )
                    },
                )
                .collect::<std::collections::BTreeSet<_>>()
                .len()
        };
        let definition_rows = {
            let mut definitions = transaction.prepare(
                "SELECT feature_key, definition_version, unit, formula_version, formula_description,
                        minimum_observations, registered_at
                 FROM nip_feature_definitions WHERE registered_at <= ?
                 ORDER BY feature_key, definition_version",
            )?;
            let rows = definitions.query_map(params![as_of], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i32>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i32>(5)?,
                    row.get::<_, DateTime<Utc>>(6)?,
                ))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let definition_set_hash = hex_digest(
            &serde_json::to_vec(&definition_rows)
                .map_err(StoreError::AcquisitionPayloadSerialization)?,
        );
        let feature_run_id = format!("nip-feature-run-{}", &hex_digest(format!("{entity_id}\0{window_start}\0{window_end}\0{as_of}\0{input_hash}\0{definition_set_hash}").as_bytes())[..32]);
        let claim_count = facts
            .iter()
            .map(|fact| fact.0.as_str())
            .collect::<std::collections::BTreeSet<_>>()
            .len() as u32;
        let source_count = sources.len() as u32;
        let persisted_at = Utc::now();
        transaction.execute(
            "INSERT INTO nip_feature_runs (feature_run_id, entity_id, window_start, window_end, as_of,
                known_at, input_hash, definition_set_hash, claim_count, source_count, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (feature_run_id) DO NOTHING",
            params![feature_run_id, entity_id, window_start, window_end, as_of, persisted_at, input_hash, definition_set_hash, claim_count as i32, source_count as i32, persisted_at],
        )?;
        let mut features = Vec::new();
        for (
            feature_key,
            definition_version,
            unit,
            formula_version,
            _formula_description,
            minimum,
            _registered_at,
        ) in &definition_rows
        {
            if *definition_version != 1 || formula_version != "v1" {
                return Err(StoreError::InvalidNipFeatureRequest);
            }
            let (value, sample_count) = match feature_key.as_str() {
                "nip.claim_observation_count" => (observations.len(), observations.len()),
                "nip.distinct_source_count" => (sources.len(), observations.len()),
                "nip.positive_claim_count" => (polarity_count("positive"), observations.len()),
                "nip.neutral_claim_count" => (polarity_count("neutral"), observations.len()),
                "nip.negative_claim_count" => (polarity_count("negative"), observations.len()),
                _ => continue,
            };
            let availability = if sample_count < (*minimum).max(0) as usize {
                "insufficient"
            } else {
                "available"
            };
            let quality_flags = if facts.iter().any(|fact| fact.7 == "reconstructed") {
                vec!["includes_reconstructed".to_owned()]
            } else {
                Vec::new()
            };
            let flags_json = serde_json::to_string(&quality_flags)
                .map_err(StoreError::AcquisitionPayloadSerialization)?;
            let numeric = (availability == "available").then_some(value as f64);
            transaction.execute(
                "INSERT INTO nip_entity_feature_values (feature_run_id, feature_key, definition_version,
                    entity_id, window_start, window_end, as_of, value_numeric, availability, sample_count, quality_flags)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (feature_run_id, feature_key, definition_version) DO NOTHING",
                params![feature_run_id, feature_key, definition_version, entity_id, window_start, window_end, as_of, numeric, availability, sample_count as i32, flags_json],
            )?;
            features.push(NipFeatureValueRecord {
                feature_key: feature_key.clone(),
                definition_version: *definition_version as u32,
                unit: unit.clone(),
                value_numeric: numeric,
                availability: availability.to_owned(),
                sample_count: sample_count as u32,
                quality_flags,
            });
        }
        let snapshot_known_at: DateTime<Utc> = transaction.query_row(
            "SELECT known_at FROM nip_feature_runs WHERE feature_run_id = ?",
            params![feature_run_id],
            |row| row.get(0),
        )?;
        transaction.commit()?;
        Ok(NipFeatureSnapshotRecord {
            feature_run_id,
            entity_id: entity_id.to_owned(),
            window_start,
            window_end,
            as_of,
            known_at: snapshot_known_at,
            input_hash,
            definition_set_hash,
            claim_count,
            source_count,
            features,
        })
    }

    pub fn list_nip_feature_snapshots(
        &self,
        entity_id: &str,
        limit: u32,
    ) -> Result<Vec<NipFeatureSnapshotRecord>, StoreError> {
        if entity_id.trim().is_empty() || limit == 0 || limit > 200 {
            return Err(StoreError::InvalidNipFeatureRequest);
        }
        let mut statement = self.connection.prepare(
            "SELECT feature_run_id, entity_id, window_start, window_end, as_of, known_at, input_hash,
                    definition_set_hash, claim_count, source_count
             FROM nip_feature_runs WHERE entity_id = ? ORDER BY as_of DESC, known_at DESC, feature_run_id LIMIT ?",
        )?;
        let rows = statement.query_map(params![entity_id, i64::from(limit)], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, DateTime<Utc>>(2)?,
                row.get::<_, DateTime<Utc>>(3)?,
                row.get::<_, DateTime<Utc>>(4)?,
                row.get::<_, DateTime<Utc>>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i32>(8)?,
                row.get::<_, i32>(9)?,
            ))
        })?;
        let mut snapshots = Vec::new();
        for row in rows {
            let (
                run_id,
                entity,
                start,
                end,
                as_of,
                known_at,
                input_hash,
                definition_hash,
                claims,
                sources,
            ) = row?;
            let mut values_statement = self.connection.prepare(
                "SELECT v.feature_key, v.definition_version, d.unit, v.value_numeric, v.availability,
                        v.sample_count, v.quality_flags
                 FROM nip_entity_feature_values v JOIN nip_feature_definitions d
                   ON d.feature_key = v.feature_key AND d.definition_version = v.definition_version
                 WHERE v.feature_run_id = ? ORDER BY v.feature_key, v.definition_version",
            )?;
            let values = values_statement
                .query_map(params![run_id], |row| {
                    let flags: String = row.get(6)?;
                    Ok(NipFeatureValueRecord {
                        feature_key: row.get(0)?,
                        definition_version: u32::try_from(row.get::<_, i32>(1)?)
                            .unwrap_or_default(),
                        unit: row.get(2)?,
                        value_numeric: row.get(3)?,
                        availability: row.get(4)?,
                        sample_count: u32::try_from(row.get::<_, i32>(5)?).unwrap_or_default(),
                        quality_flags: serde_json::from_str(&flags).unwrap_or_default(),
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            snapshots.push(NipFeatureSnapshotRecord {
                feature_run_id: run_id,
                entity_id: entity,
                window_start: start,
                window_end: end,
                as_of,
                known_at,
                input_hash,
                definition_set_hash: definition_hash,
                claim_count: u32::try_from(claims).unwrap_or_default(),
                source_count: u32::try_from(sources).unwrap_or_default(),
                features: values,
            });
        }
        Ok(snapshots)
    }

    pub fn import_local_event(
        &mut self,
        import: &LocalEventImport,
        captured_at: DateTime<Utc>,
    ) -> Result<EventRecord, StoreError> {
        if !import.user_confirmed_rights {
            return Err(StoreError::RightsConfirmationRequired);
        }
        if import.content_text.trim().is_empty()
            || import.source_display_name.trim().is_empty()
            || import.rights_statement.trim().is_empty()
        {
            return Err(StoreError::InvalidEvent);
        }
        let content_hash = hex_digest(import.content_text.as_bytes());
        let identity = import
            .source_native_id
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .map(|value| format!("native:{value}"))
            .or_else(|| {
                import
                    .canonical_url
                    .as_deref()
                    .filter(|value| !value.trim().is_empty())
                    .map(|value| format!("url:{value}"))
            })
            .unwrap_or_else(|| format!("bytes:{content_hash}"));
        let event_id = format!(
            "event-{}",
            &hex_digest(format!("{}\0{}", import.source_id.as_str(), identity).as_bytes())[..32]
        );
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO nip_sources (source_id, source_type, source_kind, display_name, locator, rights_status, rights_statement)
             VALUES (?, 'local_document', 'local_document', ?, ?, 'approved', ?)
             ON CONFLICT (source_id) DO NOTHING",
            params![
                import.source_id.as_str(),
                import.source_display_name,
                import.canonical_url,
                import.rights_statement,
            ],
        )?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_events WHERE event_id = ?)",
            params![event_id],
            |row| row.get(0),
        )?;
        if !exists {
            transaction.execute(
                "INSERT INTO nip_events (event_id, source_id, source_native_id, canonical_url,
                    content_hash, content_text, published_at, source_updated_at, captured_at,
                    ingested_at, schema_version, extraction_tier, review_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                params![
                    event_id,
                    import.source_id.as_str(),
                    import.source_native_id,
                    import.canonical_url,
                    content_hash,
                    import.content_text,
                    import.published_at,
                    import.source_updated_at,
                    captured_at,
                    Utc::now(),
                    import.extraction_tier.map(ExtractionTier::as_str),
                    import.review_status.map(ClaimReviewStatus::as_str),
                ],
            )?;
        }
        transaction.commit()?;
        self.event(&event_id)?.ok_or(StoreError::InvalidEvent)
    }

    pub fn save_etf_mapping(&mut self, mapping: &EtfMapping) -> Result<(), StoreError> {
        if mapping.mapping_id.trim().is_empty()
            || mapping.narrative_id.trim().is_empty()
            || mapping.rationale.trim().is_empty()
            || mapping.author.trim().is_empty()
            || mapping.evidence_event_ids.is_empty()
            || !valid_ticker(&mapping.ticker)
            || mapping.version == 0
            || mapping
                .effective_to
                .is_some_and(|end| end <= mapping.effective_from)
        {
            return Err(StoreError::InvalidResearchRecord);
        }
        for event_id in &mapping.evidence_event_ids {
            let exists: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM nip_events WHERE event_id = ?)",
                params![event_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(StoreError::InvalidResearchRecord);
            }
        }
        if let Some(previous_id) = mapping.supersedes_mapping_id.as_deref() {
            let previous: Option<(String, String, i32)> = self
                .connection
                .query_row(
                    "SELECT narrative_id, ticker, version FROM nip_etf_mappings WHERE mapping_id = ?",
                    params![previous_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()?;
            let Some((narrative_id, ticker, version)) = previous else {
                return Err(StoreError::InvalidResearchRecord);
            };
            if narrative_id != mapping.narrative_id
                || ticker != mapping.ticker
                || mapping.version != (version.max(0) as u32).saturating_add(1)
            {
                return Err(StoreError::InvalidResearchRecord);
            }
            let already_superseded: bool = self.connection.query_row(
                "SELECT EXISTS(SELECT 1 FROM nip_etf_mappings WHERE supersedes_mapping_id = ?)",
                params![previous_id],
                |row| row.get(0),
            )?;
            if already_superseded {
                return Err(StoreError::InvalidResearchRecord);
            }
        }
        self.connection.execute("INSERT INTO nip_etf_mappings (mapping_id, narrative_id, ticker, rationale, evidence_event_ids, author, reviewer, version, effective_from, effective_to, known_at, review_status, ticker_status, market_data_coverage, mapping_validity, supersedes_mapping_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", params![mapping.mapping_id, mapping.narrative_id, mapping.ticker, mapping.rationale, serde_json::to_string(&mapping.evidence_event_ids)?, mapping.author, mapping.reviewer, mapping.version as i32, mapping.effective_from, mapping.effective_to, mapping.known_at, mapping.review_status, mapping.ticker_status, mapping.market_data_coverage, mapping.mapping_validity, mapping.supersedes_mapping_id, mapping.created_at])?;
        Ok(())
    }

    pub fn etf_mappings(&self) -> Result<Vec<EtfMapping>, StoreError> {
        let mut statement = self.connection.prepare("SELECT mapping_id, narrative_id, ticker, rationale, evidence_event_ids, author, reviewer, version, effective_from, effective_to, known_at, review_status, ticker_status, market_data_coverage, mapping_validity, supersedes_mapping_id, created_at FROM nip_etf_mappings ORDER BY narrative_id, ticker, version")?;
        let rows = statement.query_map([], |row| {
            let evidence: String = row.get(4)?;
            Ok(EtfMapping {
                mapping_id: row.get(0)?,
                narrative_id: row.get(1)?,
                ticker: row.get(2)?,
                rationale: row.get(3)?,
                evidence_event_ids: serde_json::from_str(&evidence)
                    .map_err(|error| duckdb::Error::ToSqlConversionFailure(Box::new(error)))?,
                author: row.get(5)?,
                reviewer: row.get(6)?,
                version: row.get::<_, i32>(7)? as u32,
                effective_from: row.get(8)?,
                effective_to: row.get(9)?,
                known_at: row.get(10)?,
                review_status: row.get(11)?,
                ticker_status: row.get(12)?,
                market_data_coverage: row.get(13)?,
                mapping_validity: row.get(14)?,
                supersedes_mapping_id: row.get(15)?,
                created_at: row.get(16)?,
            })
        })?;
        Ok(rows.collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn replace_editorial_candidates(
        &mut self,
        candidates: &[EditorialCandidate],
    ) -> Result<(), StoreError> {
        let transaction = self.connection.transaction()?;
        if let Some(first) = candidates.first() {
            // A derivation run may be regenerated only before any human review
            // exists. Once reviewed, the prior run is immutable and the caller
            // must create a new derivation run instead of erasing the audit.
            let reviewed: bool = transaction.query_row(
                "SELECT EXISTS(
                     SELECT 1 FROM nip_editorial_review_audit a
                     JOIN nip_editorial_candidates c ON c.candidate_id = a.candidate_id
                     WHERE c.derivation_run_id = ?
                 ) OR EXISTS(
                     SELECT 1 FROM nip_editorial_candidates
                     WHERE derivation_run_id = ? AND review_status <> 'unreviewed'
                 )",
                params![first.derivation_run_id, first.derivation_run_id],
                |row| row.get(0),
            )?;
            if reviewed {
                return Err(StoreError::InvalidResearchRecord);
            }
            transaction.execute(
                "DELETE FROM nip_editorial_candidates WHERE derivation_run_id = ?",
                params![first.derivation_run_id],
            )?;
        }
        for candidate in candidates {
            if candidate.title_angle.trim().is_empty() || candidate.evidence_event_ids.is_empty() {
                return Err(StoreError::InvalidResearchRecord);
            }
            for event_id in &candidate.evidence_event_ids {
                let exists: bool = transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM nip_events WHERE event_id = ?)",
                    params![event_id],
                    |row| row.get(0),
                )?;
                if !exists {
                    return Err(StoreError::InvalidResearchRecord);
                }
            }
            transaction.execute("INSERT INTO nip_editorial_candidates (candidate_id, title_angle, narrative_ids, claim_ids, evidence_event_ids, rank, component_values, derivation_run_id, review_status, review_reason, reviewer, reviewed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", params![candidate.candidate_id, candidate.title_angle, serde_json::to_string(&candidate.narrative_ids)?, serde_json::to_string(&candidate.claim_ids)?, serde_json::to_string(&candidate.evidence_event_ids)?, candidate.rank as i32, serde_json::to_string(&candidate.component_values)?, candidate.derivation_run_id, candidate.review_status, candidate.review_reason, candidate.reviewer, candidate.reviewed_at, candidate.created_at])?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn editorial_candidates(&self) -> Result<Vec<EditorialCandidate>, StoreError> {
        let mut statement = self.connection.prepare("SELECT candidate_id, title_angle, narrative_ids, claim_ids, evidence_event_ids, rank, component_values, derivation_run_id, review_status, review_reason, reviewer, reviewed_at, created_at FROM nip_editorial_candidates ORDER BY rank, candidate_id")?;
        let rows = statement.query_map([], |row| {
            let parse = |index| -> duckdb::Result<Value> {
                let text: String = row.get(index)?;
                serde_json::from_str(&text)
                    .map_err(|error| duckdb::Error::ToSqlConversionFailure(Box::new(error)))
            };
            Ok(EditorialCandidate {
                candidate_id: row.get(0)?,
                title_angle: row.get(1)?,
                narrative_ids: serde_json::from_value(parse(2)?)
                    .map_err(|error| duckdb::Error::ToSqlConversionFailure(Box::new(error)))?,
                claim_ids: serde_json::from_value(parse(3)?)
                    .map_err(|error| duckdb::Error::ToSqlConversionFailure(Box::new(error)))?,
                evidence_event_ids: serde_json::from_value(parse(4)?)
                    .map_err(|error| duckdb::Error::ToSqlConversionFailure(Box::new(error)))?,
                rank: row.get::<_, i32>(5)? as u32,
                component_values: serde_json::from_value(parse(6)?)
                    .map_err(|error| duckdb::Error::ToSqlConversionFailure(Box::new(error)))?,
                derivation_run_id: row.get(7)?,
                review_status: row.get(8)?,
                review_reason: row.get(9)?,
                reviewer: row.get(10)?,
                reviewed_at: row.get(11)?,
                created_at: row.get(12)?,
            })
        })?;
        Ok(rows.collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn review_editorial_candidate(
        &mut self,
        candidate_id: &str,
        status: &str,
        reason: &str,
        reviewer: &str,
        reviewed_at: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        if !matches!(status, "relevant" | "irrelevant" | "deferred")
            || reason.trim().is_empty()
            || reviewer.trim().is_empty()
        {
            return Err(StoreError::InvalidResearchRecord);
        }
        let transaction = self.connection.transaction()?;
        let exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_editorial_candidates WHERE candidate_id = ?)",
            params![candidate_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(StoreError::InvalidResearchRecord);
        }
        let recorded_at = Utc::now();
        let review_id = format!(
            "review-{}",
            &hex_digest(
                format!("{candidate_id}\0{status}\0{reviewed_at}\0{recorded_at}").as_bytes()
            )[..32]
        );
        transaction.execute(
            "INSERT INTO nip_editorial_review_audit
                (review_id, candidate_id, review_status, review_reason, reviewer, reviewed_at, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![
                review_id,
                candidate_id,
                status,
                reason,
                reviewer,
                reviewed_at,
                recorded_at
            ],
        )?;
        transaction.execute(
            "UPDATE nip_editorial_candidates SET review_status = ?, review_reason = ?, reviewer = ?, reviewed_at = ? WHERE candidate_id = ?",
            params![status, reason, reviewer, reviewed_at, candidate_id],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn editorial_review_audit(
        &self,
        candidate_id: &str,
    ) -> Result<Vec<EditorialReviewAudit>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT review_id, candidate_id, review_status, review_reason, reviewer,
                    reviewed_at, recorded_at
             FROM nip_editorial_review_audit WHERE candidate_id = ?
             ORDER BY recorded_at, review_id",
        )?;
        let rows = statement.query_map(params![candidate_id], |row| {
            Ok(EditorialReviewAudit {
                review_id: row.get(0)?,
                candidate_id: row.get(1)?,
                review_status: row.get(2)?,
                review_reason: row.get(3)?,
                reviewer: row.get(4)?,
                reviewed_at: row.get(5)?,
                recorded_at: row.get(6)?,
            })
        })?;
        rows.collect::<duckdb::Result<Vec<_>>>()
            .map_err(StoreError::from)
    }

    /// Append one consent audit event. `consent_id` is unique and the table is
    /// never updated in place, so granting and revoking preserve history.
    pub fn record_provider_consent(&mut self, consent: &ProviderConsent) -> Result<(), StoreError> {
        if consent.consent_id.trim().is_empty()
            || !matches!(consent.action.as_str(), "granted" | "revoked")
            || consent.provider_kind.trim().is_empty()
            || consent.model.trim().is_empty()
            || consent.scope.trim().is_empty()
            || consent.disclosure.trim().is_empty()
            || consent.actor.trim().is_empty()
        {
            return Err(StoreError::InvalidResearchRecord);
        }
        self.connection.execute(
            "INSERT INTO nip_provider_consents
                (consent_id, action, provider_kind, provider_id, model, scope, disclosure,
                 actor, reason, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                consent.consent_id,
                consent.action,
                consent.provider_kind,
                consent.provider_id,
                consent.model,
                consent.scope,
                consent.disclosure,
                consent.actor,
                consent.reason,
                consent.recorded_at,
            ],
        )?;
        Ok(())
    }

    /// Latest consent event for one provider/model/scope binding. `None` means
    /// no consent was ever recorded for that exact binding.
    pub fn latest_provider_consent(
        &self,
        provider_kind: &str,
        provider_id: Option<&str>,
        model: &str,
        scope: &str,
    ) -> Result<Option<ProviderConsent>, StoreError> {
        self.connection
            .query_row(
                "SELECT consent_id, action, provider_kind, provider_id, model, scope,
                        disclosure, actor, reason, recorded_at
                 FROM nip_provider_consents
                 WHERE provider_kind = ? AND provider_id IS NOT DISTINCT FROM ?
                   AND model = ? AND scope = ?
                 ORDER BY recorded_at DESC, consent_id DESC
                 LIMIT 1",
                params![provider_kind, provider_id, model, scope],
                |row| {
                    Ok(ProviderConsent {
                        consent_id: row.get(0)?,
                        action: row.get(1)?,
                        provider_kind: row.get(2)?,
                        provider_id: row.get(3)?,
                        model: row.get(4)?,
                        scope: row.get(5)?,
                        disclosure: row.get(6)?,
                        actor: row.get(7)?,
                        reason: row.get(8)?,
                        recorded_at: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// The canonical event committed for one podcast episode. Used by the UI
    /// to open the retained transcript directly from the episode row.
    pub fn event_for_source_native(
        &self,
        source_id: &SourceId,
        source_native_id: &str,
    ) -> Result<Option<EventRecord>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT event_id, source_id, source_native_id, canonical_url, content_hash,
                    content_text, published_at, source_updated_at, captured_at, ingested_at,
                    revision_of, extraction_tier, review_status FROM nip_events
             WHERE source_id = ? AND source_native_id = ?
             ORDER BY ingested_at DESC LIMIT 1",
        )?;
        let mut rows = statement.query_map(
            params![source_id.as_str(), source_native_id],
            raw_event_from_row,
        )?;
        match rows.next() {
            Some(row) => Ok(Some(row?.try_into()?)),
            None => Ok(None),
        }
    }

    pub fn event_for_source_url(
        &self,
        source_id: &SourceId,
        canonical_url: &str,
    ) -> Result<Option<EventRecord>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT event_id, source_id, source_native_id, canonical_url, content_hash,
                    content_text, published_at, source_updated_at, captured_at, ingested_at,
                    revision_of, extraction_tier, review_status FROM nip_events
             WHERE source_id = ? AND canonical_url = ?
             ORDER BY ingested_at DESC LIMIT 1",
        )?;
        let mut rows = statement.query_map(
            params![source_id.as_str(), canonical_url],
            raw_event_from_row,
        )?;
        match rows.next() {
            Some(row) => Ok(Some(row?.try_into()?)),
            None => Ok(None),
        }
    }

    pub fn search_events(&self, query: &EventSearchQuery) -> Result<EventSearchPage, StoreError> {
        let limit = query.limit.clamp(1, 200) as usize;
        let query_limit = (limit + 1) as i64;
        let cursor = query.cursor.as_deref().unwrap_or("");
        let mut statement = self.connection.prepare(
            "SELECT event_id, source_id, source_native_id, canonical_url, content_hash,
                    content_text, published_at, source_updated_at, captured_at, ingested_at,
                    revision_of, extraction_tier, review_status FROM nip_events
             WHERE event_id > ?
               AND (? IS NULL OR source_id = ?)
               AND (? IS NULL OR content_text ILIKE '%' || ? || '%')
               AND (? IS NULL OR ingested_at <= ?)
             ORDER BY event_id LIMIT ?",
        )?;
        let text = query.text.as_deref();
        let source = query.source_id.as_ref().map(SourceId::as_str);
        let rows = statement.query_map(
            params![
                cursor,
                source,
                source,
                text,
                text,
                query.as_of,
                query.as_of,
                query_limit
            ],
            raw_event_from_row,
        )?;
        let mut events = rows.collect::<duckdb::Result<Vec<_>>>()?;
        let has_more = events.len() > limit;
        if has_more {
            events.truncate(limit);
        }
        let next_cursor = has_more
            .then(|| {
                events
                    .last()
                    .map(|event| event.event_id.as_str().to_owned())
            })
            .flatten();
        Ok(EventSearchPage {
            events: events
                .into_iter()
                .map(|raw| raw.try_into())
                .collect::<Result<Vec<_>, _>>()?,
            next_cursor,
        })
    }

    /// Return canonical events with their version-1 diffusion category. This is
    /// deliberately a read-only projection; DuckDB remains the signal input.
    pub fn events_with_source_categories(
        &self,
        as_of: Option<DateTime<Utc>>,
    ) -> Result<Vec<(EventRecord, String)>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT e.event_id, e.source_id, e.source_native_id, e.canonical_url,
                    e.content_hash, e.content_text, e.published_at, e.source_updated_at,
                    e.captured_at, e.ingested_at, e.revision_of,
                    e.extraction_tier, e.review_status,
                    COALESCE(s.source_type, 'other')
             FROM nip_events e
             LEFT JOIN nip_sources s ON s.source_id = e.source_id
             WHERE (? IS NULL OR e.ingested_at <= ?)
             ORDER BY e.event_id",
        )?;
        let rows = statement.query_map(params![as_of, as_of], |row| {
            let raw = raw_event_from_row(row)?;
            let category: String = row.get(13)?;
            Ok((raw, source_category(category)))
        })?;
        rows.collect::<duckdb::Result<Vec<_>>>()?
            .into_iter()
            .map(|(raw, category)| raw.try_into().map(|event| (event, category)))
            .collect::<Result<Vec<_>, _>>()
    }

    pub fn store_llm_extraction(
        &mut self,
        draft: &NipLlmExtractionDraft,
    ) -> Result<(), StoreError> {
        if draft.event_id.trim().is_empty()
            || draft.extraction_run_id.trim().is_empty()
            || draft.provider_kind.trim().is_empty()
            || draft.model.trim().is_empty()
            || draft.prompt_version.trim().is_empty()
            || draft.entities.len() > 100
        {
            return Err(StoreError::InvalidEvent);
        }
        let event = self
            .event(&draft.event_id)?
            .ok_or(StoreError::InvalidEvent)?;
        let text = event
            .content_text
            .as_deref()
            .ok_or(StoreError::InvalidEvent)?;
        for candidate in &draft.entities {
            if candidate.surface_form.trim().is_empty()
                || candidate.quote.trim().is_empty()
                || candidate.confidence_millis > 1_000
                || !span_matches_text(
                    text,
                    &candidate.quote,
                    candidate.quote_start_offset,
                    candidate.quote_end_offset,
                )
                || !span_matches_text(
                    text,
                    &candidate.surface_form,
                    candidate.start_offset,
                    candidate.end_offset,
                )
                || candidate.start_offset < candidate.quote_start_offset
                || candidate.end_offset > candidate.quote_end_offset
            {
                return Err(StoreError::InvalidEvent);
            }
        }

        let transaction = self.connection.transaction()?;
        let output_hash = hex_digest(
            draft
                .entities
                .iter()
                .map(|candidate| {
                    format!(
                        "{}\0{}\0{}\0{}\0{}",
                        candidate.surface_form,
                        candidate.quote,
                        candidate.start_offset,
                        candidate.end_offset,
                        candidate.ticker_hint.as_deref().unwrap_or_default()
                    )
                })
                .collect::<Vec<_>>()
                .join("\0")
                .as_bytes(),
        );
        transaction.execute(
            "INSERT INTO nip_derivation_runs
                (derivation_run_id, event_id, source_id, worker_site_id, worker_item_id,
                 worker_run_id, producer_name, producer_version, contract_version, output_hash,
                 run_payload_hash, claim_status, entity_status, claim_count, entity_count,
                 claim_windows_covered, entity_windows_covered, availability, started_at,
                 completed_at, known_at)
             VALUES (?, ?, ?, 'riga-llm-bridge', ?, ?, 'riga_llm_entity_claim_extraction',
                 'v1', 1, ?, ?, 'complete', 'complete', ?, ?, 1, 1, 'live', ?, ?, ?)
             ON CONFLICT (derivation_run_id) DO NOTHING",
            params![
                draft.extraction_run_id,
                draft.event_id,
                event.source_id.as_str(),
                draft.event_id,
                draft.extraction_run_id,
                output_hash,
                output_hash,
                draft.claims.len() as i32,
                draft.entities.len() as i32,
                draft.extracted_at,
                draft.extracted_at,
                draft.extracted_at,
            ],
        )?;

        for claim in &draft.claims {
            transaction.execute(
                "INSERT INTO nip_claims (claim_id, claim_text, speaker_or_author, confidence_millis,
                    extraction_run_id, provider, model, prompt_version, provider_kind,
                    provider_profile_id, reasoning_effort, extracted_at, extraction_tier, review_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (claim_id) DO UPDATE SET claim_text = excluded.claim_text,
                    speaker_or_author = excluded.speaker_or_author, confidence_millis = excluded.confidence_millis,
                    extraction_run_id = excluded.extraction_run_id, provider = excluded.provider,
                    model = excluded.model, prompt_version = excluded.prompt_version,
                    provider_kind = excluded.provider_kind, provider_profile_id = excluded.provider_profile_id,
                    reasoning_effort = excluded.reasoning_effort, extracted_at = excluded.extracted_at",
                params![
                    claim.claim_id, claim.claim_text, claim.speaker_or_author,
                    claim.confidence_millis as i32, claim.extraction_run_id, claim.provider,
                    claim.model, claim.prompt_version, claim.provider_kind, claim.provider_profile_id,
                    claim.reasoning_effort, claim.extracted_at,
                    claim.extraction_tier.map(ExtractionTier::as_str),
                    claim.review_status.map(ClaimReviewStatus::as_str),
                ],
            )?;
            for evidence in &claim.evidence {
                transaction.execute(
                    "INSERT INTO nip_claim_evidence (claim_id, event_id, quote, start_offset, end_offset)
                     VALUES (?, ?, ?, ?, ?) ON CONFLICT (claim_id, event_id) DO UPDATE SET
                     quote = excluded.quote, start_offset = excluded.start_offset, end_offset = excluded.end_offset",
                    params![claim.claim_id, evidence.event_id.as_str(), evidence.quote,
                        evidence.start_offset.map(|value| value as i32),
                        evidence.end_offset.map(|value| value as i32)],
                )?;
            }
            // Keep the original LLM claim as the source record above. This
            // normalized projection is what the append-only review and
            // point-in-time snapshot pipelines consume.
            transaction.execute(
                "INSERT INTO nip_claim_annotations
                    (claim_id, derivation_run_id, worker_site_id, worker_item_id,
                     worker_claim_id, subject, predicate, object, claim_text_origin,
                     claim_type, polarity, certainty_millis, horizon, magnitude_millis,
                     attribution, valid_from, valid_to, availability, known_at, source_output_hash)
                 VALUES (?, ?, 'riga-llm-bridge', ?, ?, ?, 'asserts', ?, 'producer_paraphrase',
                         'assertion', 'neutral', ?, NULL, NULL, ?, ?, NULL, 'live', ?, ?)
                 ON CONFLICT (claim_id) DO UPDATE SET
                    derivation_run_id = excluded.derivation_run_id,
                    worker_item_id = excluded.worker_item_id,
                    worker_claim_id = excluded.worker_claim_id,
                    subject = excluded.subject, predicate = excluded.predicate,
                    object = excluded.object, certainty_millis = excluded.certainty_millis,
                    attribution = excluded.attribution, valid_from = excluded.valid_from,
                    known_at = excluded.known_at, source_output_hash = excluded.source_output_hash",
                params![
                    claim.claim_id,
                    draft.extraction_run_id,
                    draft.event_id,
                    claim.claim_id,
                    claim.speaker_or_author.as_deref().unwrap_or("unknown"),
                    claim.claim_text,
                    claim.confidence_millis as i32,
                    claim.speaker_or_author,
                    event.times.published_at.unwrap_or(draft.extracted_at),
                    draft.extracted_at,
                    output_hash,
                ],
            )?;
        }
        let mut mention_spans = Vec::with_capacity(draft.entities.len());
        for candidate in &draft.entities {
            let normalized_surface = normalize_mention_surface(&candidate.surface_form);
            let existing_identity: Option<(String, String)> = transaction
                .query_row(
                    "SELECT mention_id, worker_entity_id FROM nip_entity_mentions
                     WHERE event_id = ? AND lower(trim(surface_form)) = lower(trim(?))
                     ORDER BY known_at, mention_id LIMIT 1",
                    params![draft.event_id, candidate.surface_form],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let (mention_id, worker_entity_id) = existing_identity.unwrap_or_else(|| {
                let identity = format!("{}\0{}", draft.event_id, normalized_surface);
                let suffix = &hex_digest(identity.as_bytes())[..32];
                (
                    format!("nip-llm-mention-{suffix}"),
                    format!("llm-entity-{suffix}"),
                )
            });
            let canonical_hint = candidate
                .canonical_name_hint
                .as_deref()
                .unwrap_or(&candidate.surface_form);
            transaction.execute(
                "INSERT INTO nip_entity_mentions
                    (mention_id, derivation_run_id, event_id, source_id, worker_site_id, worker_item_id,
                     worker_entity_id, surface_form, producer_entity_type, canonical_id_hint, ticker_hint,
                     availability, known_at)
                 VALUES (?, ?, ?, ?, 'riga-llm-bridge', ?, ?, ?, ?, ?, ?, 'live', ?)
                 ON CONFLICT (mention_id) DO NOTHING",
                params![mention_id, draft.extraction_run_id, draft.event_id, event.source_id.as_str(),
                    draft.event_id, worker_entity_id, candidate.surface_form, candidate.entity_type,
                    canonical_hint, candidate.ticker_hint, draft.extracted_at],
            )?;
            transaction.execute(
                "INSERT INTO nip_entity_mention_evidence
                    (mention_id, evidence_ordinal, payload_kind, payload_hash, quote, start_offset, end_offset)
                 VALUES (?, ?, 'item_content', ?, ?, ?, ?) ON CONFLICT (mention_id, evidence_ordinal)
                 DO UPDATE SET payload_hash = excluded.payload_hash, quote = excluded.quote,
                    start_offset = excluded.start_offset, end_offset = excluded.end_offset",
                params![mention_id, candidate.start_offset as i32, event.content_hash, candidate.quote,
                    candidate.quote_start_offset as i32, candidate.quote_end_offset as i32],
            )?;
            transaction.execute(
                "INSERT INTO nip_entity_mention_model_provenance
                    (mention_id, provider_kind, provider_id, model, reasoning_effort, prompt_version,
                     confidence_millis, mention_start_offset, mention_end_offset)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (mention_id) DO UPDATE SET
                    provider_kind = excluded.provider_kind, provider_id = excluded.provider_id,
                    model = excluded.model, reasoning_effort = excluded.reasoning_effort,
                    prompt_version = excluded.prompt_version, confidence_millis = excluded.confidence_millis,
                    mention_start_offset = excluded.mention_start_offset, mention_end_offset = excluded.mention_end_offset",
                params![mention_id, draft.provider_kind, draft.provider_id, draft.model,
                    draft.reasoning_effort, draft.prompt_version, candidate.confidence_millis as i32,
                    candidate.start_offset as i32, candidate.end_offset as i32],
            )?;
            mention_spans.push((mention_id, candidate.start_offset, candidate.end_offset));
        }
        // Link only when the exact Unicode mention span is contained by the
        // claim's retained evidence span. Name/ticker hints are deliberately
        // not used for linkage; no semantic role was produced, so `other` is
        // the honest role rather than an invented subject/object relation.
        for claim in &draft.claims {
            for evidence in &claim.evidence {
                if evidence.event_id.as_str() != draft.event_id {
                    continue;
                }
                let (Some(evidence_start), Some(evidence_end)) =
                    (evidence.start_offset, evidence.end_offset)
                else {
                    continue;
                };
                for (mention_id, mention_start, mention_end) in &mention_spans {
                    if *mention_start >= evidence_start && *mention_end <= evidence_end {
                        transaction.execute(
                            "INSERT INTO nip_claim_entity_links
                                (claim_id, mention_id, role, derivation_run_id, known_at)
                             VALUES (?, ?, 'other', ?, ?)
                             ON CONFLICT (claim_id, mention_id, role) DO NOTHING",
                            params![
                                claim.claim_id,
                                mention_id,
                                draft.extraction_run_id,
                                draft.extracted_at
                            ],
                        )?;
                    }
                }
            }
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn store_claim(&mut self, claim: &ClaimRecord) -> Result<(), StoreError> {
        if claim.claim_text.trim().is_empty() || claim.extraction_run_id.trim().is_empty() {
            return Err(StoreError::InvalidEvent);
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO nip_claims (claim_id, claim_text, speaker_or_author, confidence_millis,
                extraction_run_id, provider, model, prompt_version, provider_kind,
                provider_profile_id, reasoning_effort, extracted_at,
                extraction_tier, review_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (claim_id) DO UPDATE SET claim_text = excluded.claim_text,
                speaker_or_author = excluded.speaker_or_author,
                confidence_millis = excluded.confidence_millis,
                extraction_run_id = excluded.extraction_run_id,
                provider = excluded.provider, model = excluded.model,
                prompt_version = excluded.prompt_version,
                provider_kind = excluded.provider_kind,
                provider_profile_id = excluded.provider_profile_id,
                reasoning_effort = excluded.reasoning_effort,
                extraction_tier = excluded.extraction_tier,
                review_status = excluded.review_status,
                extracted_at = excluded.extracted_at",
            params![
                claim.claim_id,
                claim.claim_text,
                claim.speaker_or_author,
                claim.confidence_millis as i32,
                claim.extraction_run_id,
                claim.provider,
                claim.model,
                claim.prompt_version,
                claim.provider_kind,
                claim.provider_profile_id,
                claim.reasoning_effort,
                claim.extracted_at,
                claim.extraction_tier.map(ExtractionTier::as_str),
                claim.review_status.map(ClaimReviewStatus::as_str),
            ],
        )?;
        for evidence in &claim.evidence {
            transaction.execute(
                "INSERT INTO nip_claim_evidence (claim_id, event_id, quote, start_offset, end_offset)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (claim_id, event_id) DO UPDATE SET quote = excluded.quote,
                    start_offset = excluded.start_offset, end_offset = excluded.end_offset",
                params![
                    claim.claim_id,
                    evidence.event_id.as_str(),
                    evidence.quote,
                    evidence.start_offset.map(|value| value as i32),
                    evidence.end_offset.map(|value| value as i32),
                ],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn claims(&self) -> Result<Vec<ClaimRecord>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT claim_id, claim_text, speaker_or_author, confidence_millis,
                    extraction_run_id, provider, model, prompt_version, extracted_at,
                    provider_kind, provider_profile_id, reasoning_effort,
                    extraction_tier, review_status
             FROM nip_claims ORDER BY extracted_at, claim_id",
        )?;
        let mut claims = Vec::new();
        for row in statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get(2)?,
                row.get::<_, i32>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get::<_, Option<String>>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, Option<String>>(13)?,
            ))
        })? {
            let (
                claim_id,
                claim_text,
                speaker,
                confidence,
                run,
                provider,
                model,
                prompt,
                extracted_at,
                provider_kind,
                provider_profile_id,
                reasoning_effort,
                extraction_tier,
                review_status,
            ) = row?;
            let mut evidence_statement = self.connection.prepare(
                "SELECT event_id, quote, start_offset, end_offset FROM nip_claim_evidence WHERE claim_id = ? ORDER BY event_id",
            )?;
            let evidence_rows = evidence_statement
                .query_map(params![claim_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<i32>>(2)?,
                        row.get::<_, Option<i32>>(3)?,
                    ))
                })?
                .collect::<duckdb::Result<Vec<_>>>()?;
            let evidence = evidence_rows
                .into_iter()
                .map(|(event_id, quote, start_offset, end_offset)| {
                    Ok(nip_domain::ClaimEvidence {
                        event_id: nip_domain::EventId::new(event_id)
                            .map_err(|_| StoreError::InvalidEvent)?,
                        quote,
                        start_offset: start_offset.map(|v| v as u32),
                        end_offset: end_offset.map(|v| v as u32),
                    })
                })
                .collect::<Result<Vec<_>, StoreError>>()?;
            claims.push(ClaimRecord {
                claim_id,
                claim_text,
                speaker_or_author: speaker,
                confidence_millis: confidence.clamp(0, 1000) as u16,
                extraction_run_id: run,
                provider,
                model,
                prompt_version: prompt,
                provider_kind,
                provider_profile_id,
                reasoning_effort,
                extracted_at,
                extraction_tier: extraction_tier.as_deref().and_then(ExtractionTier::parse),
                review_status: review_status.as_deref().and_then(ClaimReviewStatus::parse),
                evidence,
            });
        }
        Ok(claims)
    }

    pub fn save_agent_narrative_analysis(
        &mut self,
        analysis: &AgentNarrativeAnalysis,
        claims: &[ClaimRecord],
    ) -> Result<(), StoreError> {
        if analysis.analysis_id.trim().is_empty()
            || analysis.extraction_run_id.trim().is_empty()
            || analysis.narrative_title.trim().is_empty()
            || analysis.narrative_thesis.trim().is_empty()
            || analysis.producer.trim().is_empty()
            || analysis.model.trim().is_empty()
            || analysis.prompt_version.trim().is_empty()
            || analysis.provenance_status != "caller_declared_external_agent_unattested"
            || claims.is_empty()
            || claims.len() != analysis.claim_annotations.len()
            || analysis.entities.is_empty()
        {
            return Err(StoreError::InvalidAgentAnalysis);
        }

        let event = self
            .event(&analysis.event_id)?
            .ok_or(StoreError::InvalidAgentAnalysis)?;
        let transcript = event.content_text.as_deref().unwrap_or_default();
        if event.content_hash != analysis.source_content_hash || transcript.trim().is_empty() {
            return Err(StoreError::InvalidAgentAnalysis);
        }

        let entity_ids: HashSet<&str> = analysis
            .entities
            .iter()
            .map(|entity| entity.entity_id.as_str())
            .collect();
        if entity_ids.len() != analysis.entities.len()
            || analysis.entities.iter().any(|entity| {
                entity.canonical_name.trim().is_empty()
                    || entity.surface_form.trim().is_empty()
                    || entity.resolution_status != "unresolved_candidate"
                    || !agent_evidence_matches(transcript, &entity.evidence)
                    || !entity
                        .evidence
                        .quote
                        .as_deref()
                        .is_some_and(|quote| quote.contains(&entity.surface_form))
                    || entity.evidence.event_id.as_str() != analysis.event_id
            })
        {
            return Err(StoreError::InvalidAgentAnalysis);
        }

        let claim_ids: HashSet<&str> = claims.iter().map(|claim| claim.claim_id.as_str()).collect();
        let annotation_ids: HashSet<&str> = analysis
            .claim_annotations
            .iter()
            .map(|annotation| annotation.claim_id.as_str())
            .collect();
        if claim_ids.len() != claims.len()
            || annotation_ids.len() != analysis.claim_annotations.len()
            || claim_ids != annotation_ids
            || claims.iter().any(|claim| {
                claim.claim_text.trim().is_empty()
                    || claim.confidence_millis > 1000
                    || claim.evidence.len() != 1
                    || claim.evidence[0].event_id.as_str() != analysis.event_id
                    || !agent_evidence_matches(transcript, &claim.evidence[0])
            })
            || analysis.claim_annotations.iter().any(|annotation| {
                annotation.claim_type.trim().is_empty()
                    || annotation.entity_ids.is_empty()
                    || annotation
                        .entity_ids
                        .iter()
                        .any(|entity_id| !entity_ids.contains(entity_id.as_str()))
            })
        {
            return Err(StoreError::InvalidAgentAnalysis);
        }

        let transaction = self.connection.transaction()?;
        let analysis_json = serde_json::to_string(analysis)?;
        transaction.execute(
            "INSERT INTO nip_agent_narrative_analyses
                (analysis_id, event_id, source_content_hash, extraction_run_id, producer, model,
                 prompt_version, narrative_title, narrative_thesis, narrative_summary,
                 provenance_status, created_at, analysis_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (analysis_id) DO NOTHING",
            params![
                analysis.analysis_id,
                analysis.event_id,
                analysis.source_content_hash,
                analysis.extraction_run_id,
                analysis.producer,
                analysis.model,
                analysis.prompt_version,
                analysis.narrative_title,
                analysis.narrative_thesis,
                analysis.narrative_summary,
                analysis.provenance_status,
                analysis.created_at,
                analysis_json,
            ],
        )?;

        for claim in claims {
            transaction.execute(
                "INSERT INTO nip_claims (claim_id, claim_text, speaker_or_author, confidence_millis,
                    extraction_run_id, provider, model, prompt_version, provider_kind,
                    provider_profile_id, reasoning_effort, extracted_at,
                    extraction_tier, review_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (claim_id) DO NOTHING",
                params![
                    claim.claim_id,
                    claim.claim_text,
                    claim.speaker_or_author,
                    claim.confidence_millis as i32,
                    claim.extraction_run_id,
                    claim.provider,
                    claim.model,
                    claim.prompt_version,
                    claim.provider_kind,
                    claim.provider_profile_id,
                    claim.reasoning_effort,
                    claim.extracted_at,
                    claim.extraction_tier.map(ExtractionTier::as_str),
                    claim.review_status.map(ClaimReviewStatus::as_str),
                ],
            )?;
            for evidence in &claim.evidence {
                transaction.execute(
                    "INSERT INTO nip_claim_evidence (claim_id, event_id, quote, start_offset, end_offset)
                     VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT (claim_id, event_id) DO NOTHING",
                    params![
                        claim.claim_id,
                        evidence.event_id.as_str(),
                        evidence.quote,
                        evidence.start_offset.map(|value| value as i32),
                        evidence.end_offset.map(|value| value as i32),
                    ],
                )?;
            }
        }

        for entity in &analysis.entities {
            let evidence = &entity.evidence;
            transaction.execute(
                "INSERT INTO nip_agent_entity_candidates
                    (entity_id, analysis_id, event_id, canonical_name, entity_type, surface_form,
                     resolution_status, quote, start_offset, end_offset)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (entity_id) DO NOTHING",
                params![
                    entity.entity_id,
                    analysis.analysis_id,
                    analysis.event_id,
                    entity.canonical_name,
                    entity.entity_type,
                    entity.surface_form,
                    entity.resolution_status,
                    evidence.quote,
                    evidence.start_offset.map(|value| value as i32),
                    evidence.end_offset.map(|value| value as i32),
                ],
            )?;
        }

        for annotation in &analysis.claim_annotations {
            transaction.execute(
                "INSERT INTO nip_agent_claim_annotations
                    (claim_id, analysis_id, claim_type, polarity, horizon)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (claim_id) DO NOTHING",
                params![
                    annotation.claim_id,
                    analysis.analysis_id,
                    annotation.claim_type,
                    annotation.polarity,
                    annotation.horizon,
                ],
            )?;
            for entity_id in &annotation.entity_ids {
                transaction.execute(
                    "INSERT INTO nip_agent_claim_entity_candidates (claim_id, entity_id)
                     VALUES (?, ?)
                     ON CONFLICT (claim_id, entity_id) DO NOTHING",
                    params![annotation.claim_id, entity_id],
                )?;
            }
        }

        transaction.commit()?;
        Ok(())
    }

    pub fn agent_narrative_analyses(&self) -> Result<Vec<AgentNarrativeAnalysis>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT analysis_json FROM nip_agent_narrative_analyses
             ORDER BY created_at, analysis_id",
        )?;
        statement
            .query_map([], |row| row.get::<_, String>(0))?
            .map(|row| {
                let json = row?;
                serde_json::from_str(&json).map_err(StoreError::SnapshotJson)
            })
            .collect()
    }

    pub fn all_events(&self) -> Result<Vec<EventRecord>, StoreError> {
        let page = self.search_events(&EventSearchQuery {
            text: None,
            source_id: None,
            as_of: None,
            cursor: None,
            limit: 200,
        })?;
        Ok(page.events)
    }

    /// Record a thesis, or update the pipeline status of an existing one.
    /// The basis is immutable: a thesis recorded as `provisional_fast_glance`
    /// can never enter `backtested` or any later stage — the gate is enforced
    /// here, in the data, not only in the UI (revamp §c.5, decision f.3).
    pub fn save_thesis(&mut self, thesis: &ThesisRecord) -> Result<(), StoreError> {
        if thesis.thesis_id.trim().is_empty()
            || thesis.title.trim().is_empty()
            || thesis.confidence_millis.is_some_and(|value| value > 1000)
            || thesis.claim_ids.iter().any(|id| id.trim().is_empty())
            || thesis.rejected_claims.iter().any(|rejected| {
                rejected.claim_id.trim().is_empty() || rejected.reason.trim().is_empty()
            })
        {
            return Err(StoreError::InvalidThesis);
        }
        if !thesis.thesis_basis.allows_status(thesis.status) {
            return Err(StoreError::ProvisionalThesisCannotAdvance);
        }
        let existing = self.thesis(&thesis.thesis_id)?;
        if let Some(existing) = existing {
            if existing.thesis_basis != thesis.thesis_basis {
                return Err(StoreError::InvalidThesis);
            }
            if !existing.thesis_basis.allows_status(thesis.status) {
                return Err(StoreError::ProvisionalThesisCannotAdvance);
            }
        }
        self.connection.execute(
            "INSERT INTO nip_theses
                (thesis_id, title, entity_symbol, direction, horizon, as_of, thesis_basis,
                 confidence_millis, reason, status, invalidation_condition,
                 what_would_change_mind, claim_ids_json, rejected_claims_json,
                 created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (thesis_id) DO UPDATE SET title = excluded.title,
                entity_symbol = excluded.entity_symbol, direction = excluded.direction,
                horizon = excluded.horizon, as_of = excluded.as_of,
                confidence_millis = excluded.confidence_millis, reason = excluded.reason,
                status = excluded.status,
                invalidation_condition = excluded.invalidation_condition,
                what_would_change_mind = excluded.what_would_change_mind,
                claim_ids_json = excluded.claim_ids_json,
                rejected_claims_json = excluded.rejected_claims_json,
                updated_at = excluded.updated_at",
            params![
                thesis.thesis_id,
                thesis.title,
                thesis.entity_symbol,
                ThesisDirection::as_str(thesis.direction),
                thesis.horizon,
                thesis.as_of,
                ThesisBasis::as_str(thesis.thesis_basis),
                thesis.confidence_millis.map(|value| value as i32),
                thesis.reason,
                ThesisStatus::as_str(thesis.status),
                thesis.invalidation_condition,
                thesis.what_would_change_mind,
                serde_json::to_string(&thesis.claim_ids).map_err(StoreError::SnapshotJson)?,
                serde_json::to_string(&thesis.rejected_claims).map_err(StoreError::SnapshotJson)?,
                thesis.created_at,
                thesis.updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn thesis(&self, thesis_id: &str) -> Result<Option<ThesisRecord>, StoreError> {
        self.connection
            .query_row(
                "SELECT thesis_id, title, entity_symbol, direction, horizon, as_of,
                        thesis_basis, confidence_millis, reason, status,
                        invalidation_condition, what_would_change_mind,
                        claim_ids_json, rejected_claims_json, created_at, updated_at
                 FROM nip_theses WHERE thesis_id = ?",
                params![thesis_id],
                thesis_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// All theses, newest decision `as_of` first (revamp §c.5).
    pub fn theses(&self) -> Result<Vec<ThesisRecord>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT thesis_id, title, entity_symbol, direction, horizon, as_of,
                    thesis_basis, confidence_millis, reason, status,
                    invalidation_condition, what_would_change_mind,
                    claim_ids_json, rejected_claims_json, created_at, updated_at
             FROM nip_theses ORDER BY as_of DESC, thesis_id",
        )?;
        Ok(statement
            .query_map([], thesis_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    /// Record a commentary transcript. A transcript for a provisional thesis
    /// does not exist — the write is refused (revamp §c.5: the gate is
    /// upstream, at the thesis, so there is nothing to gate here).
    pub fn save_transcript(&mut self, transcript: &TranscriptRecord) -> Result<(), StoreError> {
        if transcript.transcript_id.trim().is_empty()
            || transcript.thesis_id.trim().is_empty()
            || transcript.transcript_hash.trim().is_empty()
        {
            return Err(StoreError::InvalidTranscriptRecord);
        }
        let thesis = self
            .thesis(&transcript.thesis_id)?
            .ok_or(StoreError::InvalidTranscriptRecord)?;
        if thesis.thesis_basis != ThesisBasis::LlmVerifiedOnly {
            return Err(StoreError::InvalidTranscriptRecord);
        }
        if let Some(existing) = self.transcript(&transcript.transcript_id)? {
            if existing.thesis_id != transcript.thesis_id
                || existing.transcript_hash != transcript.transcript_hash
            {
                return Err(StoreError::InvalidTranscriptRecord);
            }
            return Ok(());
        }
        self.connection.execute(
            "INSERT INTO nip_transcripts
                (transcript_id, thesis_id, transcript_hash, summary, beats_json,
                 fina_import_path, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
            params![
                transcript.transcript_id,
                transcript.thesis_id,
                transcript.transcript_hash,
                transcript.summary,
                serde_json::to_string(&transcript.beats).map_err(StoreError::SnapshotJson)?,
                transcript.fina_import_path,
                transcript.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn transcript(&self, transcript_id: &str) -> Result<Option<TranscriptRecord>, StoreError> {
        self.connection
            .query_row(
                "SELECT transcript_id, thesis_id, transcript_hash, summary, beats_json,
                        fina_import_path, created_at
                 FROM nip_transcripts WHERE transcript_id = ?",
                params![transcript_id],
                transcript_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn transcripts_for_thesis(
        &self,
        thesis_id: &str,
    ) -> Result<Vec<TranscriptRecord>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT transcript_id, thesis_id, transcript_hash, summary, beats_json,
                    fina_import_path, created_at
             FROM nip_transcripts WHERE thesis_id = ? ORDER BY created_at, transcript_id",
        )?;
        Ok(statement
            .query_map(params![thesis_id], transcript_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    /// Record one ablation result (Run A vs Run B). The two runs must be
    /// distinct, the thesis must exist, and a `could_not_run` verdict must
    /// record exactly why — never a missing panel that looks like a pass.
    pub fn save_backtest_evidence(
        &mut self,
        record: &BacktestEvidenceRecord,
    ) -> Result<(), StoreError> {
        if record.backtest_id.trim().is_empty()
            || record.thesis_id.trim().is_empty()
            || record.run_id_a.trim().is_empty()
            || record.run_id_b.trim().is_empty()
            || record.run_id_a == record.run_id_b
            || record.source.trim().is_empty()
            || (record.verdict == BacktestVerdict::CouldNotRun
                && record
                    .could_not_run_reason
                    .as_deref()
                    .is_none_or(|reason| reason.trim().is_empty()))
        {
            return Err(StoreError::InvalidBacktestEvidence);
        }
        if self.thesis(&record.thesis_id)?.is_none() {
            return Err(StoreError::InvalidBacktestEvidence);
        }
        if let Some(existing) = self.backtest_evidence(&record.backtest_id)? {
            if existing.thesis_id != record.thesis_id
                || existing.run_id_a != record.run_id_a
                || existing.run_id_b != record.run_id_b
            {
                return Err(StoreError::InvalidBacktestEvidence);
            }
            return Ok(());
        }
        self.connection.execute(
            "INSERT INTO nip_backtest_evidence
                (backtest_id, thesis_id, run_id_a, run_id_b, config_fingerprint,
                 metrics_a_json, metrics_b_json, delta_json, verdict,
                 could_not_run_reason, recorded_at, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                record.backtest_id,
                record.thesis_id,
                record.run_id_a,
                record.run_id_b,
                record.config_fingerprint,
                serde_json::to_string(&record.metrics_a).map_err(StoreError::SnapshotJson)?,
                serde_json::to_string(&record.metrics_b).map_err(StoreError::SnapshotJson)?,
                serde_json::to_string(&record.delta).map_err(StoreError::SnapshotJson)?,
                BacktestVerdict::as_str(record.verdict),
                record.could_not_run_reason,
                record.recorded_at,
                record.source,
            ],
        )?;
        Ok(())
    }

    pub fn backtest_evidence(
        &self,
        backtest_id: &str,
    ) -> Result<Option<BacktestEvidenceRecord>, StoreError> {
        self.connection
            .query_row(
                "SELECT backtest_id, thesis_id, run_id_a, run_id_b, config_fingerprint,
                        metrics_a_json, metrics_b_json, delta_json, verdict,
                        could_not_run_reason, recorded_at, source
                 FROM nip_backtest_evidence WHERE backtest_id = ?",
                params![backtest_id],
                backtest_evidence_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn backtest_evidence_for_thesis(
        &self,
        thesis_id: &str,
    ) -> Result<Vec<BacktestEvidenceRecord>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT backtest_id, thesis_id, run_id_a, run_id_b, config_fingerprint,
                    metrics_a_json, metrics_b_json, delta_json, verdict,
                    could_not_run_reason, recorded_at, source
             FROM nip_backtest_evidence WHERE thesis_id = ?
             ORDER BY recorded_at DESC, backtest_id",
        )?;
        Ok(statement
            .query_map(params![thesis_id], backtest_evidence_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn save_embedding_manifest(
        &mut self,
        manifest: &EmbeddingIndexManifest,
    ) -> Result<(), StoreError> {
        self.connection.execute(
            "INSERT INTO nip_embedding_indexes
             (index_id, model_id, model_revision, dimensions, chunking_version, collection_name,
              status, event_count, created_at, completed_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (index_id) DO UPDATE SET status = excluded.status,
                event_count = excluded.event_count, completed_at = excluded.completed_at",
            params![
                manifest.index_id,
                manifest.model_id,
                manifest.model_revision,
                manifest.dimensions as i32,
                manifest.chunking_version,
                manifest.collection_name,
                manifest.status,
                manifest.event_count as i32,
                manifest.created_at,
                manifest.completed_at
            ],
        )?;
        Ok(())
    }

    pub fn embedding_manifests(&self) -> Result<Vec<EmbeddingIndexManifest>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT index_id, model_id, model_revision, dimensions, chunking_version,
                    collection_name, status, event_count, created_at, completed_at
             FROM nip_embedding_indexes ORDER BY created_at DESC, index_id",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(EmbeddingIndexManifest {
                index_id: row.get(0)?,
                model_id: row.get(1)?,
                model_revision: row.get(2)?,
                dimensions: row.get::<_, i32>(3)?.max(0) as u32,
                chunking_version: row.get(4)?,
                collection_name: row.get(5)?,
                status: row.get(6)?,
                event_count: row.get::<_, i32>(7)?.max(0) as u32,
                created_at: row.get(8)?,
                completed_at: row.get(9)?,
            })
        })?;
        rows.collect::<duckdb::Result<Vec<_>>>()
            .map_err(StoreError::from)
    }

    pub fn replace_clusters(&mut self, clusters: &[NarrativeCluster]) -> Result<(), StoreError> {
        // DuckDB checks a parent delete against the rows that still reference
        // it and does not account for children removed earlier in the same
        // transaction, so clearing memberships and clusters together fails on
        // every rebuild after the first. Clear the memberships in their own
        // transaction first.
        {
            let transaction = self.connection.transaction()?;
            transaction.execute("DELETE FROM nip_cluster_memberships", [])?;
            transaction.commit()?;
        }
        let transaction = self.connection.transaction()?;
        transaction.execute("DELETE FROM nip_narrative_clusters", [])?;
        for cluster in clusters {
            transaction.execute(
                "INSERT INTO nip_narrative_clusters
                 (cluster_id, derivation_run_id, label, algorithm_version, member_count, created_at)
                 VALUES (?, ?, ?, ?, ?, ?)",
                params![
                    cluster.cluster_id,
                    cluster.derivation_run_id,
                    cluster.label,
                    cluster.algorithm_version,
                    cluster.member_count as i32,
                    cluster.created_at
                ],
            )?;
            for member in &cluster.members {
                transaction.execute(
                    "INSERT INTO nip_cluster_memberships
                     (derivation_run_id, cluster_id, event_id, similarity_millis, rank)
                     VALUES (?, ?, ?, ?, ?)",
                    params![
                        cluster.derivation_run_id,
                        cluster.cluster_id,
                        member.event_id.as_str(),
                        member.similarity_millis as i32,
                        member.rank as i32
                    ],
                )?;
            }
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn clusters(&self) -> Result<Vec<NarrativeCluster>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT cluster_id, derivation_run_id, label, algorithm_version, member_count, created_at
             FROM nip_narrative_clusters ORDER BY derivation_run_id, cluster_id",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i32>(4)?,
                row.get(5)?,
            ))
        })?;
        let mut clusters = Vec::new();
        for row in rows {
            let (cluster_id, run, label, algorithm, count, created_at) = row?;
            let mut members_statement = self.connection.prepare(
                "SELECT event_id, similarity_millis, rank FROM nip_cluster_memberships
                 WHERE derivation_run_id = ? AND cluster_id = ? ORDER BY rank, event_id",
            )?;
            let members = members_statement
                .query_map(params![run, cluster_id], |member| {
                    Ok(NarrativeClusterMember {
                        event_id: nip_domain::EventId::new(member.get::<_, String>(0)?).map_err(
                            |_| {
                                duckdb::Error::ToSqlConversionFailure(Box::new(
                                    std::io::Error::other("invalid event id"),
                                ))
                            },
                        )?,
                        similarity_millis: member.get::<_, i32>(1)?.clamp(0, 1000) as u16,
                        rank: member.get::<_, i32>(2)?.max(0) as u32,
                    })
                })?
                .collect::<duckdb::Result<Vec<_>>>()?;
            clusters.push(NarrativeCluster {
                cluster_id,
                derivation_run_id: run,
                label,
                algorithm_version: algorithm,
                member_count: count.max(0) as u32,
                created_at,
                members,
            });
        }
        Ok(clusters)
    }

    pub fn save_graph(&mut self, graph: &NarrativeGraph) -> Result<(), StoreError> {
        self.connection.execute(
            "INSERT INTO nip_graph_projections (graph_id, derivation_run_id, algorithm_version, created_at, graph_json)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (graph_id) DO UPDATE SET derivation_run_id = excluded.derivation_run_id,
                algorithm_version = excluded.algorithm_version, created_at = excluded.created_at,
                graph_json = excluded.graph_json",
            params![
                graph.graph_id,
                graph.derivation_run_id,
                graph.algorithm_version,
                graph.created_at,
                serde_json::to_string(graph)?
            ],
        )?;
        Ok(())
    }

    pub fn latest_graph(&self) -> Result<Option<NarrativeGraph>, StoreError> {
        let value: Option<String> = self
            .connection
            .query_row(
                "SELECT graph_json FROM nip_graph_projections ORDER BY created_at DESC, graph_id DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        value
            .map(|json| serde_json::from_str(&json).map_err(StoreError::SnapshotJson))
            .transpose()
    }

    pub fn acquisition_title_for_event(
        &self,
        event_id: &str,
    ) -> Result<Option<String>, StoreError> {
        self.connection
            .query_row(
                "SELECT title FROM nip_acquisition_items WHERE event_id = ?",
                params![event_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn event(&self, event_id: &str) -> Result<Option<EventRecord>, StoreError> {
        self.connection
            .query_row(
                "SELECT event_id, source_id, source_native_id, canonical_url, content_hash,
                    content_text, published_at, source_updated_at, captured_at, ingested_at,
                    revision_of, extraction_tier, review_status
             FROM nip_events WHERE event_id = ?",
                params![event_id],
                raw_event_from_row,
            )
            .optional()?
            .map(TryInto::try_into)
            .transpose()
    }

    /// Validate all retained evidence spans for an exact canonical claim against
    /// the source event or its retained acquisition transcript. Event refs alone do not carry an exact span.
    pub fn video_evidence_span_valid(&self, kind: &str, id: &str) -> Result<bool, StoreError> {
        if kind != "claim" {
            return Ok(false);
        }
        let mut statement = self.connection.prepare(
            "SELECT e.content_text, t.transcript_text, ce.quote, ce.start_offset, ce.end_offset
             FROM nip_claim_evidence ce
             JOIN nip_events e ON e.event_id = ce.event_id
             LEFT JOIN nip_acquisition_transcripts t ON t.event_id = e.event_id
             WHERE ce.claim_id = ? ORDER BY ce.event_id",
        )?;
        let rows = statement.query_map(params![id], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i32>>(3)?,
                row.get::<_, Option<i32>>(4)?,
            ))
        })?;
        let mut found = false;
        for row in rows {
            let (source, transcript, quote, start, end) = row?;
            found = true;
            let (Some(quote), Some(start), Some(end)) = (quote, start, end) else {
                return Ok(false);
            };
            let (Ok(start), Ok(end)) = (usize::try_from(start), usize::try_from(end)) else {
                return Ok(false);
            };
            if ![source.as_deref(), transcript.as_deref()]
                .into_iter()
                .flatten()
                .any(|text| Self::unicode_character_span_matches(text, &quote, start, end))
            {
                return Ok(false);
            }
        }
        Ok(found)
    }

    fn unicode_character_span_matches(source: &str, quote: &str, start: usize, end: usize) -> bool {
        let character_count = source.chars().count();
        if start >= end || end > character_count {
            return false;
        }
        let start_byte = source.char_indices().nth(start).map(|(byte, _)| byte);
        let end_byte = if end == character_count {
            Some(source.len())
        } else {
            source.char_indices().nth(end).map(|(byte, _)| byte)
        };
        match (start_byte, end_byte) {
            (Some(start_byte), Some(end_byte)) => source.get(start_byte..end_byte) == Some(quote),
            _ => false,
        }
    }

    pub fn save_video_project(&mut self, project: &VideoProject) -> Result<(), StoreError> {
        if project.project_id.trim().is_empty()
            || project.title.trim().is_empty()
            || project.language.trim().is_empty()
            || project.target_platform.trim().is_empty()
            || project.revision == 0
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let expected = project.revision.saturating_sub(1);
        let current: Option<i32> = transaction
            .query_row(
                "SELECT revision FROM video_project_heads WHERE project_id = ?",
                params![project.project_id],
                |row| row.get(0),
            )
            .optional()?;
        if current.unwrap_or(0) != expected as i32 {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_projects
                (project_id, revision, title, language, target_platform, target_duration_ms,
                 audience, style_profile, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                project.project_id,
                project.revision as i32,
                project.title,
                project.language,
                project.target_platform,
                project.target_duration_ms.map(|value| value as i64),
                project.audience,
                project.style_profile,
                video_project_status_as_str(project.status),
                project.created_at,
                project.updated_at,
            ],
        )?;
        transaction.execute(
            "INSERT INTO video_project_heads (project_id, revision, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT (project_id) DO UPDATE SET revision = excluded.revision,
                 updated_at = excluded.updated_at",
            params![
                project.project_id,
                project.revision as i32,
                project.updated_at
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn video_project(&self, project_id: &str) -> Result<Option<VideoProject>, StoreError> {
        self.connection
            .query_row(
                "SELECT p.project_id, p.revision, p.title, p.language, p.target_platform,
                        p.target_duration_ms, p.audience, p.style_profile, p.status,
                        p.created_at, p.updated_at
                 FROM video_projects p
                 JOIN video_project_heads h ON h.project_id = p.project_id AND h.revision = p.revision
                 WHERE p.project_id = ?",
                params![project_id],
                raw_video_project_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn video_projects(&self) -> Result<Vec<VideoProject>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT p.project_id, p.revision, p.title, p.language, p.target_platform,
                    p.target_duration_ms, p.audience, p.style_profile, p.status,
                    p.created_at, p.updated_at
             FROM video_projects p
             JOIN video_project_heads h ON h.project_id = p.project_id AND h.revision = p.revision
             ORDER BY p.updated_at DESC, p.project_id",
        )?;
        Ok(statement
            .query_map([], raw_video_project_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    /// Delete a Video project and its dependent production metadata atomically.
    /// Canonical NIP records and global/ownership-ambiguous media and job rows
    /// are deliberately retained.
    pub fn delete_video_project(
        &mut self,
        project_id: &str,
        confirmation_name: &str,
    ) -> Result<VideoProjectDeleteResult, StoreError> {
        let tx = self.connection.transaction()?;
        let title: Option<String> = tx
            .query_row(
                "SELECT p.title FROM video_projects p
                 JOIN video_project_heads h
                   ON h.project_id = p.project_id AND h.revision = p.revision
                 WHERE p.project_id = ?",
                params![project_id],
                |row| row.get(0),
            )
            .optional()?;
        let title = title.ok_or(StoreError::VideoProjectNotFound)?;
        if title != confirmation_name {
            return Err(StoreError::VideoProjectConfirmationMismatch);
        }

        // Jobs have no reliable project ownership column. Refuse deletion if
        // any are active rather than risking removal of inputs they may use.
        let has_active_jobs: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_jobs WHERE status IN ('queued', 'running'))",
            [],
            |row| row.get(0),
        )?;
        if has_active_jobs {
            return Err(StoreError::ActiveVideoJobs);
        }

        // Remove project request mappings only where their owning QA report is
        // unambiguously associated with this project. Other request/job history
        // remains because it carries no reliable project key.
        tx.execute(
            "DELETE FROM video_qa_run_requests
             WHERE report_id IN (SELECT report_id FROM video_qa_reports_v2 WHERE project_id = ?)",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_qa_reports_v2 WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_qa_reports WHERE project_id = ?",
            params![project_id],
        )?;

        // Project export files/evidence are children of the matching manifest.
        tx.execute(
            "DELETE FROM video_export_manifest_files
             WHERE manifest_id IN (SELECT manifest_id FROM video_export_manifests WHERE project_id = ?)",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_export_manifest_evidence
             WHERE manifest_id IN (SELECT manifest_id FROM video_export_manifests WHERE project_id = ?)",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_export_manifests WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_export_manifests_v1 WHERE project_id = ?",
            params![project_id],
        )?;

        // Remove associations/lineage rows only when the upstream artifact is
        // an exact project-owned visual spec, scene, or shot revision. Asset
        // records and their binary files remain global and untouched.
        tx.execute(
            "DELETE FROM video_shot_assets WHERE EXISTS (
                SELECT 1 FROM video_shots sh
                JOIN video_scenes sc ON sc.scene_id = sh.scene_id
                JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND sh.shot_id = video_shot_assets.shot_id
                  AND sh.revision = video_shot_assets.shot_revision
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_asset_lineage l WHERE
                (l.upstream_kind = 'visual_spec' AND EXISTS (
                    SELECT 1 FROM video_visual_specs v WHERE v.project_id = ?
                      AND v.spec_id = l.upstream_id AND v.revision = l.upstream_revision
                )) OR
                (l.upstream_kind = 'scene' AND EXISTS (
                    SELECT 1 FROM video_scenes sc
                    JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                    JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                    JOIN video_episodes e ON e.episode_id = n.episode_id
                    WHERE e.project_id = ? AND sc.scene_id = l.upstream_id
                      AND sc.revision = l.upstream_revision
                )) OR
                (l.upstream_kind = 'shot' AND EXISTS (
                    SELECT 1 FROM video_shots sh
                    JOIN video_scenes sc ON sc.scene_id = sh.scene_id
                    JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                    JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                    JOIN video_episodes e ON e.episode_id = n.episode_id
                    WHERE e.project_id = ? AND sh.shot_id = l.upstream_id
                      AND sh.revision = l.upstream_revision
                ))",
            params![project_id, project_id, project_id],
        )?;
        tx.execute(
            "DELETE FROM video_export_asset_lineage_v1 l WHERE
                (l.upstream_kind = 'visual_spec' AND EXISTS (
                    SELECT 1 FROM video_visual_specs v WHERE v.project_id = ?
                      AND v.spec_id = l.upstream_id AND v.revision = l.upstream_revision
                )) OR
                (l.upstream_kind = 'scene' AND EXISTS (
                    SELECT 1 FROM video_scenes sc
                    JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                    JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                    JOIN video_episodes e ON e.episode_id = n.episode_id
                    WHERE e.project_id = ? AND sc.scene_id = l.upstream_id
                      AND sc.revision = l.upstream_revision
                )) OR
                (l.upstream_kind = 'shot' AND EXISTS (
                    SELECT 1 FROM video_shots sh
                    JOIN video_scenes sc ON sc.scene_id = sh.scene_id
                    JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                    JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                    JOIN video_episodes e ON e.episode_id = n.episode_id
                    WHERE e.project_id = ? AND sh.shot_id = l.upstream_id
                      AND sh.revision = l.upstream_revision
                ))",
            params![project_id, project_id, project_id],
        )?;

        // The audio cue is project-keyed even though the referenced asset is
        // global. Its project-specific cue row is safe to remove.
        tx.execute(
            "DELETE FROM video_audio_cues WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_timelines WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_edl_timelines WHERE project_id = ?",
            params![project_id],
        )?;

        // Project-owned graph metadata and evidence are deleted from leaf to
        // root. Evidence IDs here are only keys to Video evidence-reference
        // rows; no NIP event or claim table is ever a delete target.
        tx.execute(
            "DELETE FROM video_shot_evidence WHERE EXISTS (
                SELECT 1 FROM video_shots sh
                JOIN video_scenes sc ON sc.scene_id = sh.scene_id
                JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND sh.shot_id = video_shot_evidence.shot_id
                  AND sh.revision = video_shot_evidence.shot_revision
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_scene_evidence WHERE EXISTS (
                SELECT 1 FROM video_scenes sc
                JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND sc.scene_id = video_scene_evidence.scene_id
                  AND sc.revision = video_scene_evidence.scene_revision
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_narrative_evidence WHERE EXISTS (
                SELECT 1 FROM video_narratives n
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND n.narrative_id = video_narrative_evidence.narrative_id
                  AND n.revision = video_narrative_evidence.narrative_revision
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_episode_evidence WHERE EXISTS (
                SELECT 1 FROM video_episodes e WHERE e.project_id = ?
                  AND e.episode_id = video_episode_evidence.episode_id
                  AND e.revision = video_episode_evidence.episode_revision
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_shots WHERE EXISTS (
                SELECT 1 FROM video_scenes sc
                JOIN video_storyboards sb ON sb.storyboard_id = sc.storyboard_id
                JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND sc.scene_id = video_shots.scene_id
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_scenes WHERE EXISTS (
                SELECT 1 FROM video_storyboards sb
                JOIN video_narratives n ON n.narrative_id = sb.narrative_id
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND sb.storyboard_id = video_scenes.storyboard_id
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_storyboards WHERE EXISTS (
                SELECT 1 FROM video_narratives n
                JOIN video_episodes e ON e.episode_id = n.episode_id
                WHERE e.project_id = ? AND n.narrative_id = video_storyboards.narrative_id
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_narratives WHERE EXISTS (
                SELECT 1 FROM video_episodes e WHERE e.project_id = ?
                  AND e.episode_id = video_narratives.episode_id
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_visual_spec_sources WHERE EXISTS (
                SELECT 1 FROM video_visual_specs v WHERE v.project_id = ?
                  AND v.spec_id = video_visual_spec_sources.spec_id
                  AND v.revision = video_visual_spec_sources.spec_revision
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_visual_specs WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_episode_heads WHERE episode_id IN (
                SELECT episode_id FROM video_episodes WHERE project_id = ?
             )",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_episodes WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_project_heads WHERE project_id = ?",
            params![project_id],
        )?;
        tx.execute(
            "DELETE FROM video_projects WHERE project_id = ?",
            params![project_id],
        )?;
        tx.commit()?;

        Ok(VideoProjectDeleteResult {
            project_id: project_id.to_owned(),
            deleted: true,
            retained_global_media_and_job_history: true,
            retention_note: "Project-owned Video metadata and references were removed. Global video_assets, binary media files, video_jobs, and video_workflows were retained; global media/job history may remain.".to_owned(),
        })
    }

    pub fn save_video_asset(&mut self, asset: &VideoAsset) -> Result<(), StoreError> {
        self.save_video_asset_with_lineage(asset, &[])
    }

    pub fn save_video_asset_with_lineage(
        &mut self,
        asset: &VideoAsset,
        lineage: &[VideoAssetLineage],
    ) -> Result<(), StoreError> {
        if asset.asset_id.trim().is_empty()
            || asset.revision == 0
            || asset.asset_kind.trim().is_empty()
            || asset.provider.trim().is_empty()
            || asset.license_state.trim().is_empty()
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        if lineage
            .iter()
            .any(|link| link.asset_id != asset.asset_id || link.asset_revision != asset.revision)
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let current: Option<i32> = transaction.query_row(
            "SELECT MAX(revision) FROM video_assets WHERE asset_id = ?",
            params![asset.asset_id],
            |row| row.get(0),
        )?;
        if current.is_some_and(|revision| asset.revision as i32 <= revision) {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_assets
                (asset_id, revision, asset_kind, relative_path, mime_type, content_hash, width, height, duration_ms,
                 provider, workflow_id, model, reproducibility, capability_state, license_state, job_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                asset.asset_id,
                asset.revision as i32,
                asset.asset_kind,
                asset.relative_path,
                asset.mime_type,
                asset.content_hash,
                asset.width.map(|value| value as i32),
                asset.height.map(|value| value as i32),
                asset.duration_ms.map(|value| value as i64),
                asset.provider,
                asset.workflow_id,
                asset.model,
                asset.reproducibility,
                asset.capability_state,
                asset.license_state,
                asset.job_id,
                asset.created_at,
            ],
        )?;
        for link in lineage {
            Self::save_video_asset_lineage_on(&transaction, link)?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn video_assets(&self, limit: u32) -> Result<Vec<VideoAsset>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT a.asset_id, a.revision, a.asset_kind, a.relative_path, a.mime_type, a.content_hash,
                    a.width, a.height, a.duration_ms, a.provider, a.workflow_id, a.model,
                    a.reproducibility, a.capability_state, a.license_state, a.job_id, a.created_at
             FROM video_assets a
             JOIN (SELECT asset_id, MAX(revision) revision FROM video_assets GROUP BY asset_id) h
               ON h.asset_id = a.asset_id AND h.revision = a.revision
             ORDER BY a.created_at DESC LIMIT ?",
        )?;
        Ok(statement
            .query_map(
                params![limit.clamp(1, 500) as i32],
                raw_video_asset_from_row,
            )?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    /// Assets whose lineage reaches a VisualSpec owned by the project (and
    /// optionally the episode). Assets have no project column of their own, so
    /// the saved spec lineage is the authoritative scoping path.
    pub fn video_project_assets(
        &self,
        project_id: &str,
        episode_id: Option<&str>,
        limit: u32,
    ) -> Result<Vec<VideoAsset>, StoreError> {
        let episode_filter = if episode_id.is_some() {
            " AND s.episode_id = ?"
        } else {
            ""
        };
        let sql = format!(
            "SELECT DISTINCT a.asset_id, a.revision, a.asset_kind, a.relative_path, a.mime_type, a.content_hash,
                    a.width, a.height, a.duration_ms, a.provider, a.workflow_id, a.model,
                    a.reproducibility, a.capability_state, a.license_state, a.job_id, a.created_at
             FROM video_assets a
             JOIN (SELECT asset_id, MAX(revision) revision FROM video_assets GROUP BY asset_id) h
               ON h.asset_id = a.asset_id AND h.revision = a.revision
             JOIN video_asset_lineage l
               ON l.asset_id = a.asset_id AND l.asset_revision = a.revision
             JOIN video_visual_specs s
               ON s.spec_id = l.upstream_id AND s.revision = l.upstream_revision
             WHERE l.upstream_kind = 'visual_spec' AND s.project_id = ?{episode_filter}
             ORDER BY a.created_at DESC LIMIT ?"
        );
        let mut statement = self.connection.prepare(&sql)?;
        let limit = limit.clamp(1, 500) as i32;
        let rows = match episode_id {
            Some(episode_id) => statement.query_map(
                params![project_id, episode_id, limit],
                raw_video_asset_from_row,
            )?,
            None => statement.query_map(params![project_id, limit], raw_video_asset_from_row)?,
        };
        Ok(rows.collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn save_video_asset_lineage(
        &mut self,
        lineage: &VideoAssetLineage,
    ) -> Result<(), StoreError> {
        Self::save_video_asset_lineage_on(&self.connection, lineage)
    }

    fn save_video_asset_lineage_on(
        connection: &Connection,
        lineage: &VideoAssetLineage,
    ) -> Result<(), StoreError> {
        if lineage.asset_id.trim().is_empty()
            || lineage.asset_revision == 0
            || lineage.upstream_id.trim().is_empty()
            || lineage.relationship.trim().is_empty()
            || lineage.relationship.len() > 128
            || lineage
                .input_hash
                .as_ref()
                .is_some_and(|hash| hash.trim().is_empty())
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let asset_exists: bool = connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_assets WHERE asset_id = ? AND revision = ?)",
            params![lineage.asset_id, lineage.asset_revision as i32],
            |row| row.get(0),
        )?;
        if !asset_exists {
            return Err(StoreError::InvalidVideoRecord);
        }

        match lineage.upstream_kind {
            VideoAssetUpstreamKind::Event | VideoAssetUpstreamKind::Claim => {
                if lineage.upstream_revision.is_some() {
                    return Err(StoreError::InvalidVideoRecord);
                }
                validate_video_evidence(
                    connection,
                    lineage.upstream_kind.as_str(),
                    1,
                    &VideoEvidenceRef {
                        evidence_kind: lineage.upstream_kind.as_str().into(),
                        evidence_id: lineage.upstream_id.clone(),
                        start_offset: None,
                        end_offset: None,
                        quote: None,
                    },
                )?;
            }
            VideoAssetUpstreamKind::VisualSpec
            | VideoAssetUpstreamKind::Asset
            | VideoAssetUpstreamKind::Scene
            | VideoAssetUpstreamKind::Shot => {
                let revision = lineage
                    .upstream_revision
                    .filter(|revision| *revision > 0)
                    .ok_or(StoreError::InvalidVideoRecord)?;
                let (table, id_column): (&str, &str) = match lineage.upstream_kind {
                    VideoAssetUpstreamKind::VisualSpec => ("video_visual_specs", "spec_id"),
                    VideoAssetUpstreamKind::Asset => ("video_assets", "asset_id"),
                    VideoAssetUpstreamKind::Scene => ("video_scenes", "scene_id"),
                    VideoAssetUpstreamKind::Shot => ("video_shots", "shot_id"),
                    _ => unreachable!(),
                };
                let sql = format!(
                    "SELECT EXISTS(SELECT 1 FROM {table} WHERE {id_column} = ? AND revision = ?)"
                );
                let upstream_exists: bool = connection.query_row(
                    &sql,
                    params![lineage.upstream_id, revision as i32],
                    |row| row.get(0),
                )?;
                if !upstream_exists {
                    return Err(StoreError::InvalidVideoRecord);
                }
                if lineage.upstream_kind == VideoAssetUpstreamKind::Asset {
                    let mut pending = vec![(lineage.upstream_id.clone(), revision)];
                    let mut visited = HashSet::new();
                    while let Some((asset_id, asset_revision)) = pending.pop() {
                        if asset_id == lineage.asset_id && asset_revision == lineage.asset_revision
                        {
                            return Err(StoreError::InvalidVideoRecord);
                        }
                        if !visited.insert((asset_id.clone(), asset_revision)) {
                            continue;
                        }
                        let mut statement = connection.prepare(
                            "SELECT upstream_id, upstream_revision FROM video_asset_lineage
                             WHERE asset_id = ? AND asset_revision = ? AND upstream_kind = 'asset'
                               AND upstream_revision IS NOT NULL",
                        )?;
                        let parents = statement
                            .query_map(params![asset_id, asset_revision as i32], |row| {
                                Ok((
                                    row.get::<_, String>(0)?,
                                    row.get::<_, i32>(1)?.max(0) as u32,
                                ))
                            })?
                            .collect::<duckdb::Result<Vec<_>>>()?;
                        pending.extend(parents);
                    }
                }
            }
        }

        connection.execute(
            "INSERT INTO video_asset_lineage
                (asset_id, asset_revision, upstream_kind, upstream_id, upstream_revision, relationship, input_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (asset_id, asset_revision, upstream_kind, upstream_id, relationship) DO NOTHING",
            params![
                lineage.asset_id,
                lineage.asset_revision as i32,
                lineage.upstream_kind.as_str(),
                lineage.upstream_id,
                lineage.upstream_revision.map(|value| value as i32),
                lineage.relationship,
                lineage.input_hash,
                lineage.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn video_asset_lineage(
        &self,
        asset_id: &str,
        asset_revision: u32,
    ) -> Result<Vec<VideoAssetLineage>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT asset_id, asset_revision, upstream_kind, upstream_id, upstream_revision,
                    relationship, input_hash, created_at
             FROM video_asset_lineage WHERE asset_id = ? AND asset_revision = ?
             ORDER BY upstream_kind, upstream_id, relationship",
        )?;
        Ok(statement
            .query_map(params![asset_id, asset_revision as i32], |row| {
                let kind: String = row.get(2)?;
                let upstream_kind = VideoAssetUpstreamKind::parse(&kind).ok_or_else(|| {
                    duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                        "invalid Video asset-lineage kind",
                    )))
                })?;
                Ok(VideoAssetLineage {
                    asset_id: row.get(0)?,
                    asset_revision: row.get::<_, i32>(1)?.max(0) as u32,
                    upstream_kind,
                    upstream_id: row.get(3)?,
                    upstream_revision: row
                        .get::<_, Option<i32>>(4)?
                        .map(|value| value.max(0) as u32),
                    relationship: row.get(5)?,
                    input_hash: row.get(6)?,
                    created_at: row.get(7)?,
                })
            })?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn save_video_workflow(&mut self, workflow: &VideoWorkflow) -> Result<(), StoreError> {
        if workflow.workflow_id.trim().is_empty()
            || workflow.revision == 0
            || workflow.capability.trim().is_empty()
            || workflow.provider_adapter.trim().is_empty()
            || workflow.schema_version.trim().is_empty()
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let current: Option<i32> = self.connection.query_row(
            "SELECT MAX(revision) FROM video_workflows WHERE workflow_id = ?",
            params![workflow.workflow_id],
            |row| row.get(0),
        )?;
        if current.is_some_and(|revision| workflow.revision as i32 <= revision) {
            return Err(StoreError::InvalidVideoRecord);
        }
        self.connection.execute(
            "INSERT INTO video_workflows
                (workflow_id, revision, capability, provider_adapter, schema_version, model_identity, parameters_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                workflow.workflow_id,
                workflow.revision as i32,
                workflow.capability,
                workflow.provider_adapter,
                workflow.schema_version,
                workflow.model_identity,
                serde_json::to_string(&workflow.parameters)?,
                workflow.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn video_workflows(&self) -> Result<Vec<VideoWorkflow>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT workflow_id, revision, capability, provider_adapter, schema_version, model_identity, parameters_json, created_at
             FROM video_workflows ORDER BY capability, workflow_id, revision DESC",
        )?;
        Ok(statement
            .query_map([], raw_video_workflow_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn save_video_visual_spec(&mut self, spec: &VideoVisualSpec) -> Result<(), StoreError> {
        if spec.spec_id.trim().is_empty()
            || spec.revision == 0
            || spec.schema_version.trim().is_empty()
            || spec.project_id.trim().is_empty()
            || spec.episode_id.trim().is_empty()
            || spec.duration_ms == 0
            || spec.width == 0
            || spec.height == 0
            || spec.fps == 0
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let current: Option<i32> = self.connection.query_row(
            "SELECT MAX(revision) FROM video_visual_specs WHERE spec_id = ?",
            params![spec.spec_id],
            |row| row.get(0),
        )?;
        if current.is_some_and(|revision| spec.revision as i32 <= revision) {
            return Err(StoreError::InvalidVideoRecord);
        }
        for source in &spec.sources {
            if source.source_id.trim().is_empty()
                || matches!((source.start_offset, source.end_offset), (Some(start), Some(end)) if start > end)
            {
                return Err(StoreError::InvalidVideoEvidence);
            }
            // Event/claim refs are span-checked; backtest/thesis refs are
            // id refs that must resolve to a recorded backtest/thesis
            // (revamp §d.2: validate, don't accept any string). Transcript
            // spans and signal snapshots have no resolution table and keep
            // their existing behaviour.
            if matches!(
                source.source_kind,
                VideoVisualSourceKind::Event
                    | VideoVisualSourceKind::Claim
                    | VideoVisualSourceKind::Backtest
                    | VideoVisualSourceKind::Thesis
            ) {
                validate_video_evidence(
                    &self.connection,
                    "visual-spec",
                    1,
                    &VideoEvidenceRef {
                        evidence_kind: source.source_kind.as_str().into(),
                        evidence_id: source.source_id.clone(),
                        start_offset: source.start_offset,
                        end_offset: source.end_offset,
                        quote: source.quote.clone(),
                    },
                )?;
            }
        }
        let spec_json = serde_json::to_string(spec)?;
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO video_visual_specs
                (spec_id, revision, schema_version, project_id, episode_id, scene_id, shot_id,
                 template, spec_json, deterministic, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                spec.spec_id,
                spec.revision as i32,
                spec.schema_version,
                spec.project_id,
                spec.episode_id,
                spec.scene_id,
                spec.shot_id,
                spec.template.as_str(),
                spec_json,
                spec.deterministic,
                spec.created_at,
            ],
        )?;
        for source in &spec.sources {
            transaction.execute(
                "INSERT INTO video_visual_spec_sources
                    (spec_id, spec_revision, source_kind, source_id, source_revision, start_offset, end_offset, quote)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    spec.spec_id,
                    spec.revision as i32,
                    source.source_kind.as_str(),
                    source.source_id,
                    source.source_revision.map(|value| value as i32).unwrap_or(-1),
                    source.start_offset.map(|value| value as i32).unwrap_or(-1),
                    source.end_offset.map(|value| value as i32).unwrap_or(-1),
                    source.quote,
                ],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn video_visual_spec(
        &self,
        spec_id: &str,
        revision: u32,
    ) -> Result<Option<VideoVisualSpec>, StoreError> {
        let mut spec: Option<VideoVisualSpec> = self
            .connection
            .query_row(
                "SELECT spec_json FROM video_visual_specs WHERE spec_id = ? AND revision = ?",
                params![spec_id, revision as i32],
                |row| {
                    let text: String = row.get(0)?;
                    serde_json::from_str(&text).map_err(|error| {
                        duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                            error.to_string(),
                        )))
                    })
                },
            )
            .optional()?;
        if let Some(value) = spec.as_mut() {
            let mut statement = self.connection.prepare(
                "SELECT source_kind, source_id, source_revision, start_offset, end_offset, quote
                 FROM video_visual_spec_sources WHERE spec_id = ? AND spec_revision = ?
                 ORDER BY source_kind, source_id",
            )?;
            value.sources = statement
                .query_map(params![spec_id, revision as i32], |row| {
                    Ok(VideoVisualSource {
                        source_kind: VideoVisualSourceKind::parse(&row.get::<_, String>(0)?)
                            .ok_or_else(|| {
                                duckdb::Error::ToSqlConversionFailure(Box::new(
                                    std::io::Error::other("invalid visual source kind"),
                                ))
                            })?,
                        source_id: row.get(1)?,
                        source_revision: row.get::<_, i32>(2)?.try_into().ok(),
                        start_offset: row.get::<_, i32>(3)?.try_into().ok(),
                        end_offset: row.get::<_, i32>(4)?.try_into().ok(),
                        quote: row.get(5)?,
                    })
                })?
                .collect::<duckdb::Result<Vec<_>>>()?;
        }
        Ok(spec)
    }

    pub fn video_visual_specs(&self, limit: u32) -> Result<Vec<VideoVisualSpec>, StoreError> {
        let ids = {
            let mut statement = self.connection.prepare(
                "SELECT spec_id, revision FROM video_visual_specs
                 ORDER BY created_at DESC LIMIT ?",
            )?;
            statement
                .query_map(params![limit.clamp(1, 500) as i32], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)? as u32))
                })?
                .collect::<duckdb::Result<Vec<_>>>()?
        };
        ids.into_iter()
            .map(|(spec_id, revision)| {
                self.video_visual_spec(&spec_id, revision)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    /// Latest VisualSpec revision per scene for the episode's most recent
    /// storyboard, in scene order. Used to rebuild the render list after the
    /// workspace is reopened instead of relying on in-memory state. Scoping to
    /// the newest storyboard avoids replaying slides from superseded builds.
    pub fn video_episode_visual_specs(
        &self,
        project_id: &str,
        episode_id: &str,
    ) -> Result<Vec<VideoVisualSpec>, StoreError> {
        let ids = {
            let mut statement = self.connection.prepare(
                "WITH latest_narrative AS (
                     SELECT narrative_id FROM video_narratives
                     WHERE episode_id = ?
                     ORDER BY updated_at DESC, created_at DESC LIMIT 1
                 ), latest_storyboard AS (
                     SELECT sb.storyboard_id FROM video_storyboards sb
                     JOIN latest_narrative n ON n.narrative_id = sb.narrative_id
                     ORDER BY sb.updated_at DESC, sb.created_at DESC LIMIT 1
                 ), latest_scenes AS (
                     SELECT sc.scene_id, sc.ordinal
                     FROM video_scenes sc
                     JOIN latest_storyboard ls ON ls.storyboard_id = sc.storyboard_id
                     JOIN (SELECT scene_id, MAX(revision) revision FROM video_scenes GROUP BY scene_id) h
                       ON h.scene_id = sc.scene_id AND h.revision = sc.revision
                 )
                 SELECT s.spec_id, s.revision
                 FROM video_visual_specs s
                 JOIN latest_scenes lsc ON lsc.scene_id = s.scene_id
                 JOIN (SELECT spec_id, MAX(revision) revision FROM video_visual_specs GROUP BY spec_id) h
                   ON h.spec_id = s.spec_id AND h.revision = s.revision
                 WHERE s.project_id = ? AND s.episode_id = ?
                 ORDER BY lsc.ordinal, s.created_at, s.spec_id",
            )?;
            statement
                .query_map(params![episode_id, project_id, episode_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)? as u32))
                })?
                .collect::<duckdb::Result<Vec<_>>>()?
        };
        ids.into_iter()
            .map(|(spec_id, revision)| {
                self.video_visual_spec(&spec_id, revision)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    pub fn save_video_export_manifest(
        &mut self,
        manifest: &VideoExportManifest,
    ) -> Result<(), StoreError> {
        if manifest.manifest_id.trim().is_empty()
            || manifest.schema_version.trim().is_empty()
            || manifest.project_id.trim().is_empty()
            || manifest.project_revision == 0
            || manifest.files.is_empty()
            || manifest
                .files
                .iter()
                .any(|file| file.relative_path.trim().is_empty() || file.format.trim().is_empty())
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        for evidence in &manifest.evidence {
            validate_video_evidence(&self.connection, "export-manifest", 1, evidence)?;
        }
        let manifest_json = serde_json::to_string(manifest)?;
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO video_export_manifests
                (manifest_id, schema_version, project_id, project_revision, episode_id, storyboard_id,
                 export_kind, deterministic, manifest_json, content_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                manifest.manifest_id,
                manifest.schema_version,
                manifest.project_id,
                manifest.project_revision as i32,
                manifest.episode_id,
                manifest.storyboard_id,
                manifest.export_kind.as_str(),
                manifest.deterministic,
                manifest_json,
                manifest.content_hash,
                manifest.created_at,
            ],
        )?;
        for file in &manifest.files {
            transaction.execute(
                "INSERT INTO video_export_manifest_files
                    (manifest_id, relative_path, format, content_hash, byte_size, mime_type, width, height, duration_ms)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    manifest.manifest_id,
                    file.relative_path,
                    file.format,
                    file.content_hash,
                    file.byte_size.map(|value| value as i64),
                    file.mime_type,
                    file.width.map(|value| value as i32),
                    file.height.map(|value| value as i32),
                    file.duration_ms.map(|value| value as i64),
                ],
            )?;
        }
        for evidence in &manifest.evidence {
            transaction.execute(
                "INSERT INTO video_export_manifest_evidence
                    (manifest_id, evidence_kind, evidence_id, start_offset, end_offset)
                 VALUES (?, ?, ?, ?, ?)",
                params![
                    manifest.manifest_id,
                    evidence.evidence_kind,
                    evidence.evidence_id,
                    evidence
                        .start_offset
                        .map(|value| value as i32)
                        .unwrap_or(-1),
                    evidence.end_offset.map(|value| value as i32).unwrap_or(-1),
                ],
            )?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub fn video_export_manifest(
        &self,
        manifest_id: &str,
    ) -> Result<Option<VideoExportManifest>, StoreError> {
        let mut manifest: Option<VideoExportManifest> = self
            .connection
            .query_row(
                "SELECT manifest_json FROM video_export_manifests WHERE manifest_id = ?",
                params![manifest_id],
                |row| {
                    let text: String = row.get(0)?;
                    serde_json::from_str(&text).map_err(|error| {
                        duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                            error.to_string(),
                        )))
                    })
                },
            )
            .optional()?;
        if let Some(value) = manifest.as_mut() {
            let mut files = self.connection.prepare(
                "SELECT relative_path, format, content_hash, byte_size, mime_type, width, height, duration_ms
                 FROM video_export_manifest_files WHERE manifest_id = ? ORDER BY relative_path",
            )?;
            value.files = files
                .query_map(params![manifest_id], |row| {
                    Ok(VideoExportFile {
                        relative_path: row.get(0)?,
                        format: row.get(1)?,
                        content_hash: row.get(2)?,
                        byte_size: row
                            .get::<_, Option<i64>>(3)?
                            .map(|value| value.max(0) as u64),
                        mime_type: row.get(4)?,
                        width: row
                            .get::<_, Option<i32>>(5)?
                            .map(|value| value.max(0) as u32),
                        height: row
                            .get::<_, Option<i32>>(6)?
                            .map(|value| value.max(0) as u32),
                        duration_ms: row
                            .get::<_, Option<i64>>(7)?
                            .map(|value| value.max(0) as u64),
                    })
                })?
                .collect::<duckdb::Result<Vec<_>>>()?;
            let mut evidence = self.connection.prepare(
                "SELECT evidence_kind, evidence_id, start_offset, end_offset
                 FROM video_export_manifest_evidence WHERE manifest_id = ?
                 ORDER BY evidence_kind, evidence_id",
            )?;
            value.evidence = evidence
                .query_map(params![manifest_id], |row| {
                    Ok(VideoEvidenceRef {
                        evidence_kind: row.get(0)?,
                        evidence_id: row.get(1)?,
                        start_offset: row.get::<_, i32>(2)?.try_into().ok(),
                        end_offset: row.get::<_, i32>(3)?.try_into().ok(),
                        quote: None,
                    })
                })?
                .collect::<duckdb::Result<Vec<_>>>()?;
        }
        Ok(manifest)
    }

    pub fn video_export_manifests(
        &self,
        limit: u32,
    ) -> Result<Vec<VideoExportManifest>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT manifest_id FROM video_export_manifests ORDER BY created_at DESC LIMIT ?",
        )?;
        let ids = statement
            .query_map(params![limit.clamp(1, 500) as i32], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<duckdb::Result<Vec<_>>>()?;
        ids.into_iter()
            .map(|id| {
                self.video_export_manifest(&id)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    pub fn video_export_run_request(
        &self,
        request_id: &str,
    ) -> Result<Option<(String, String)>, StoreError> {
        self.connection
            .query_row(
                "SELECT payload_hash,job_id FROM video_export_run_requests WHERE request_id=?",
                params![request_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn create_video_export_job(
        &mut self,
        request_id: &str,
        payload_hash: &str,
        job: &VideoJob,
    ) -> Result<(), StoreError> {
        if request_id.trim().is_empty()
            || payload_hash.trim().is_empty()
            || job.operation != "video.export.ffmpeg"
            || !matches!(job.status.as_str(), "queued" | "running")
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO video_jobs
                (job_id,operation,status,input_revision,progress_millis,cancellation_requested,
                 resource_estimate_json,output_manifest_json,safe_error_message,started_at,finished_at,created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                job.job_id, job.operation, job.status, job.input_revision.map(|v| v as i32),
                job.progress_millis as i32, job.cancellation_requested,
                job.resource_estimate.as_ref().map(serde_json::to_string).transpose()?,
                job.output_manifest.as_ref().map(serde_json::to_string).transpose()?,
                job.safe_error_message, job.started_at, job.finished_at, job.created_at,
            ],
        )?;
        transaction.execute(
            "INSERT INTO video_export_run_requests VALUES (?,?,?,?)",
            params![request_id, payload_hash, job.job_id, job.created_at],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// The final file must already have been probed, decoded and hashed. Asset,
    /// lineage, immutable manifest and terminal job become visible together.
    pub fn commit_video_export(
        &mut self,
        manifest: &VideoExportManifestV1,
        asset: &VideoAsset,
        job: &VideoJob,
    ) -> Result<(), StoreError> {
        if manifest.state != "succeeded"
            || manifest.output_asset_ref.id != asset.asset_id
            || manifest.output_asset_ref.revision != asset.revision
            || asset.capability_state != "ready"
            || asset.license_state != "internal_review_only"
            || job.operation != "video.export.ffmpeg"
            || job.status != "succeeded"
            || job.progress_millis != 100_000
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let json = serde_json::to_string(manifest)?;
        let tx = self.connection.transaction()?;
        tx.execute(
            "INSERT INTO video_assets
                (asset_id,revision,asset_kind,relative_path,mime_type,content_hash,width,height,duration_ms,
                 provider,workflow_id,model,reproducibility,capability_state,license_state,job_id,created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                asset.asset_id, asset.revision as i32, asset.asset_kind, asset.relative_path,
                asset.mime_type, asset.content_hash, asset.width.map(|v| v as i32),
                asset.height.map(|v| v as i32), asset.duration_ms.map(|v| v as i64),
                asset.provider, asset.workflow_id, asset.model, asset.reproducibility,
                asset.capability_state, asset.license_state, asset.job_id, asset.created_at,
            ],
        )?;
        for item in &manifest.lineage_refs {
            tx.execute(
                "INSERT INTO video_export_asset_lineage_v1
                    (asset_id,asset_revision,upstream_kind,upstream_id,upstream_revision,relationship,input_hash,created_at)
                 VALUES (?,?,?,?,?,?,?,?)",
                params![
                    asset.asset_id, asset.revision as i32, item.kind, item.id,
                    item.revision.map(|v| v as i32), "produced_from_edl_export",
                    manifest.input_fingerprint, manifest.created_at,
                ],
            )?;
            // Preserve every ref in the export-specific table above, and also
            // project typed kinds into the shared lineage API used by agents.
            if let Some(upstream_kind) = VideoAssetUpstreamKind::parse(&item.kind) {
                Self::save_video_asset_lineage_on(
                    &tx,
                    &VideoAssetLineage {
                        asset_id: asset.asset_id.clone(),
                        asset_revision: asset.revision,
                        upstream_kind,
                        upstream_id: item.id.clone(),
                        upstream_revision: item.revision,
                        relationship: "produced_from_edl_export".into(),
                        // The manifest fingerprint is not a per-source hash.
                        input_hash: None,
                        created_at: manifest.created_at,
                    },
                )?;
            }
        }
        tx.execute(
            "INSERT INTO video_export_manifests_v1 VALUES (?,?,?,?,?)",
            params![
                manifest.manifest_ref.id,
                manifest.project_ref.id,
                manifest.project_ref.revision as i32,
                json,
                manifest.created_at,
            ],
        )?;
        let changed = tx.execute(
            "UPDATE video_jobs SET status='succeeded',progress_millis=100000,
                 output_manifest_json=?,safe_error_message=NULL,finished_at=?,
                 cancellation_requested=FALSE WHERE job_id=? AND operation='video.export.ffmpeg' AND cancellation_requested=FALSE AND status IN ('queued','running')",
            params![
                serde_json::to_string(&serde_json::json!({
                    "export_manifest_ref": manifest.manifest_ref,
                    "output_asset_ref": manifest.output_asset_ref,
                    "output_sha256": manifest.output_sha256,
                }))?,
                job.finished_at,
                job.job_id,
            ],
        )?;
        if changed != 1 {
            return Err(StoreError::InvalidVideoRecord);
        }
        tx.commit()?;
        Ok(())
    }

    pub fn video_export_manifest_v1(
        &self,
        manifest_id: &str,
    ) -> Result<Option<VideoExportManifestV1>, StoreError> {
        self.connection
            .query_row(
                "SELECT manifest_json FROM video_export_manifests_v1 WHERE manifest_id=?",
                params![manifest_id],
                |row| {
                    let text: String = row.get(0)?;
                    serde_json::from_str(&text).map_err(|error| {
                        duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                            error.to_string(),
                        )))
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn video_export_manifests_v1(
        &self,
        project_id: &str,
        project_revision: u32,
        limit: u32,
    ) -> Result<Vec<VideoExportManifestV1>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT manifest_id FROM video_export_manifests_v1
             WHERE project_id=? AND project_revision=? ORDER BY created_at DESC LIMIT ?",
        )?;
        let ids = statement
            .query_map(
                params![
                    project_id,
                    project_revision as i32,
                    limit.clamp(1, 500) as i32
                ],
                |row| row.get::<_, String>(0),
            )?
            .collect::<duckdb::Result<Vec<_>>>()?;
        ids.into_iter()
            .map(|id| {
                self.video_export_manifest_v1(&id)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    pub fn save_video_qa_report(&mut self, report: &VideoQaReport) -> Result<(), StoreError> {
        if report.report_id.trim().is_empty()
            || report.project_id.trim().is_empty()
            || report.input_revision == 0
            || report
                .findings
                .iter()
                .any(|finding| finding.code.trim().is_empty() || finding.message.trim().is_empty())
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let project_revision_exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_projects WHERE project_id = ? AND revision = ?)",
            params![report.project_id, report.input_revision as i32],
            |row| row.get(0),
        )?;
        if !project_revision_exists {
            return Err(StoreError::InvalidVideoRecord);
        }
        let has_blocker = report
            .findings
            .iter()
            .any(|finding| finding.severity == VideoQaSeverity::Blocker);
        let status_matches_findings = match report.status {
            VideoQaStatus::Passed => report.findings.is_empty(),
            VideoQaStatus::Warning => !report.findings.is_empty() && !has_blocker,
            VideoQaStatus::Blocked => has_blocker,
        };
        if !status_matches_findings {
            return Err(StoreError::InvalidVideoRecord);
        }
        for finding in &report.findings {
            for evidence in &finding.evidence {
                validate_video_evidence(&self.connection, "qa-report", 1, evidence)?;
            }
        }
        let findings_json = serde_json::to_string(&report.findings)?;
        self.connection.execute(
            "INSERT INTO video_qa_reports (report_id, project_id, input_revision, status, findings_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)",
            params![
                report.report_id,
                report.project_id,
                report.input_revision as i32,
                match report.status {
                    VideoQaStatus::Passed => "passed",
                    VideoQaStatus::Warning => "warning",
                    VideoQaStatus::Blocked => "blocked",
                },
                findings_json,
                report.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn video_qa_report(&self, report_id: &str) -> Result<Option<VideoQaReport>, StoreError> {
        self.connection
            .query_row(
                "SELECT report_id, project_id, input_revision, status, findings_json, created_at
                 FROM video_qa_reports WHERE report_id = ?",
                params![report_id],
                |row| {
                    let status: String = row.get(3)?;
                    let status = match status.as_str() {
                        "passed" => VideoQaStatus::Passed,
                        "warning" => VideoQaStatus::Warning,
                        "blocked" => VideoQaStatus::Blocked,
                        _ => {
                            return Err(duckdb::Error::ToSqlConversionFailure(Box::new(
                                std::io::Error::other("invalid Video QA status"),
                            )))
                        }
                    };
                    let findings_json: String = row.get(4)?;
                    let findings: Vec<VideoQaFinding> = serde_json::from_str(&findings_json)
                        .map_err(|error| {
                            duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                                error.to_string(),
                            )))
                        })?;
                    Ok(VideoQaReport {
                        report_id: row.get(0)?,
                        project_id: row.get(1)?,
                        input_revision: row.get::<_, i32>(2)?.max(0) as u32,
                        status,
                        findings,
                        created_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn video_qa_reports(
        &self,
        project_id: &str,
        limit: u32,
    ) -> Result<Vec<VideoQaReport>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT report_id FROM video_qa_reports WHERE project_id = ? ORDER BY created_at DESC, report_id LIMIT ?",
        )?;
        let ids = statement
            .query_map(params![project_id, limit.clamp(1, 500) as i32], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<duckdb::Result<Vec<_>>>()?;
        ids.into_iter()
            .map(|id| {
                self.video_qa_report(&id)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    /// Persist an immutable audio cue after checking its exact production and registered audio refs.
    pub fn save_video_audio_cue(&mut self, cue: &VideoAudioCue) -> Result<(), StoreError> {
        if cue.cue_id.trim().is_empty()
            || cue.revision == 0
            || cue.project_id.trim().is_empty()
            || cue.project_revision == 0
            || cue.episode_id.trim().is_empty()
            || cue.episode_revision == 0
            || cue.storyboard_id.trim().is_empty()
            || cue.storyboard_revision == 0
            || cue.asset_id.trim().is_empty()
            || cue.asset_revision == 0
            || cue.source_text.trim().is_empty()
            || cue.voice_id.trim().is_empty()
            || cue.provider.trim().is_empty()
            || cue.duration_ms == 0
            || cue.sample_count == 0
            || cue.sample_rate == 0
            || cue.channels == 0
            || !audio_sample_duration_matches(cue.sample_count, cue.sample_rate, cue.duration_ms)
            || !valid_content_sha256(&cue.source_text_hash)
            || cue.source_text_hash != format!("sha256:{}", hex_digest(cue.source_text.as_bytes()))
            || cue.production_metadata.is_null()
            || matches!(
                (cue.scene_id.as_deref(), cue.scene_revision),
                (None, Some(_)) | (Some(_), None)
            )
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let existing: Option<String> = self
            .connection
            .query_row(
                "SELECT cue_json FROM video_audio_cues WHERE cue_id=? AND revision=?",
                params![cue.cue_id, cue.revision as i32],
                |r| r.get(0),
            )
            .optional()?;
        let cue_json = serde_json::to_string(cue)?;
        if let Some(existing) = existing {
            return if existing == cue_json {
                Ok(())
            } else {
                Err(StoreError::InvalidVideoRecord)
            };
        }
        let current: Option<i32> = self.connection.query_row(
            "SELECT MAX(revision) FROM video_audio_cues WHERE cue_id=?",
            params![cue.cue_id],
            |r| r.get(0),
        )?;
        if current.is_some_and(|rev| cue.revision as i32 != rev + 1) {
            return Err(StoreError::InvalidVideoRecord);
        }
        let project_exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_projects WHERE project_id=? AND revision=?)",
            params![cue.project_id, cue.project_revision as i32],
            |r| r.get(0),
        )?;
        let episode_project: Option<String> = self
            .connection
            .query_row(
                "SELECT project_id FROM video_episodes WHERE episode_id=? AND revision=?",
                params![cue.episode_id, cue.episode_revision as i32],
                |r| r.get(0),
            )
            .optional()?;
        let storyboard_episode: Option<String> = self.connection.query_row(
            "SELECT n.episode_id FROM video_storyboards s JOIN video_narratives n ON n.narrative_id=s.narrative_id WHERE s.storyboard_id=? AND s.revision=?",
            params![cue.storyboard_id, cue.storyboard_revision as i32], |r| r.get(0)).optional()?;
        if !project_exists
            || episode_project.as_deref() != Some(cue.project_id.as_str())
            || storyboard_episode.as_deref() != Some(cue.episode_id.as_str())
        {
            return Err(StoreError::InvalidEdlOwnership);
        }
        if let (Some(scene_id), Some(scene_revision)) =
            (cue.scene_id.as_deref(), cue.scene_revision)
        {
            let scene_storyboard: Option<String> = self
                .connection
                .query_row(
                    "SELECT storyboard_id FROM video_scenes WHERE scene_id=? AND revision=?",
                    params![scene_id, scene_revision as i32],
                    |r| r.get(0),
                )
                .optional()?;
            if scene_storyboard.as_deref() != Some(cue.storyboard_id.as_str()) {
                return Err(StoreError::InvalidEdlOwnership);
            }
        }
        // Pre-existing (committed 2026-11-19): the row type is complex by
        // construction; allow it so the workspace clippy gate can run.
        #[allow(clippy::type_complexity)]
        let asset: Option<(String, Option<String>, Option<String>, Option<String>)> = self.connection.query_row(
            "SELECT asset_kind,relative_path,mime_type,content_hash FROM video_assets WHERE asset_id=? AND revision=? AND capability_state='ready'",
            params![cue.asset_id, cue.asset_revision as i32], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
        let Some((kind, path, mime, hash)) = asset else {
            return Err(StoreError::InvalidVideoRecord);
        };
        if kind != "audio"
            || !mime.as_deref().is_some_and(|v| v.starts_with("audio/"))
            || !path.as_deref().is_some_and(valid_media_relative_path)
            || !hash.as_deref().is_some_and(valid_content_sha256)
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        for evidence in &cue.evidence {
            validate_video_evidence(&self.connection, "audio-cue", cue.revision, evidence)?;
        }
        let tx = self.connection.transaction()?;
        tx.execute(
            "INSERT INTO video_audio_cues VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                cue.cue_id,
                cue.revision as i32,
                cue.project_id,
                cue.project_revision as i32,
                cue.episode_id,
                cue.episode_revision as i32,
                cue.storyboard_id,
                cue.storyboard_revision as i32,
                cue.scene_id,
                cue.scene_revision.map(|v| v as i32),
                cue.asset_id,
                cue.asset_revision as i32,
                cue_json,
                cue.created_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn video_audio_cue(
        &self,
        cue_id: &str,
        revision: u32,
    ) -> Result<Option<VideoAudioCue>, StoreError> {
        let json: Option<String> = self
            .connection
            .query_row(
                "SELECT cue_json FROM video_audio_cues WHERE cue_id=? AND revision=?",
                params![cue_id, revision as i32],
                |r| r.get(0),
            )
            .optional()?;
        json.map(|v| serde_json::from_str(&v).map_err(StoreError::SnapshotJson))
            .transpose()
    }
    pub fn video_audio_cues(
        &self,
        storyboard_id: &str,
        storyboard_revision: u32,
        limit: u32,
    ) -> Result<Vec<VideoAudioCue>, StoreError> {
        let mut st=self.connection.prepare("SELECT cue_id,revision FROM video_audio_cues WHERE storyboard_id=? AND storyboard_revision=? ORDER BY cue_id,revision DESC LIMIT ?")?;
        let refs = st
            .query_map(
                params![
                    storyboard_id,
                    storyboard_revision as i32,
                    limit.clamp(1, 500) as i32
                ],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i32>(1)?.max(0) as u32)),
            )?
            .collect::<duckdb::Result<Vec<_>>>()?;
        refs.into_iter()
            .map(|(id, rev)| {
                self.video_audio_cue(&id, rev)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    /// Read the persisted cue revisions attached to one exact scene revision.
    /// This is a metadata lookup only; rendering providers remain host-owned.
    pub fn video_audio_cues_for_scene(
        &self,
        scene_id: &str,
        scene_revision: u32,
        limit: u32,
    ) -> Result<Vec<VideoAudioCue>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT cue_id, revision FROM video_audio_cues
             WHERE scene_id=? AND scene_revision=?
             ORDER BY cue_id, revision DESC LIMIT ?",
        )?;
        let refs = statement
            .query_map(
                params![scene_id, scene_revision as i32, limit.clamp(1, 500) as i32],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i32>(1)?.max(0) as u32,
                    ))
                },
            )?
            .collect::<duckdb::Result<Vec<_>>>()?;
        refs.into_iter()
            .map(|(id, revision)| {
                self.video_audio_cue(&id, revision)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    /// Resolve exact EDL parent ownership and selected input inventory from canonical DB rows.
    // Pre-existing (committed 2026-11-19): eight parameters are the EDL
    // selection set; allow it so the workspace clippy gate can run.
    #[allow(clippy::too_many_arguments)]
    pub fn video_edl_inventory(
        &self,
        project: &VideoEdlRef,
        episode: &VideoEdlRef,
        storyboard: &VideoEdlRef,
        selected_shots: &[VideoEdlRef],
        selected_assets: &[VideoEdlRef],
        selected_cues: &[VideoEdlRef],
        selected_evidence: &[(String, String)],
    ) -> Result<VideoEdlInventory, StoreError> {
        let project_exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_projects WHERE project_id=? AND revision=?)",
            params![project.id, project.revision as i32],
            |r| r.get(0),
        )?;
        let episode_project: Option<String> = self
            .connection
            .query_row(
                "SELECT project_id FROM video_episodes WHERE episode_id=? AND revision=?",
                params![episode.id, episode.revision as i32],
                |r| r.get(0),
            )
            .optional()?;
        let storyboard_episode: Option<String> = self.connection.query_row("SELECT n.episode_id FROM video_storyboards s JOIN video_narratives n ON n.narrative_id=s.narrative_id WHERE s.storyboard_id=? AND s.revision=?", params![storyboard.id,storyboard.revision as i32], |r| r.get(0)).optional()?;
        if !project_exists
            || episode_project.as_deref() != Some(project.id.as_str())
            || storyboard_episode.as_deref() != Some(episode.id.as_str())
        {
            return Err(StoreError::InvalidEdlOwnership);
        }
        let mut storyboard_shots = Vec::new();
        {
            let mut st=self.connection.prepare("SELECT shot.shot_id, MAX(shot.revision), FALSE FROM video_scenes scene JOIN video_shots shot ON shot.scene_id=scene.scene_id WHERE scene.storyboard_id=? GROUP BY shot.shot_id ORDER BY shot.shot_id")?;
            for row in st.query_map(params![storyboard.id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            })? {
                let (id, revision, claim) = row?;
                storyboard_shots.push(VideoEdlShotFact {
                    shot: VideoEdlRef {
                        id,
                        revision: revision.max(0) as u32,
                    },
                    claiming: claim,
                });
            }
        }
        let mut selected_shot_facts = Vec::new();
        for shot in selected_shots {
            let row:Option<(String,bool)>=self.connection.query_row("SELECT scene.storyboard_id, EXISTS(SELECT 1 FROM video_shot_evidence e WHERE e.shot_id=shot.shot_id AND e.shot_revision=shot.revision) FROM video_shots shot JOIN video_scenes scene ON scene.scene_id=shot.scene_id WHERE shot.shot_id=? AND shot.revision=?",params![shot.id,shot.revision as i32],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
            if let Some((sid, claim)) = row {
                if sid == storyboard.id {
                    selected_shot_facts.push(VideoEdlShotFact {
                        shot: shot.clone(),
                        claiming: claim,
                    });
                }
            }
        }
        let mut assets = Vec::new();
        for asset in selected_assets {
            // Pre-existing (committed 2026-11-19): the row type is complex by
            // construction; allow it so the workspace clippy gate can run.
            #[allow(clippy::type_complexity)]
            let row:Option<(Option<String>,Option<String>,Option<String>,String,String,String,Option<i32>,Option<i32>,Option<i64>)>=self.connection.query_row("SELECT content_hash,relative_path,mime_type,capability_state,license_state,asset_kind,width,height,duration_ms FROM video_assets WHERE asset_id=? AND revision=?",params![asset.id,asset.revision as i32],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?))).optional()?;
            if let Some((
                content_hash,
                relative_path,
                mime_type,
                capability_state,
                license_state,
                asset_kind,
                width,
                height,
                duration_ms,
            )) = row
            {
                let mut related_shots = Vec::new();
                {
                    let mut st=self.connection.prepare("SELECT shot_id,shot_revision FROM video_shot_assets WHERE asset_id=? AND asset_revision=? AND role IN ('selected','produced') UNION SELECT upstream_id,upstream_revision FROM video_asset_lineage WHERE asset_id=? AND asset_revision=? AND upstream_kind='shot' AND upstream_revision IS NOT NULL")?;
                    for rr in st.query_map(
                        params![
                            asset.id,
                            asset.revision as i32,
                            asset.id,
                            asset.revision as i32
                        ],
                        |r| {
                            Ok(VideoEdlRef {
                                id: r.get(0)?,
                                revision: r.get::<_, i32>(1)?.max(0) as u32,
                            })
                        },
                    )? {
                        related_shots.push(rr?);
                    }
                }
                {
                    let mut st=self.connection.prepare("SELECT DISTINCT sh.shot_id,sh.revision FROM video_asset_lineage l JOIN video_visual_specs v ON v.spec_id=l.upstream_id AND v.revision=l.upstream_revision JOIN video_shots sh ON sh.shot_id=v.shot_id AND sh.revision=(SELECT MAX(sh2.revision) FROM video_shots sh2 WHERE sh2.shot_id=sh.shot_id) WHERE l.asset_id=? AND l.asset_revision=? AND l.upstream_kind='visual_spec' AND v.shot_id IS NOT NULL")?;
                    for rr in st.query_map(params![asset.id, asset.revision as i32], |r| {
                        Ok(VideoEdlRef {
                            id: r.get(0)?,
                            revision: r.get::<_, i32>(1)?.max(0) as u32,
                        })
                    })? {
                        related_shots.push(rr?);
                    }
                }
                related_shots.sort_by(|a, b| a.id.cmp(&b.id).then(a.revision.cmp(&b.revision)));
                related_shots.dedup();
                let visual_spec=self.connection.query_row("SELECT upstream_id,upstream_revision FROM video_asset_lineage WHERE asset_id=? AND asset_revision=? AND upstream_kind='visual_spec' AND upstream_revision IS NOT NULL ORDER BY upstream_id LIMIT 1",params![asset.id,asset.revision as i32],|r|Ok(VideoEdlRef{id:r.get(0)?,revision:r.get::<_,i32>(1)?.max(0) as u32})).optional()?;
                assets.push(VideoEdlAssetFact {
                    asset: asset.clone(),
                    content_hash,
                    relative_path,
                    mime_type,
                    capability_state,
                    license_state,
                    asset_kind,
                    width: width.map(|v| v.max(0) as u32),
                    height: height.map(|v| v.max(0) as u32),
                    duration_ms: duration_ms.map(|v| v.max(0) as u64),
                    related_shots,
                    visual_spec,
                });
            }
        }
        let mut cues = Vec::new();
        for requested in selected_cues {
            if let Some(cue) = self.video_audio_cue(&requested.id, requested.revision)? {
                cues.push(VideoEdlCueFact {
                    cue: requested.clone(),
                    project: VideoEdlRef {
                        id: cue.project_id,
                        revision: cue.project_revision,
                    },
                    episode: VideoEdlRef {
                        id: cue.episode_id,
                        revision: cue.episode_revision,
                    },
                    storyboard: VideoEdlRef {
                        id: cue.storyboard_id,
                        revision: cue.storyboard_revision,
                    },
                    scene: cue.scene_id.map(|id| VideoEdlRef {
                        id,
                        revision: cue.scene_revision.unwrap_or(0),
                    }),
                    asset: VideoEdlRef {
                        id: cue.asset_id,
                        revision: cue.asset_revision,
                    },
                    duration_ms: cue.duration_ms,
                    sample_count: cue.sample_count,
                    sample_rate: cue.sample_rate,
                    channels: cue.channels,
                    evidence: cue.evidence,
                });
            }
        }
        let mut evidence = Vec::new();
        for (kind, id) in selected_evidence {
            if kind != "claim" {
                continue;
            }
            let check = VideoEvidenceRef {
                evidence_kind: kind.clone(),
                evidence_id: id.clone(),
                start_offset: None,
                end_offset: None,
                quote: None,
            };
            if validate_video_evidence(&self.connection, "edl", 1, &check).is_ok() {
                evidence.push((kind.clone(), id.clone()));
            }
        }
        for cue in &cues {
            for ev in &cue.evidence {
                if ev.evidence_kind == "event" && !video_evidence_has_complete_span(ev) {
                    continue;
                }
                let check = VideoEvidenceRef {
                    evidence_kind: ev.evidence_kind.clone(),
                    evidence_id: ev.evidence_id.clone(),
                    start_offset: ev.start_offset,
                    end_offset: ev.end_offset,
                    quote: ev.quote.clone(),
                };
                if validate_video_evidence(&self.connection, "edl", 1, &check).is_ok() {
                    evidence.push((ev.evidence_kind.clone(), ev.evidence_id.clone()));
                }
            }
        }
        for fact in selected_shot_facts
            .iter_mut()
            .chain(storyboard_shots.iter_mut())
        {
            let mut st=self.connection.prepare("SELECT evidence_kind,evidence_id FROM video_shot_evidence WHERE shot_id=? AND shot_revision=?")?;
            for row in st.query_map(params![fact.shot.id, fact.shot.revision as i32], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })? {
                let (kind, id) = row?;
                if kind != "claim" {
                    continue;
                }
                let check = VideoEvidenceRef {
                    evidence_kind: kind.clone(),
                    evidence_id: id.clone(),
                    start_offset: None,
                    end_offset: None,
                    quote: None,
                };
                if validate_video_evidence(&self.connection, "edl", 1, &check).is_ok() {
                    fact.claiming = true;
                    evidence.push((kind, id));
                }
            }
        }
        evidence.sort();
        evidence.dedup();
        Ok(VideoEdlInventory {
            storyboard_shots,
            selected_shots: selected_shot_facts,
            assets,
            cues,
            evidence,
        })
    }

    pub fn video_edl_request_result(
        &self,
        request_id: &str,
        payload_hash: &str,
    ) -> Result<Option<String>, StoreError> {
        let old: Option<(String, String)> = self
            .connection
            .query_row(
                "SELECT payload_hash,result_json FROM video_edl_build_requests WHERE request_id=?",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match old {
            Some((hash, result)) if hash == payload_hash => Ok(Some(result)),
            Some(_) => Err(StoreError::EdlIdempotencyConflict),
            None => Ok(None),
        }
    }
    pub fn save_video_edl_build(
        &mut self,
        record: &VideoEdlRevision,
        request_id: &str,
        payload_hash: &str,
        result_json: &str,
    ) -> Result<Option<String>, StoreError> {
        let tx = self.connection.transaction()?;
        let old: Option<(String, String)> = tx
            .query_row(
                "SELECT payload_hash,result_json FROM video_edl_build_requests WHERE request_id=?",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((h, v)) = old {
            if h != payload_hash {
                return Err(StoreError::EdlIdempotencyConflict);
            }
            tx.commit()?;
            return Ok(Some(v));
        }
        if record.build_status != "ready" || record.revision == 0 {
            return Err(StoreError::InvalidVideoRecord);
        }
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_edl_timelines WHERE input_fingerprint=?)",
            params![record.input_fingerprint],
            |r| r.get(0),
        )?;
        if !exists {
            tx.execute(
                "INSERT INTO video_edl_timelines VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                params![
                    record.timeline_id,
                    record.revision as i32,
                    record.project_id,
                    record.project_revision as i32,
                    record.episode_id,
                    record.episode_revision as i32,
                    record.storyboard_id,
                    record.storyboard_revision as i32,
                    record.profile_id,
                    record.profile_revision as i32,
                    record.schema_version,
                    record.build_version,
                    record.build_status,
                    record.timeline_hash,
                    record.input_fingerprint,
                    record.manifest_json,
                    record.findings_json,
                    record.created_at
                ],
            )?;
        }
        tx.execute(
            "INSERT INTO video_edl_build_requests VALUES (?,?,?,?)",
            params![request_id, payload_hash, result_json, record.created_at],
        )?;
        tx.execute("DELETE FROM video_edl_build_requests WHERE request_id NOT IN (SELECT request_id FROM video_edl_build_requests ORDER BY created_at DESC,request_id DESC LIMIT 1000)",[])?;
        tx.commit()?;
        Ok(None)
    }
    pub fn save_video_edl_blocked_request(
        &mut self,
        request_id: &str,
        payload_hash: &str,
        result_json: &str,
        created_at: DateTime<Utc>,
    ) -> Result<Option<String>, StoreError> {
        let tx = self.connection.transaction()?;
        let old: Option<(String, String)> = tx
            .query_row(
                "SELECT payload_hash,result_json FROM video_edl_build_requests WHERE request_id=?",
                params![request_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((h, v)) = old {
            if h != payload_hash {
                return Err(StoreError::EdlIdempotencyConflict);
            }
            tx.commit()?;
            return Ok(Some(v));
        }
        tx.execute(
            "INSERT INTO video_edl_build_requests VALUES (?,?,?,?)",
            params![request_id, payload_hash, result_json, created_at],
        )?;
        tx.execute("DELETE FROM video_edl_build_requests WHERE request_id NOT IN (SELECT request_id FROM video_edl_build_requests ORDER BY created_at DESC,request_id DESC LIMIT 1000)",[])?;
        tx.commit()?;
        Ok(None)
    }
    pub fn video_edl_timeline(
        &self,
        timeline_id: &str,
        revision: u32,
    ) -> Result<Option<VideoEdlRevision>, StoreError> {
        self.connection.query_row("SELECT timeline_id,revision,project_id,project_revision,episode_id,episode_revision,storyboard_id,storyboard_revision,profile_id,profile_revision,schema_version,build_version,build_status,timeline_hash,input_fingerprint,manifest_json,findings_json,created_at FROM video_edl_timelines WHERE timeline_id=? AND revision=?",params![timeline_id,revision as i32],raw_video_edl_revision_from_row).optional().map_err(StoreError::from)
    }
    pub fn video_edl_timelines(
        &self,
        project_id: &str,
        project_revision: u32,
        limit: u32,
    ) -> Result<Vec<VideoEdlRevision>, StoreError> {
        let mut st=self.connection.prepare("SELECT timeline_id,revision,project_id,project_revision,episode_id,episode_revision,storyboard_id,storyboard_revision,profile_id,profile_revision,schema_version,build_version,build_status,timeline_hash,input_fingerprint,manifest_json,findings_json,created_at FROM video_edl_timelines WHERE project_id=? AND project_revision=? ORDER BY created_at DESC,timeline_id,revision DESC LIMIT ?")?;
        Ok(st
            .query_map(
                params![
                    project_id,
                    project_revision as i32,
                    limit.clamp(1, 500) as i32
                ],
                raw_video_edl_revision_from_row,
            )?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn video_qa_request(
        &self,
        request_id: &str,
    ) -> Result<Option<(String, String, String)>, StoreError> {
        self.connection.query_row(
            "SELECT payload_hash,job_id,report_id FROM video_qa_run_requests WHERE request_id=?",
            params![request_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
        ).optional().map_err(StoreError::from)
    }

    pub fn save_video_qa_run(
        &mut self,
        request_id: &str,
        payload_hash: &str,
        job: &VideoJob,
        report: &VideoQaStoredReport,
    ) -> Result<(), StoreError> {
        if request_id.trim().is_empty()
            || payload_hash.trim().is_empty()
            || report.report_id.trim().is_empty()
            || report.input_fingerprint.trim().is_empty()
            || report.evaluator_version.trim().is_empty()
            || job.operation != "video.qa.deterministic"
            || job.status != "succeeded"
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let tx = self.connection.transaction()?;
        tx.execute(
            "INSERT INTO video_qa_reports_v2 VALUES (?,?,?,?,?,?,?,?,?,?)",
            params![
                report.report_id,
                report.timeline_id,
                report.timeline_revision as i32,
                report.project_id,
                report.input_fingerprint,
                report.evaluator_version,
                report.profile_id,
                report.profile_revision as i32,
                report.report_json,
                report.created_at
            ],
        )?;
        tx.execute("INSERT INTO video_jobs (job_id,operation,status,input_revision,progress_millis,cancellation_requested,resource_estimate_json,output_manifest_json,safe_error_message,started_at,finished_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", params![job.job_id,job.operation,job.status,job.input_revision.map(|v|v as i32),job.progress_millis as i32,job.cancellation_requested,job.resource_estimate.as_ref().map(serde_json::to_string).transpose()?,job.output_manifest.as_ref().map(serde_json::to_string).transpose()?,job.safe_error_message,job.started_at,job.finished_at,job.created_at])?;
        tx.execute(
            "INSERT INTO video_qa_run_requests VALUES (?,?,?,?,?)",
            params![
                request_id,
                payload_hash,
                job.job_id,
                report.report_id,
                report.created_at
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn video_qa_stored_report(
        &self,
        report_id: &str,
    ) -> Result<Option<VideoQaStoredReport>, StoreError> {
        self.connection.query_row("SELECT report_id,timeline_id,timeline_revision,project_id,input_fingerprint,evaluator_version,profile_id,profile_revision,report_json,created_at FROM video_qa_reports_v2 WHERE report_id=?",params![report_id],|r|Ok(VideoQaStoredReport{report_id:r.get(0)?,timeline_id:r.get(1)?,timeline_revision:r.get::<_,i32>(2)?.max(0) as u32,project_id:r.get(3)?,input_fingerprint:r.get(4)?,evaluator_version:r.get(5)?,profile_id:r.get(6)?,profile_revision:r.get::<_,i32>(7)?.max(0) as u32,report_json:r.get(8)?,created_at:r.get(9)?})).optional().map_err(StoreError::from)
    }

    pub fn save_video_timeline(&mut self, timeline: &VideoTimeline) -> Result<(), StoreError> {
        if timeline.timeline_id.trim().is_empty()
            || timeline.project_id.trim().is_empty()
            || timeline.revision == 0
            || timeline.input_revision == 0
            || timeline.export_revision == 0
            || timeline.clips.is_empty()
            || timeline.total_duration_ms == 0
            || !timeline.deterministic
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let project_revision_exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_projects WHERE project_id = ? AND revision = ?)",
            params![timeline.project_id, timeline.input_revision as i32],
            |row| row.get(0),
        )?;
        if !project_revision_exists {
            return Err(StoreError::InvalidVideoRecord);
        }
        let current: Option<i32> = self.connection.query_row(
            "SELECT MAX(revision) FROM video_timelines WHERE timeline_id = ?",
            params![timeline.timeline_id],
            |row| row.get(0),
        )?;
        if current.is_some_and(|revision| timeline.revision as i32 <= revision) {
            return Err(StoreError::InvalidVideoRecord);
        }
        let mut prior_end = 0_u64;
        let mut max_end = 0_u64;
        for (index, clip) in timeline.clips.iter().enumerate() {
            let end = clip
                .start_ms
                .checked_add(clip.duration_ms)
                .ok_or(StoreError::InvalidVideoRecord)?;
            if clip.shot_id.trim().is_empty()
                || clip.shot_revision == 0
                || clip.duration_ms == 0
                || (index > 0 && clip.start_ms < prior_end)
            {
                return Err(StoreError::InvalidVideoRecord);
            }
            let shot_belongs_to_project: bool = self.connection.query_row(
                "SELECT EXISTS(
                    SELECT 1
                    FROM video_shots shot
                    JOIN video_scenes scene ON scene.scene_id = shot.scene_id
                    JOIN video_storyboards storyboard ON storyboard.storyboard_id = scene.storyboard_id
                    JOIN video_narratives narrative ON narrative.narrative_id = storyboard.narrative_id
                    JOIN video_episodes episode ON episode.episode_id = narrative.episode_id
                    WHERE shot.shot_id = ? AND shot.revision = ? AND episode.project_id = ?
                )",
                params![clip.shot_id, clip.shot_revision as i32, timeline.project_id],
                |row| row.get(0),
            )?;
            if !shot_belongs_to_project {
                return Err(StoreError::InvalidVideoRecord);
            }
            match (&clip.asset_id, clip.asset_revision) {
                (Some(asset_id), Some(asset_revision))
                    if !asset_id.trim().is_empty() && asset_revision > 0 =>
                {
                    let asset_exists: bool = self.connection.query_row(
                        "SELECT EXISTS(SELECT 1 FROM video_assets WHERE asset_id = ? AND revision = ?)",
                        params![asset_id, asset_revision as i32],
                        |row| row.get(0),
                    )?;
                    if !asset_exists {
                        return Err(StoreError::InvalidVideoRecord);
                    }
                }
                (None, None) => {}
                _ => return Err(StoreError::InvalidVideoRecord),
            }
            for evidence in &clip.evidence {
                validate_video_evidence(&self.connection, "timeline", timeline.revision, evidence)?;
            }
            prior_end = end;
            max_end = max_end.max(end);
        }
        if timeline.total_duration_ms != max_end {
            return Err(StoreError::InvalidVideoRecord);
        }
        let timeline_json = serde_json::to_string(timeline)?;
        self.connection.execute(
            "INSERT INTO video_timelines (timeline_id, project_id, revision, timeline_json, export_revision, created_at)
             VALUES (?, ?, ?, ?, ?, ?)",
            params![
                timeline.timeline_id,
                timeline.project_id,
                timeline.revision as i32,
                timeline_json,
                timeline.export_revision as i32,
                timeline.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn video_timeline(
        &self,
        timeline_id: &str,
        revision: u32,
    ) -> Result<Option<VideoTimeline>, StoreError> {
        self.connection
            .query_row(
                "SELECT timeline_json FROM video_timelines WHERE timeline_id = ? AND revision = ?",
                params![timeline_id, revision as i32],
                |row| {
                    let timeline_json: String = row.get(0)?;
                    serde_json::from_str(&timeline_json).map_err(|error| {
                        duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                            error.to_string(),
                        )))
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn video_timelines(
        &self,
        project_id: &str,
        limit: u32,
    ) -> Result<Vec<VideoTimeline>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT timeline_id, revision FROM video_timelines WHERE project_id = ? ORDER BY created_at DESC, timeline_id, revision DESC LIMIT ?",
        )?;
        let ids = statement
            .query_map(params![project_id, limit.clamp(1, 500) as i32], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i32>(1)? as u32))
            })?
            .collect::<duckdb::Result<Vec<_>>>()?;
        ids.into_iter()
            .map(|(id, revision)| {
                self.video_timeline(&id, revision)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    pub fn save_video_job(&mut self, job: &VideoJob) -> Result<(), StoreError> {
        if job.job_id.trim().is_empty()
            || job.operation.trim().is_empty()
            || !matches!(
                job.status.as_str(),
                "queued" | "running" | "succeeded" | "failed" | "cancelled"
            )
            || job.progress_millis > 100_000
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        self.connection.execute(
            "INSERT INTO video_jobs
                (job_id, operation, status, input_revision, progress_millis, cancellation_requested,
                 resource_estimate_json, output_manifest_json, safe_error_message, started_at, finished_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (job_id) DO UPDATE SET
                operation = excluded.operation, status = excluded.status, input_revision = excluded.input_revision,
                progress_millis = excluded.progress_millis, cancellation_requested = excluded.cancellation_requested,
                resource_estimate_json = excluded.resource_estimate_json, output_manifest_json = excluded.output_manifest_json,
                safe_error_message = excluded.safe_error_message, started_at = excluded.started_at,
                finished_at = excluded.finished_at, created_at = excluded.created_at",
            params![
                job.job_id, job.operation, job.status, job.input_revision.map(|value| value as i32),
                job.progress_millis as i32, job.cancellation_requested,
                job.resource_estimate.as_ref().map(serde_json::to_string).transpose()?,
                job.output_manifest.as_ref().map(serde_json::to_string).transpose()?,
                job.safe_error_message, job.started_at, job.finished_at, job.created_at,
            ],
        )?;
        Ok(())
    }

    /// Conditional non-success export transition. Succeeded is only committed
    /// atomically with the asset/manifest through `commit_video_export`.
    pub fn update_video_export_job_active(&mut self, job: &VideoJob) -> Result<bool, StoreError> {
        if job.job_id.trim().is_empty()
            || job.operation != "video.export.ffmpeg"
            || !matches!(job.status.as_str(), "running" | "failed" | "cancelled")
            || job.progress_millis > 100_000
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let changed = self.connection.execute(
            "UPDATE video_jobs SET status=?,progress_millis=?,cancellation_requested=?,
                 resource_estimate_json=?,safe_error_message=?,started_at=?,finished_at=?
             WHERE job_id=? AND operation='video.export.ffmpeg' AND status IN ('queued','running') AND (? <> 'running' OR cancellation_requested=FALSE)",
            params![
                job.status, job.progress_millis as i32, job.cancellation_requested,
                job.resource_estimate.as_ref().map(serde_json::to_string).transpose()?,
                job.safe_error_message, job.started_at, job.finished_at, job.job_id, job.status,
            ],
        )?;
        Ok(changed == 1)
    }

    pub fn video_job(&self, job_id: &str) -> Result<Option<VideoJob>, StoreError> {
        self.connection.query_row(
            "SELECT job_id, operation, status, input_revision, progress_millis, cancellation_requested,
                    resource_estimate_json, output_manifest_json, safe_error_message, started_at, finished_at, created_at
             FROM video_jobs WHERE job_id = ?",
            params![job_id], raw_video_job_from_row,
        ).optional().map_err(StoreError::from)
    }

    pub fn video_jobs(&self, limit: u32) -> Result<Vec<VideoJob>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT job_id, operation, status, input_revision, progress_millis, cancellation_requested,
                    resource_estimate_json, output_manifest_json, safe_error_message, started_at, finished_at, created_at
             FROM video_jobs ORDER BY created_at DESC LIMIT ?",
        )?;
        Ok(statement
            .query_map(params![limit.clamp(1, 500) as i32], raw_video_job_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn recover_video_jobs(&mut self) -> Result<Vec<VideoJob>, StoreError> {
        self.connection.execute(
            "UPDATE video_jobs SET status = 'failed', safe_error_message = 'job interrupted by service restart', finished_at = CURRENT_TIMESTAMP
             WHERE status IN ('queued', 'running')",
            [],
        )?;
        self.video_jobs(500)
    }

    pub fn cleanup_video_jobs(&mut self, before: DateTime<Utc>) -> Result<u64, StoreError> {
        let deleted = self.connection.execute(
            "DELETE FROM video_jobs
             WHERE finished_at IS NOT NULL AND finished_at < ?
               AND status IN ('succeeded', 'failed', 'cancelled')",
            params![before],
        )?;
        Ok(deleted as u64)
    }

    pub fn save_video_episode(&mut self, episode: &VideoEpisode) -> Result<(), StoreError> {
        if episode.episode_id.trim().is_empty()
            || episode.project_id.trim().is_empty()
            || episode.revision == 0
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let project_exists: bool = self.connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_project_heads WHERE project_id = ?)",
            params![episode.project_id],
            |row| row.get(0),
        )?;
        if !project_exists {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let expected = episode.revision.saturating_sub(1);
        let existing_project: Option<String> = transaction
            .query_row(
                "SELECT project_id FROM video_episodes WHERE episode_id = ? ORDER BY revision LIMIT 1",
                params![episode.episode_id],
                |row| row.get(0),
            )
            .optional()?;
        if existing_project
            .as_deref()
            .is_some_and(|project_id| project_id != episode.project_id)
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let current: Option<i32> = transaction
            .query_row(
                "SELECT revision FROM video_episode_heads WHERE episode_id = ?",
                params![episode.episode_id],
                |row| row.get(0),
            )
            .optional()?;
        if current.unwrap_or(0) != expected as i32 {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_episodes
                (episode_id, project_id, revision, title, as_of, disclosure, status,
                 thesis_id, transcript_id, transcript_hash, origin, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                episode.episode_id,
                episode.project_id,
                episode.revision as i32,
                episode.title,
                episode.as_of,
                episode.disclosure,
                video_episode_status_as_str(episode.status),
                episode.thesis_id,
                episode.transcript_id,
                episode.transcript_hash,
                video_episode_origin_as_str(episode.origin),
                episode.created_at,
                episode.updated_at,
            ],
        )?;
        transaction.execute(
            "INSERT INTO video_episode_heads (episode_id, revision, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT (episode_id) DO UPDATE SET revision = excluded.revision,
                 updated_at = excluded.updated_at",
            params![
                episode.episode_id,
                episode.revision as i32,
                episode.updated_at
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn link_video_episode_evidence(
        &mut self,
        episode_id: &str,
        episode_revision: u32,
        evidence: &VideoEvidenceRef,
    ) -> Result<(), StoreError> {
        validate_video_evidence(&self.connection, episode_id, episode_revision, evidence)?;
        self.connection.execute(
            "INSERT INTO video_episode_evidence
                (episode_id, episode_revision, evidence_kind, evidence_id, start_offset, end_offset, quote)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT DO NOTHING",
            params![
                episode_id,
                episode_revision as i32,
                evidence.evidence_kind,
                evidence.evidence_id,
                evidence.start_offset.map_or(-1, |value| value as i32),
                evidence.end_offset.map_or(-1, |value| value as i32),
                evidence.quote,
            ],
        )?;
        Ok(())
    }

    pub fn video_episode(&self, episode_id: &str) -> Result<Option<VideoEpisode>, StoreError> {
        self.connection
            .query_row(
                "SELECT episode_id, project_id, revision, title, as_of, disclosure, status,
                        thesis_id, transcript_id, transcript_hash, origin, created_at, updated_at
                 FROM video_episodes
                 WHERE episode_id = ?
                 ORDER BY revision DESC
                 LIMIT 1",
                params![episode_id],
                raw_video_episode_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// Latest revision of one scene. Narration text is stored on the scene and
    /// is what the local TTS adapter speaks for the matching visual spec.
    pub fn video_scene(&self, scene_id: &str) -> Result<Option<VideoScene>, StoreError> {
        self.connection
            .query_row(
                "SELECT scene_id, storyboard_id, revision, ordinal, purpose, narration_text,
                        visual_intent, duration_ms, created_at, updated_at
                 FROM video_scenes
                 WHERE scene_id = ?
                 ORDER BY revision DESC
                 LIMIT 1",
                params![scene_id],
                |row| {
                    Ok(VideoScene {
                        scene_id: row.get(0)?,
                        storyboard_id: row.get(1)?,
                        revision: row.get::<_, i32>(2)? as u32,
                        ordinal: row.get::<_, i32>(3)? as u32,
                        purpose: row.get(4)?,
                        narration_text: row.get(5)?,
                        visual_intent: row.get(6)?,
                        duration_ms: row.get::<_, Option<i64>>(7)?.map(|value| value as u64),
                        created_at: row.get(8)?,
                        updated_at: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// Current revision of every episode in a project, newest activity first.
    pub fn video_episodes(&self, project_id: &str) -> Result<Vec<VideoEpisode>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT e.episode_id, e.project_id, e.revision, e.title, e.as_of, e.disclosure, e.status,
                    e.thesis_id, e.transcript_id, e.transcript_hash, e.origin, e.created_at, e.updated_at
             FROM video_episodes e
             JOIN video_episode_heads h
               ON h.episode_id = e.episode_id AND h.revision = e.revision
             WHERE e.project_id = ?
             ORDER BY e.updated_at DESC, e.episode_id",
        )?;
        Ok(statement
            .query_map(params![project_id], raw_video_episode_from_row)?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn video_episode_evidence(
        &self,
        episode_id: &str,
        episode_revision: u32,
    ) -> Result<Vec<VideoEvidenceRef>, StoreError> {
        let mut statement = self.connection.prepare(
            "SELECT evidence_kind, evidence_id, start_offset, end_offset, quote
             FROM video_episode_evidence
             WHERE episode_id = ? AND episode_revision = ?
             ORDER BY created_at, evidence_kind, evidence_id",
        )?;
        Ok(statement
            .query_map(params![episode_id, episode_revision as i32], |row| {
                let start: i32 = row.get(2)?;
                let end: i32 = row.get(3)?;
                Ok(VideoEvidenceRef {
                    evidence_kind: row.get(0)?,
                    evidence_id: row.get(1)?,
                    start_offset: (start >= 0).then_some(start as u32),
                    end_offset: (end >= 0).then_some(end as u32),
                    quote: row.get(4)?,
                })
            })?
            .collect::<duckdb::Result<Vec<_>>>()?)
    }

    pub fn save_video_narrative(&mut self, narrative: &VideoNarrative) -> Result<(), StoreError> {
        if narrative.narrative_id.trim().is_empty()
            || narrative.episode_id.trim().is_empty()
            || narrative.revision == 0
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let episode_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_episodes WHERE episode_id = ?)",
            params![narrative.episode_id],
            |row| row.get(0),
        )?;
        if !episode_exists {
            return Err(StoreError::InvalidVideoRecord);
        }
        let existing_episode: Option<String> = transaction
            .query_row(
                "SELECT episode_id FROM video_narratives WHERE narrative_id = ? LIMIT 1",
                params![narrative.narrative_id],
                |row| row.get(0),
            )
            .optional()?;
        if existing_episode
            .as_deref()
            .is_some_and(|episode_id| episode_id != narrative.episode_id)
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let current_revision: Option<i32> = transaction.query_row(
            "SELECT MAX(revision) FROM video_narratives WHERE narrative_id = ?",
            params![narrative.narrative_id],
            |row| row.get(0),
        )?;
        if current_revision.unwrap_or(0) != narrative.revision.saturating_sub(1) as i32 {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_narratives
                (narrative_id, episode_id, revision, summary, thesis, analysis_mode, review_status,
                 derivation_run_id, thesis_id, thesis_basis, as_of, backtest_ids_json,
                 transcript_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                narrative.narrative_id,
                narrative.episode_id,
                narrative.revision as i32,
                narrative.summary,
                narrative.thesis,
                video_analysis_mode_as_str(narrative.analysis_mode),
                video_review_status_as_str(narrative.review_status),
                narrative.derivation_run_id,
                narrative.thesis_id,
                narrative.thesis_basis.map(ThesisBasis::as_str),
                narrative.as_of,
                serde_json::to_string(&narrative.backtest_ids).map_err(StoreError::SnapshotJson)?,
                narrative.transcript_hash,
                narrative.created_at,
                narrative.updated_at,
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn video_narrative(
        &self,
        narrative_id: &str,
    ) -> Result<Option<VideoNarrative>, StoreError> {
        self.connection
            .query_row(
                "SELECT narrative_id, episode_id, revision, summary, thesis, analysis_mode,
                        review_status, derivation_run_id, thesis_id, thesis_basis, as_of,
                        backtest_ids_json, transcript_hash, created_at, updated_at
                 FROM video_narratives WHERE narrative_id = ? ORDER BY revision DESC LIMIT 1",
                params![narrative_id],
                raw_video_narrative_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn video_narratives(
        &self,
        episode_id: &str,
        limit: u32,
    ) -> Result<Vec<VideoNarrative>, StoreError> {
        let ids = {
            let mut statement = self.connection.prepare(
                "SELECT narrative_id FROM video_narratives WHERE episode_id = ?
                 GROUP BY narrative_id ORDER BY MAX(revision) DESC, narrative_id LIMIT ?",
            )?;
            statement
                .query_map(params![episode_id, limit.clamp(1, 500) as i32], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<duckdb::Result<Vec<_>>>()?
        };
        ids.into_iter()
            .map(|narrative_id| {
                self.video_narrative(&narrative_id)?
                    .ok_or(StoreError::InvalidVideoRecord)
            })
            .collect()
    }

    pub fn save_video_storyboard(
        &mut self,
        storyboard: &VideoStoryboard,
    ) -> Result<(), StoreError> {
        if storyboard.storyboard_id.trim().is_empty()
            || storyboard.narrative_id.trim().is_empty()
            || storyboard.revision == 0
            || storyboard.schema_version.trim().is_empty()
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let narrative_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_narratives WHERE narrative_id = ?)",
            params![storyboard.narrative_id],
            |row| row.get(0),
        )?;
        let existing_narrative: Option<String> = transaction
            .query_row(
                "SELECT narrative_id FROM video_storyboards WHERE storyboard_id = ? LIMIT 1",
                params![storyboard.storyboard_id],
                |row| row.get(0),
            )
            .optional()?;
        let current_revision: Option<i32> = transaction.query_row(
            "SELECT MAX(revision) FROM video_storyboards WHERE storyboard_id = ?",
            params![storyboard.storyboard_id],
            |row| row.get(0),
        )?;
        if !narrative_exists
            || existing_narrative
                .as_deref()
                .is_some_and(|narrative_id| narrative_id != storyboard.narrative_id)
            || current_revision.unwrap_or(0) != storyboard.revision.saturating_sub(1) as i32
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_storyboards
                (storyboard_id, narrative_id, revision, schema_version, review_status,
                 thesis_id, backtest_refs_json, source_transcript_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                storyboard.storyboard_id,
                storyboard.narrative_id,
                storyboard.revision as i32,
                storyboard.schema_version,
                video_review_status_as_str(storyboard.review_status),
                storyboard.thesis_id,
                serde_json::to_string(&storyboard.backtest_refs)
                    .map_err(StoreError::SnapshotJson)?,
                storyboard.source_transcript_hash,
                storyboard.created_at,
                storyboard.updated_at,
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn save_video_scene(&mut self, scene: &VideoScene) -> Result<(), StoreError> {
        if scene.scene_id.trim().is_empty()
            || scene.storyboard_id.trim().is_empty()
            || scene.purpose.trim().is_empty()
            || scene.revision == 0
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let storyboard_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_storyboards WHERE storyboard_id = ?)",
            params![scene.storyboard_id],
            |row| row.get(0),
        )?;
        let existing_storyboard: Option<String> = transaction
            .query_row(
                "SELECT storyboard_id FROM video_scenes WHERE scene_id = ? LIMIT 1",
                params![scene.scene_id],
                |row| row.get(0),
            )
            .optional()?;
        let current_revision: Option<i32> = transaction.query_row(
            "SELECT MAX(revision) FROM video_scenes WHERE scene_id = ?",
            params![scene.scene_id],
            |row| row.get(0),
        )?;
        if !storyboard_exists
            || existing_storyboard
                .as_deref()
                .is_some_and(|storyboard_id| storyboard_id != scene.storyboard_id)
            || current_revision.unwrap_or(0) != scene.revision.saturating_sub(1) as i32
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_scenes
                (scene_id, storyboard_id, revision, ordinal, purpose, narration_text,
                 visual_intent, duration_ms, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                scene.scene_id,
                scene.storyboard_id,
                scene.revision as i32,
                scene.ordinal as i32,
                scene.purpose,
                scene.narration_text,
                scene.visual_intent,
                scene.duration_ms.map(|value| value as i64),
                scene.created_at,
                scene.updated_at,
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    pub fn save_video_shot(&mut self, shot: &VideoShot) -> Result<(), StoreError> {
        if shot.shot_id.trim().is_empty()
            || shot.scene_id.trim().is_empty()
            || shot.shot_type.trim().is_empty()
            || shot.revision == 0
            || shot.duration_ms == 0
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        let transaction = self.connection.transaction()?;
        let scene_exists: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM video_scenes WHERE scene_id = ?)",
            params![shot.scene_id],
            |row| row.get(0),
        )?;
        let existing_scene: Option<String> = transaction
            .query_row(
                "SELECT scene_id FROM video_shots WHERE shot_id = ? LIMIT 1",
                params![shot.shot_id],
                |row| row.get(0),
            )
            .optional()?;
        let current_revision: Option<i32> = transaction.query_row(
            "SELECT MAX(revision) FROM video_shots WHERE shot_id = ?",
            params![shot.shot_id],
            |row| row.get(0),
        )?;
        if !scene_exists
            || existing_scene
                .as_deref()
                .is_some_and(|scene_id| scene_id != shot.scene_id)
            || current_revision.unwrap_or(0) != shot.revision.saturating_sub(1) as i32
        {
            return Err(StoreError::InvalidVideoRecord);
        }
        transaction.execute(
            "INSERT INTO video_shots
                (shot_id, scene_id, revision, ordinal, shot_type, duration_ms,
                 camera_motion, visual_prompt, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                shot.shot_id,
                shot.scene_id,
                shot.revision as i32,
                shot.ordinal as i32,
                shot.shot_type,
                shot.duration_ms as i64,
                shot.camera_motion,
                shot.visual_prompt,
                video_shot_status_as_str(shot.status),
                shot.created_at,
                shot.updated_at,
            ],
        )?;
        transaction.commit()?;
        Ok(())
    }

    #[cfg(test)]
    fn has_table(&self, table: &str) -> Result<bool, StoreError> {
        let count: i64 = self.connection.query_row(
            "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'main' AND table_name = ?",
            params![table],
            |row| row.get(0),
        )?;
        Ok(count == 1)
    }
}

fn raw_video_edl_revision_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoEdlRevision> {
    Ok(VideoEdlRevision {
        timeline_id: row.get(0)?,
        revision: row.get::<_, i32>(1)?.max(0) as u32,
        project_id: row.get(2)?,
        project_revision: row.get::<_, i32>(3)?.max(0) as u32,
        episode_id: row.get(4)?,
        episode_revision: row.get::<_, i32>(5)?.max(0) as u32,
        storyboard_id: row.get(6)?,
        storyboard_revision: row.get::<_, i32>(7)?.max(0) as u32,
        profile_id: row.get(8)?,
        profile_revision: row.get::<_, i32>(9)?.max(0) as u32,
        schema_version: row.get(10)?,
        build_version: row.get(11)?,
        build_status: row.get(12)?,
        timeline_hash: row.get(13)?,
        input_fingerprint: row.get(14)?,
        manifest_json: row.get(15)?,
        findings_json: row.get(16)?,
        created_at: row.get(17)?,
    })
}

fn video_project_status_as_str(status: VideoProjectStatus) -> &'static str {
    match status {
        VideoProjectStatus::Draft => "draft",
        VideoProjectStatus::InReview => "in_review",
        VideoProjectStatus::Ready => "ready",
        VideoProjectStatus::Rendering => "rendering",
        VideoProjectStatus::Exported => "exported",
        VideoProjectStatus::Archived => "archived",
    }
}

fn video_episode_status_as_str(status: VideoEpisodeStatus) -> &'static str {
    match status {
        VideoEpisodeStatus::Draft => "draft",
        VideoEpisodeStatus::InReview => "in_review",
        VideoEpisodeStatus::Ready => "ready",
        VideoEpisodeStatus::Archived => "archived",
    }
}

fn video_episode_origin_as_str(origin: VideoEpisodeOrigin) -> &'static str {
    origin.as_str()
}

fn video_review_status_as_str(status: VideoReviewStatus) -> &'static str {
    match status {
        VideoReviewStatus::Draft => "draft",
        VideoReviewStatus::Candidate => "candidate",
        VideoReviewStatus::InReview => "in_review",
        VideoReviewStatus::Approved => "approved",
        VideoReviewStatus::Rejected => "rejected",
    }
}

fn video_analysis_mode_as_str(mode: VideoAnalysisMode) -> &'static str {
    match mode {
        VideoAnalysisMode::HumanAuthored => "human_authored",
        VideoAnalysisMode::DeterministicCandidate => "deterministic_candidate",
        VideoAnalysisMode::ModelAssisted => "model_assisted",
        VideoAnalysisMode::Mixed => "mixed",
        VideoAnalysisMode::ThesisBacktest => "thesis_backtest",
    }
}

fn parse_video_analysis_mode(value: String) -> duckdb::Result<VideoAnalysisMode> {
    match value.as_str() {
        "human_authored" => Ok(VideoAnalysisMode::HumanAuthored),
        "deterministic_candidate" => Ok(VideoAnalysisMode::DeterministicCandidate),
        "model_assisted" => Ok(VideoAnalysisMode::ModelAssisted),
        "mixed" => Ok(VideoAnalysisMode::Mixed),
        "thesis_backtest" => Ok(VideoAnalysisMode::ThesisBacktest),
        _ => Err(duckdb::Error::ToSqlConversionFailure(Box::new(
            std::io::Error::other("invalid Video narrative analysis mode"),
        ))),
    }
}

fn parse_video_review_status(value: String) -> duckdb::Result<VideoReviewStatus> {
    match value.as_str() {
        "draft" => Ok(VideoReviewStatus::Draft),
        "candidate" => Ok(VideoReviewStatus::Candidate),
        "in_review" => Ok(VideoReviewStatus::InReview),
        "approved" => Ok(VideoReviewStatus::Approved),
        "rejected" => Ok(VideoReviewStatus::Rejected),
        _ => Err(duckdb::Error::ToSqlConversionFailure(Box::new(
            std::io::Error::other("invalid Video review status"),
        ))),
    }
}

fn video_shot_status_as_str(status: VideoShotStatus) -> &'static str {
    match status {
        VideoShotStatus::Planned => "planned",
        VideoShotStatus::Ready => "ready",
        VideoShotStatus::Rendering => "rendering",
        VideoShotStatus::Blocked => "blocked",
        VideoShotStatus::Complete => "complete",
    }
}

fn parse_video_project_status(value: String) -> duckdb::Result<VideoProjectStatus> {
    match value.as_str() {
        "draft" => Ok(VideoProjectStatus::Draft),
        "in_review" => Ok(VideoProjectStatus::InReview),
        "ready" => Ok(VideoProjectStatus::Ready),
        "rendering" => Ok(VideoProjectStatus::Rendering),
        "exported" => Ok(VideoProjectStatus::Exported),
        "archived" => Ok(VideoProjectStatus::Archived),
        _ => Err(duckdb::Error::ToSqlConversionFailure(Box::new(
            std::io::Error::other("invalid video project status"),
        ))),
    }
}

fn raw_video_project_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoProject> {
    Ok(VideoProject {
        project_id: row.get(0)?,
        revision: row.get::<_, i32>(1)?.max(0) as u32,
        title: row.get(2)?,
        language: row.get(3)?,
        target_platform: row.get(4)?,
        target_duration_ms: row
            .get::<_, Option<i64>>(5)?
            .map(|value| value.max(0) as u64),
        audience: row.get(6)?,
        style_profile: row.get(7)?,
        status: parse_video_project_status(row.get(8)?)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn raw_video_asset_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoAsset> {
    Ok(VideoAsset {
        asset_id: row.get(0)?,
        revision: row.get::<_, i32>(1)?.max(0) as u32,
        asset_kind: row.get(2)?,
        relative_path: row.get(3)?,
        mime_type: row.get(4)?,
        content_hash: row.get(5)?,
        width: row
            .get::<_, Option<i32>>(6)?
            .map(|value| value.max(0) as u32),
        height: row
            .get::<_, Option<i32>>(7)?
            .map(|value| value.max(0) as u32),
        duration_ms: row
            .get::<_, Option<i64>>(8)?
            .map(|value| value.max(0) as u64),
        provider: row.get(9)?,
        workflow_id: row.get(10)?,
        model: row.get(11)?,
        reproducibility: row.get(12)?,
        capability_state: row.get(13)?,
        license_state: row.get(14)?,
        job_id: row.get(15)?,
        created_at: row.get(16)?,
    })
}

fn raw_video_workflow_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoWorkflow> {
    let parameters_json: String = row.get(6)?;
    let parameters = serde_json::from_str(&parameters_json).map_err(|error| {
        duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(error.to_string())))
    })?;
    Ok(VideoWorkflow {
        workflow_id: row.get(0)?,
        revision: row.get::<_, i32>(1)?.max(0) as u32,
        capability: row.get(2)?,
        provider_adapter: row.get(3)?,
        schema_version: row.get(4)?,
        model_identity: row.get(5)?,
        parameters,
        created_at: row.get(7)?,
    })
}

fn raw_video_job_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoJob> {
    let parse_json = |value: Option<String>| -> duckdb::Result<Option<Value>> {
        value
            .map(|text| {
                serde_json::from_str(&text).map_err(|error| {
                    duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(
                        error.to_string(),
                    )))
                })
            })
            .transpose()
    };
    Ok(VideoJob {
        job_id: row.get(0)?,
        operation: row.get(1)?,
        status: row.get(2)?,
        input_revision: row
            .get::<_, Option<i32>>(3)?
            .map(|value| value.max(0) as u32),
        progress_millis: row.get::<_, i32>(4)?.max(0) as u32,
        cancellation_requested: row.get(5)?,
        resource_estimate: parse_json(row.get(6)?)?,
        output_manifest: parse_json(row.get(7)?)?,
        safe_error_message: row.get(8)?,
        started_at: row.get(9)?,
        finished_at: row.get(10)?,
        created_at: row.get(11)?,
    })
}

fn parse_video_episode_status(value: String) -> duckdb::Result<VideoEpisodeStatus> {
    match value.as_str() {
        "draft" => Ok(VideoEpisodeStatus::Draft),
        "in_review" => Ok(VideoEpisodeStatus::InReview),
        "ready" => Ok(VideoEpisodeStatus::Ready),
        "archived" => Ok(VideoEpisodeStatus::Archived),
        _ => Err(duckdb::Error::ToSqlConversionFailure(Box::new(
            std::io::Error::other("invalid video episode status"),
        ))),
    }
}

fn raw_video_episode_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoEpisode> {
    Ok(VideoEpisode {
        episode_id: row.get(0)?,
        project_id: row.get(1)?,
        revision: row.get::<_, i32>(2)?.max(0) as u32,
        title: row.get(3)?,
        as_of: row.get(4)?,
        disclosure: row.get(5)?,
        status: parse_video_episode_status(row.get(6)?)?,
        thesis_id: row.get(7)?,
        transcript_id: row.get(8)?,
        transcript_hash: row.get(9)?,
        origin: row
            .get::<_, Option<String>>(10)?
            .as_deref()
            .and_then(VideoEpisodeOrigin::parse)
            .unwrap_or_default(),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn raw_video_narrative_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<VideoNarrative> {
    Ok(VideoNarrative {
        narrative_id: row.get(0)?,
        episode_id: row.get(1)?,
        revision: row.get::<_, i32>(2)?.max(0) as u32,
        summary: row.get(3)?,
        thesis: row.get(4)?,
        analysis_mode: parse_video_analysis_mode(row.get(5)?)?,
        review_status: parse_video_review_status(row.get(6)?)?,
        derivation_run_id: row.get(7)?,
        thesis_id: row.get(8)?,
        thesis_basis: row
            .get::<_, Option<String>>(9)?
            .as_deref()
            .and_then(ThesisBasis::parse),
        as_of: row.get(10)?,
        backtest_ids: row
            .get::<_, Option<String>>(11)?
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default(),
        transcript_hash: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn video_evidence_has_complete_span(evidence: &VideoEvidenceRef) -> bool {
    matches!(
        (
            evidence.start_offset,
            evidence.end_offset,
            evidence.quote.as_deref()
        ),
        (Some(start), Some(end), Some(quote)) if start < end && !quote.trim().is_empty()
    )
}

fn validate_video_evidence(
    connection: &Connection,
    parent_id: &str,
    parent_revision: u32,
    evidence: &VideoEvidenceRef,
) -> Result<(), StoreError> {
    if parent_id.trim().is_empty()
        || parent_revision == 0
        || evidence.evidence_id.trim().is_empty()
        || !nip_domain::valid_video_evidence_kind(evidence.evidence_kind.as_str())
        || (parent_id == "audio-cue"
            && evidence.evidence_kind == "event"
            && !video_evidence_has_complete_span(evidence))
        || matches!((evidence.start_offset, evidence.end_offset), (Some(start), Some(end)) if start > end)
        // Backtest/thesis refs are pure id refs: they never carry a span.
        || (matches!(evidence.evidence_kind.as_str(), "backtest" | "thesis")
            && (evidence.start_offset.is_some()
                || evidence.end_offset.is_some()
                || evidence.quote.is_some()))
    {
        return Err(StoreError::InvalidVideoEvidence);
    }
    let exists: bool = match evidence.evidence_kind.as_str() {
        "event" => connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_events WHERE event_id = ?)",
            params![evidence.evidence_id],
            |row| row.get(0),
        )?,
        "claim" => connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_claims WHERE claim_id = ?)",
            params![evidence.evidence_id],
            |row| row.get(0),
        )?,
        "backtest" => connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_backtest_evidence WHERE backtest_id = ?)",
            params![evidence.evidence_id],
            |row| row.get(0),
        )?,
        "thesis" => connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM nip_theses WHERE thesis_id = ?)",
            params![evidence.evidence_id],
            |row| row.get(0),
        )?,
        _ => false,
    };
    if !exists {
        return Err(StoreError::InvalidVideoEvidence);
    }
    let has_span = evidence.start_offset.is_some()
        || evidence.end_offset.is_some()
        || evidence.quote.is_some();
    if has_span {
        let (Some(start), Some(end), Some(quote)) = (
            evidence.start_offset,
            evidence.end_offset,
            evidence.quote.as_deref(),
        ) else {
            return Err(StoreError::InvalidVideoEvidence);
        };
        let (Ok(start_usize), Ok(end_usize)) = (usize::try_from(start), usize::try_from(end))
        else {
            return Err(StoreError::InvalidVideoEvidence);
        };
        let matches_retained_span = match evidence.evidence_kind.as_str() {
            "event" => {
                let source: Option<(Option<String>, Option<String>)> = connection
                    .query_row(
                        "SELECT e.content_text, t.transcript_text
                         FROM nip_events e
                         LEFT JOIN nip_acquisition_transcripts t ON t.event_id = e.event_id
                         WHERE e.event_id = ?",
                        params![evidence.evidence_id],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                source.is_some_and(|(content, transcript)| {
                    [content.as_deref(), transcript.as_deref()]
                        .into_iter()
                        .flatten()
                        .any(|text| {
                            Store::unicode_character_span_matches(
                                text,
                                quote,
                                start_usize,
                                end_usize,
                            )
                        })
                })
            }
            "claim" => {
                let mut statement = connection.prepare(
                    "SELECT e.content_text, t.transcript_text, ce.quote, ce.start_offset, ce.end_offset
                     FROM nip_claim_evidence ce
                     JOIN nip_events e ON e.event_id = ce.event_id
                     LEFT JOIN nip_acquisition_transcripts t ON t.event_id = e.event_id
                     WHERE ce.claim_id = ? ORDER BY ce.event_id",
                )?;
                let rows = statement.query_map(params![evidence.evidence_id], |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<i32>>(3)?,
                        row.get::<_, Option<i32>>(4)?,
                    ))
                })?;
                let mut matched = false;
                for row in rows {
                    let (source, transcript, stored_quote, stored_start, stored_end) = row?;
                    let (Some(stored_quote), Some(stored_start), Some(stored_end)) =
                        (stored_quote, stored_start, stored_end)
                    else {
                        continue;
                    };
                    if stored_quote == quote
                        && usize::try_from(stored_start).ok() == Some(start_usize)
                        && usize::try_from(stored_end).ok() == Some(end_usize)
                        && [source.as_deref(), transcript.as_deref()]
                            .into_iter()
                            .flatten()
                            .any(|text| {
                                Store::unicode_character_span_matches(
                                    text,
                                    quote,
                                    start_usize,
                                    end_usize,
                                )
                            })
                    {
                        matched = true;
                        break;
                    }
                }
                matched
            }
            _ => false,
        };
        if !matches_retained_span {
            return Err(StoreError::InvalidVideoEvidence);
        }
    }
    Ok(())
}

fn agent_evidence_matches(content: &str, evidence: &ClaimEvidence) -> bool {
    let (Some(quote), Some(start), Some(end)) = (
        evidence.quote.as_deref(),
        evidence.start_offset,
        evidence.end_offset,
    ) else {
        return false;
    };
    if quote.trim().is_empty() || start >= end {
        return false;
    }
    let chars: Vec<char> = content.chars().collect();
    let (start, end) = (start as usize, end as usize);
    if end > chars.len() {
        return false;
    }
    chars[start..end].iter().collect::<String>() == quote
}

fn apply_migrations(connection: &mut Connection) -> Result<u32, StoreError> {
    apply_migrations_through(connection, LATEST_SCHEMA_VERSION)
}

fn apply_migrations_through(
    connection: &mut Connection,
    target_version: u32,
) -> Result<u32, StoreError> {
    if target_version == 0 || target_version > LATEST_SCHEMA_VERSION {
        return Err(StoreError::FutureSchema {
            found: target_version,
            supported: LATEST_SCHEMA_VERSION,
        });
    }
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS nip_schema_migrations (
             version INTEGER PRIMARY KEY,
             name VARCHAR NOT NULL,
             applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
         );",
    )?;

    let current_version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM nip_schema_migrations",
        [],
        |row| row.get(0),
    )?;
    let mut current_version = u32::try_from(current_version).unwrap_or(u32::MAX);
    if current_version > LATEST_SCHEMA_VERSION {
        return Err(StoreError::FutureSchema {
            found: current_version,
            supported: LATEST_SCHEMA_VERSION,
        });
    }

    let mut applied_any = false;
    if current_version < 1 {
        apply_migration(connection, 1, "core", MIGRATION_1)?;
        current_version = 1;
        applied_any = true;
    }
    if current_version < 2 {
        apply_migration(connection, 2, "podcast_feeds", MIGRATION_2)?;
        applied_any = true;
    }
    if current_version < 3 {
        apply_migration(connection, 3, "podcast_transcripts", MIGRATION_3)?;
        applied_any = true;
    }
    if current_version < 4 {
        apply_migration(connection, 4, "claims", MIGRATION_4)?;
        applied_any = true;
    }
    if current_version < 5 {
        apply_migration(connection, 5, "semantic_indexes", MIGRATION_5)?;
        current_version = 5;
        applied_any = true;
    }
    if current_version < 6 {
        apply_migration(connection, 6, "phase3_research", MIGRATION_6)?;
        applied_any = true;
    }
    if current_version < 7 {
        apply_migration(connection, 7, "phase2_graph", MIGRATION_7)?;
        applied_any = true;
    }
    if current_version < 8 {
        apply_migration(connection, 8, "provider_consent_audit", MIGRATION_8)?;
        applied_any = true;
    }
    if current_version < 9 {
        apply_migration(connection, 9, "source_registry", MIGRATION_9)?;
        current_version = 9;
        applied_any = true;
    }
    if current_version < 10 {
        apply_migration(connection, 10, "publisher_transcripts", MIGRATION_10)?;
        applied_any = true;
    }
    if current_version < 11 {
        apply_migration(connection, 11, "video_workspace", MIGRATION_11)?;
        applied_any = true;
    }
    if current_version < 12 {
        apply_migration(
            connection,
            12,
            "video_visual_specs_and_exports",
            MIGRATION_12,
        )?;
        applied_any = true;
    }
    if current_version < 13 {
        apply_migration(connection, 13, "agent_narrative_graph", MIGRATION_13)?;
        applied_any = true;
    }
    if current_version < 14 {
        apply_migration(connection, 14, "video_edl", MIGRATION_14)?;
        applied_any = true;
    }
    if current_version < 15 {
        apply_migration(connection, 15, "video_qa_reports", MIGRATION_15)?;
        applied_any = true;
    }
    if current_version < 16 {
        apply_migration(connection, 16, "video_audio_cues", MIGRATION_16)?;
        applied_any = true;
    }
    if current_version < 17 {
        apply_migration(connection, 17, "video_export_producer", MIGRATION_17)?;
        applied_any = true;
    }
    if current_version < 18 {
        apply_claim_evidence_span_repair(connection)?;
        applied_any = true;
    }
    if current_version < 19 {
        apply_migration(
            connection,
            19,
            "f2_thesis_transcript_backtest",
            MIGRATION_19,
        )?;
        applied_any = true;
    }
    if current_version < 20 {
        apply_migration(connection, 20, "f7_5_thesis_backtest_check", MIGRATION_20)?;
        applied_any = true;
    }
    if current_version < 21 {
        apply_migration(connection, 21, "acquisition_bindings", MIGRATION_21)?;
        applied_any = true;
    }
    if current_version < 22 {
        apply_migration(connection, 22, "single_item_acquisition", MIGRATION_22)?;
        applied_any = true;
    }
    if current_version < 23 && target_version >= 23 {
        apply_migration(connection, 23, "nip_phase5", MIGRATION_23)?;
        current_version = 23;
        applied_any = true;
    }
    if current_version < 24 && target_version >= 24 {
        apply_migration(connection, 24, "source_registry_overlay", MIGRATION_24)?;
        applied_any = true;
    }
    if current_version < 25 && target_version >= 25 {
        apply_migration(connection, 25, "fina_unified_runtime", MIGRATION_25)?;
        applied_any = true;
    }
    if current_version < 26 && target_version >= 26 {
        apply_migration(connection, 26, "fina_source_archive", MIGRATION_26)?;
        applied_any = true;
    }
    if current_version < 27 && target_version >= 27 {
        apply_migration(connection, 27, "fina_worker_idempotency", MIGRATION_27)?;
        applied_any = true;
    }
    if current_version < 28 && target_version >= 28 {
        apply_migration(connection, 28, "fina_job_state_history", MIGRATION_28)?;
        applied_any = true;
    }
    if current_version < 29 && target_version >= 29 {
        apply_migration(connection, 29, "fina_worker_schedule_state", MIGRATION_29)?;
        applied_any = true;
    }
    if current_version < 30 && target_version >= 30 {
        apply_migration(connection, 30, "narrative_build_results", MIGRATION_30)?;
        apply_migration(connection, 31, "podcast_transcription_jobs", MIGRATION_31)?;
        applied_any = true;
    }
    if current_version < 32 && target_version >= 32 {
        apply_migration(connection, 32, "nip_entity_instrument_bridge", MIGRATION_32)?;
        applied_any = true;
    }
    if current_version < 33 && target_version >= 33 {
        apply_migration(connection, 33, "llm_entity_provenance", MIGRATION_33)?;
        applied_any = true;
    }
    if current_version < 34 && target_version >= 34 {
        apply_migration(
            connection,
            34,
            "backfill_llm_claim_review_projection",
            MIGRATION_34,
        )?;
        applied_any = true;
    }
    if applied_any {
        // Migration 0009 rebuilds tables (DROP/RENAME). DuckDB cannot replay
        // those catalog records from a WAL left behind by a crashed process, so
        // flush the migration into the database file immediately.
        connection.execute_batch("CHECKPOINT;")?;
    }
    let applied_version: i64 = connection.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM nip_schema_migrations",
        [],
        |row| row.get(0),
    )?;
    Ok(u32::try_from(applied_version).unwrap_or_default())
}

fn apply_migration(
    connection: &mut Connection,
    version: i32,
    name: &str,
    sql: &str,
) -> Result<(), StoreError> {
    let transaction = connection.transaction()?;
    transaction.execute_batch(sql)?;
    transaction.execute(
        "INSERT INTO nip_schema_migrations (version, name) VALUES (?, ?)",
        params![version, name],
    )?;
    transaction.commit()?;
    Ok(())
}

/// Legacy bridge extractions stored quotes with no offsets (and occasionally a
/// quote whose capitalization differed from the transcript). Restore the
/// invariant that every stored quote is exactly selected by its stored span.
/// Rows whose quote cannot be located are left untouched rather than guessed.
fn apply_claim_evidence_span_repair(connection: &mut Connection) -> Result<(), StoreError> {
    let transaction = connection.transaction()?;
    let rows = {
        let mut statement = transaction.prepare(
            "SELECT ce.claim_id, ce.event_id, ce.quote, ce.start_offset, ce.end_offset, e.content_text
             FROM nip_claim_evidence ce
             JOIN nip_events e ON e.event_id = ce.event_id",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i32>>(3)?,
                row.get::<_, Option<i32>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    {
        let mut update = transaction.prepare(
            "UPDATE nip_claim_evidence
             SET quote = ?, start_offset = ?, end_offset = ?
             WHERE claim_id = ? AND event_id = ?",
        )?;
        for (claim_id, event_id, quote, start, end, text) in rows {
            let (Some(quote), Some(text)) = (quote, text) else {
                continue;
            };
            if quote.trim().is_empty() {
                continue;
            }
            let Some((start_offset, end_offset, exact_quote)) =
                resolve_claim_evidence_span(&text, &quote, start, end)
            else {
                continue;
            };
            if Some(start_offset as i32) == start
                && Some(end_offset as i32) == end
                && exact_quote == quote
            {
                continue;
            }
            update.execute(params![
                exact_quote,
                start_offset as i32,
                end_offset as i32,
                claim_id,
                event_id
            ])?;
        }
    }

    transaction.execute(
        "INSERT INTO nip_schema_migrations (version, name) VALUES (?, ?)",
        params![18, "claim_evidence_spans"],
    )?;
    transaction.commit()?;
    Ok(())
}

fn resolve_claim_evidence_span(
    text: &str,
    quote: &str,
    hinted_start: Option<i32>,
    hinted_end: Option<i32>,
) -> Option<(u32, u32, String)> {
    let characters: Vec<char> = text.chars().collect();
    let quote_characters: Vec<char> = quote.chars().collect();
    if quote_characters.is_empty() || quote_characters.len() > characters.len() {
        return None;
    }

    let hinted_start = hinted_start.and_then(|value| u32::try_from(value).ok());
    let hinted_end = hinted_end.and_then(|value| u32::try_from(value).ok());
    if let (Some(start), Some(end)) = (hinted_start, hinted_end) {
        if let (Ok(start), Ok(end)) = (usize::try_from(start), usize::try_from(end)) {
            if start < end
                && end <= characters.len()
                && characters[start..end] == quote_characters[..]
            {
                return Some((start as u32, end as u32, quote.to_owned()));
            }
        }
    }

    let mut exact = characters
        .windows(quote_characters.len())
        .enumerate()
        .filter_map(|(index, window)| (window == quote_characters.as_slice()).then_some(index));
    if let Some(index) = exact.next() {
        if exact.next().is_none() {
            let end = index + quote_characters.len();
            return Some((index as u32, end as u32, quote.to_owned()));
        }
    }

    let (normalized_text, origins) = normalized_characters_with_origins(text);
    let (normalized_quote, _) = normalized_characters_with_origins(quote);
    if normalized_quote.is_empty() || normalized_quote.len() > normalized_text.len() {
        return None;
    }
    let mut fallback = normalized_text
        .windows(normalized_quote.len())
        .enumerate()
        .filter_map(|(index, window)| (window == normalized_quote.as_slice()).then_some(index));
    if let Some(index) = fallback.next() {
        if fallback.next().is_none() {
            return span_from_normalized(&characters, &origins, index, normalized_quote.len());
        }
    }

    // The provider occasionally trims or reorders a word at one end of an
    // otherwise verbatim excerpt. Accept only a long common substring so a
    // repair cannot silently attach an unrelated passage.
    let (start, _, length) = longest_common_substring(&normalized_text, &normalized_quote)?;
    if length < 30 || length * 2 < normalized_quote.len() {
        return None;
    }
    span_from_normalized(&characters, &origins, start, length)
}

fn span_from_normalized(
    characters: &[char],
    origins: &[usize],
    start: usize,
    length: usize,
) -> Option<(u32, u32, String)> {
    let last_normalized = start.checked_add(length)?.checked_sub(1)?;
    let original_start = *origins.get(start)?;
    let original_end = *origins.get(last_normalized)? + 1;
    let exact_quote = characters
        .get(original_start..original_end)?
        .iter()
        .collect::<String>();
    Some((original_start as u32, original_end as u32, exact_quote))
}

fn normalized_characters_with_origins(text: &str) -> (Vec<char>, Vec<usize>) {
    let mut normalized = Vec::new();
    let mut origins = Vec::new();
    let mut previous_whitespace = false;
    for (index, character) in text.chars().enumerate() {
        if character.is_whitespace() {
            if previous_whitespace {
                continue;
            }
            normalized.push(' ');
            origins.push(index);
            previous_whitespace = true;
        } else {
            for lowercase in character.to_lowercase() {
                normalized.push(lowercase);
                origins.push(index);
            }
            previous_whitespace = false;
        }
    }
    (normalized, origins)
}

/// Longest common substring over normalized characters. Returns the start in
/// the haystack, the start in the needle, and the length.
fn longest_common_substring(haystack: &[char], needle: &[char]) -> Option<(usize, usize, usize)> {
    if haystack.is_empty() || needle.is_empty() {
        return None;
    }
    let mut previous = vec![0_usize; needle.len() + 1];
    let mut best = (0_usize, 0_usize, 0_usize);
    for (row, character) in haystack.iter().enumerate() {
        let mut current = vec![0_usize; needle.len() + 1];
        for (column, needle_character) in needle.iter().enumerate() {
            if character == needle_character {
                let length = previous[column] + 1;
                current[column + 1] = length;
                if length > best.2 {
                    best = (row + 1 - length, column + 1 - length, length);
                }
            }
        }
        previous = current;
    }
    (best.2 > 0).then_some(best)
}

fn sql_string_literal(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "''"))
}

fn snapshot_digest(root: &Path) -> Result<(u64, String), StoreError> {
    let mut files = Vec::new();
    collect_snapshot_files(root, root, &mut files)?;
    files.sort_by(|left, right| left.0.cmp(&right.0));
    let mut digest = Sha256::new();
    for (relative, path) in &files {
        digest.update(relative.as_bytes());
        digest.update([0]);
        digest.update(fs::read(path).map_err(StoreError::SnapshotIo)?);
    }
    Ok((files.len() as u64, format!("{:x}", digest.finalize())))
}

fn collect_snapshot_files(
    root: &Path,
    directory: &Path,
    files: &mut Vec<(String, PathBuf)>,
) -> Result<(), StoreError> {
    let mut entries = fs::read_dir(directory)
        .map_err(StoreError::SnapshotIo)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(StoreError::SnapshotIo)?;
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        if path.is_dir() {
            collect_snapshot_files(root, &path, files)?;
        } else if path.file_name().and_then(|name| name.to_str())
            != Some("nip-snapshot-manifest.json")
        {
            let relative = path
                .strip_prefix(root)
                .map_err(|_| StoreError::InvalidSnapshotPath)?
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/");
            files.push((relative, path));
        }
    }
    Ok(())
}

fn registry_state_as_str(state: SourceState) -> &'static str {
    state.as_str()
}

fn subscription_state_as_str(state: PodcastSubscriptionState) -> &'static str {
    match state {
        PodcastSubscriptionState::Active => "active",
        PodcastSubscriptionState::Paused => "paused",
        PodcastSubscriptionState::Removed => "removed",
    }
}

fn episode_state_as_str(state: PodcastEpisodeState) -> &'static str {
    match state {
        PodcastEpisodeState::AwaitingLocalTranscription => "awaiting_local_transcription",
        PodcastEpisodeState::TranscriptionUnavailable => "transcription_unavailable",
        PodcastEpisodeState::Transcribed => "transcribed",
        PodcastEpisodeState::Failed => "failed",
    }
}

fn episode_identity(episode: &PodcastEpisode) -> Result<String, StoreError> {
    if let Some(guid) = episode
        .source_native_id
        .as_deref()
        .map(str::trim)
        .filter(|guid| !guid.is_empty())
    {
        return Ok(format!("guid:{guid}"));
    }
    episode
        .canonical_url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .map(|url| format!("url:{url}"))
        .ok_or(StoreError::MissingEpisodeIdentity)
}

fn stable_episode_id(source_id: &str, identity_key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(source_id.as_bytes());
    hasher.update([0]);
    hasher.update(identity_key.as_bytes());
    let digest = hasher.finalize();
    let hex = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("episode-{}", &hex[..32])
}

fn audio_sample_duration_matches(samples: u64, rate: u32, duration_ms: u64) -> bool {
    let denominator = u128::from(rate);
    let numerator = u128::from(samples) * 1_000;
    let measured = (numerator + denominator / 2) / denominator;
    measured.abs_diff(u128::from(duration_ms)) <= 1
}

fn valid_content_sha256(value: &str) -> bool {
    let value = value.strip_prefix("sha256:").unwrap_or(value);
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn canonical_acquisition_locator(value: &str) -> String {
    value.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn valid_media_relative_path(value: &str) -> bool {
    let path = Path::new(value);
    !value.trim().is_empty()
        && !value.contains(['\\', ':', '\0'])
        && !path.is_absolute()
        && path
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
}

fn persist_item_derivation(
    transaction: &Transaction<'_>,
    batch: &AcquisitionBatch,
    item: &AcquisitionItem,
    worker_site_id: &str,
    event_id: &str,
    source_id: &str,
    known_at: DateTime<Utc>,
) -> Result<(), StoreError> {
    if item.claims.is_empty() && item.entities.is_empty() && item.derivation_manifest.is_none() {
        return Ok(());
    }

    let serialized_output = serde_json::to_vec(&(&item.claims, &item.entities))
        .map_err(StoreError::AcquisitionPayloadSerialization)?;
    let output_hash = hex_digest(&serialized_output);
    if item
        .derivation_manifest
        .as_ref()
        .is_some_and(|manifest| !manifest.output_hash.eq_ignore_ascii_case(&output_hash))
    {
        return Err(StoreError::InvalidAcquisitionPayload);
    }
    let run_payload_hash = derivation_run_payload_hash(
        batch,
        item,
        worker_site_id,
        event_id,
        source_id,
        &output_hash,
    )?;

    let derivation_identity = format!("{worker_site_id}\0{event_id}\0{}", batch.run_id);
    let derivation_run_id = format!(
        "derivation-{}",
        &hex_digest(derivation_identity.as_bytes())[..32]
    );
    let manifest = item.derivation_manifest.as_ref();
    let claim_status = manifest
        .map(|value| acquisition_completeness_as_str(value.claim_status))
        .unwrap_or("unspecified");
    let entity_status = manifest
        .map(|value| acquisition_completeness_as_str(value.entity_status))
        .unwrap_or("unspecified");
    let claim_windows = manifest.map_or(0, |value| value.claim_windows_covered);
    let entity_windows = manifest.map_or(0, |value| value.entity_windows_covered);
    transaction.execute(
        "INSERT INTO nip_derivation_runs
            (derivation_run_id, event_id, source_id, worker_site_id, worker_item_id,
             worker_run_id, producer_name, producer_version, contract_version, output_hash, run_payload_hash,
             claim_status, entity_status, claim_count, entity_count, claim_windows_covered,
             entity_windows_covered, availability, started_at, completed_at, known_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![
            derivation_run_id,
            event_id,
            source_id,
            worker_site_id,
            item.worker_item_id,
            batch.run_id,
            batch.producer.name,
            batch.producer.version,
            batch.contract_version as i32,
            output_hash,
            run_payload_hash,
            claim_status,
            entity_status,
            item.claims.len() as i32,
            item.entities.len() as i32,
            claim_windows as i32,
            entity_windows as i32,
            acquisition_availability_as_str(item.availability),
            batch.started_at,
            batch.completed_at,
            known_at,
        ],
    )?;

    let claim_ids = item
        .claims
        .iter()
        .map(|claim| {
            let identity = format!("{}\0{}", derivation_run_id, claim.worker_claim_id);
            let claim_id = format!("nip-claim-{}", &hex_digest(identity.as_bytes())[..32]);
            let claim_text = claim.claim_text.clone().unwrap_or_else(|| {
                format!("{} — {} — {}", claim.subject, claim.predicate, claim.object)
            });
            let text_origin = if claim.claim_text.is_some() {
                "producer_paraphrase"
            } else {
                "triplet_rendering"
            };
            transaction.execute(
                "INSERT INTO nip_claims
                    (claim_id, claim_text, speaker_or_author, confidence_millis,
                     extraction_run_id, provider, model, prompt_version, provider_kind,
                     provider_profile_id, reasoning_effort, extracted_at,
                     extraction_tier, review_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)",
                params![
                    claim_id,
                    claim_text,
                    claim.attribution,
                    claim.confidence_millis as i32,
                    derivation_run_id,
                    batch.producer.name,
                    claim.extraction.model,
                    claim.extraction.prompt_version.as_deref().unwrap_or("not_provided"),
                    claim.extraction.extracted_at,
                    claim.extraction.tier.as_str(),
                    claim.review_status.as_str(),
                ],
            )?;
            let (evidence_text, evidence_hash) =
                stored_evidence_payload(transaction, event_id, &claim.evidence)?;
            if !span_matches_text(&evidence_text, &claim.evidence.quote, claim.evidence.start_offset, claim.evidence.end_offset) {
                return Err(StoreError::InvalidAcquisitionPayload);
            }
            transaction.execute(
                "INSERT INTO nip_claim_evidence
                    (claim_id, event_id, quote, start_offset, end_offset, payload_kind, payload_hash)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
                params![
                    claim_id,
                    event_id,
                    claim.evidence.quote,
                    claim.evidence.start_offset as i32,
                    claim.evidence.end_offset as i32,
                    acquisition_payload_as_str(claim.evidence.payload),
                    evidence_hash,
                ],
            )?;
            transaction.execute(
                "INSERT INTO nip_claim_annotations
                    (claim_id, derivation_run_id, worker_site_id, worker_item_id,
                     worker_claim_id, subject, predicate, object, claim_text_origin,
                     claim_type, polarity, certainty_millis, horizon, magnitude_millis,
                     attribution, valid_from, valid_to, availability, known_at, source_output_hash)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params![
                    claim_id,
                    derivation_run_id,
                    worker_site_id,
                    item.worker_item_id,
                    claim.worker_claim_id,
                    claim.subject,
                    claim.predicate,
                    claim.object,
                    text_origin,
                    claim.claim_type.map(acquisition_claim_type_as_str),
                    claim.polarity.map(acquisition_polarity_as_str),
                    claim.certainty_millis.map(i32::from),
                    claim.horizon,
                    claim.magnitude_millis,
                    claim.attribution,
                    claim.valid_from.unwrap_or(item.valid_from),
                    claim.valid_to.or(item.valid_to),
                    acquisition_availability_as_str(item.availability),
                    known_at,
                    output_hash,
                ],
            )?;
            Ok::<(String, &AcquisitionClaim), StoreError>((claim_id, claim))
        })
        .collect::<Result<Vec<_>, _>>()?;

    let mut mention_ids = HashMap::new();
    for entity in &item.entities {
        let identity = format!("{}\0{}", derivation_run_id, entity.worker_entity_id);
        let mention_id = format!("nip-mention-{}", &hex_digest(identity.as_bytes())[..32]);
        transaction.execute(
            "INSERT INTO nip_entity_mentions
                (mention_id, derivation_run_id, event_id, source_id, worker_site_id,
                 worker_item_id, worker_entity_id, surface_form, producer_entity_type,
                 canonical_id_hint, ticker_hint, availability, known_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                mention_id,
                derivation_run_id,
                event_id,
                source_id,
                worker_site_id,
                item.worker_item_id,
                entity.worker_entity_id,
                entity.name,
                entity.entity_type,
                entity.canonical_id,
                entity.ticker,
                acquisition_availability_as_str(item.availability),
                known_at,
            ],
        )?;
        mention_ids.insert(entity.worker_entity_id.as_str(), mention_id.clone());
        for (ordinal, evidence) in entity.evidence.iter().enumerate() {
            let (evidence_text, evidence_hash) =
                stored_evidence_payload(transaction, event_id, evidence)?;
            if !span_matches_text(
                &evidence_text,
                &evidence.quote,
                evidence.start_offset,
                evidence.end_offset,
            ) {
                return Err(StoreError::InvalidAcquisitionPayload);
            }
            transaction.execute(
                "INSERT INTO nip_entity_mention_evidence
                    (mention_id, evidence_ordinal, payload_kind, payload_hash, quote,
                     start_offset, end_offset)
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
                params![
                    mention_id,
                    ordinal as i32,
                    acquisition_payload_as_str(evidence.payload),
                    evidence_hash,
                    evidence.quote,
                    evidence.start_offset as i32,
                    evidence.end_offset as i32,
                ],
            )?;
        }
    }

    for (claim_id, claim) in claim_ids {
        for reference in &claim.entity_refs {
            let mention_id = mention_ids
                .get(reference.worker_entity_id.as_str())
                .ok_or(StoreError::InvalidAcquisitionPayload)?;
            transaction.execute(
                "INSERT INTO nip_claim_entity_links
                    (claim_id, mention_id, role, derivation_run_id, known_at)
                 VALUES (?, ?, ?, ?, ?)",
                params![
                    claim_id,
                    mention_id,
                    acquisition_entity_role_as_str(reference.role),
                    derivation_run_id,
                    known_at,
                ],
            )?;
        }
    }
    Ok(())
}

fn derivation_run_payload_hash(
    batch: &AcquisitionBatch,
    item: &AcquisitionItem,
    worker_site_id: &str,
    event_id: &str,
    source_id: &str,
    output_hash: &str,
) -> Result<String, StoreError> {
    let manifest = item.derivation_manifest.as_ref();
    let payload = (
        event_id,
        source_id,
        worker_site_id,
        item.worker_item_id.as_str(),
        batch.run_id.as_str(),
        batch.producer.name.as_str(),
        batch.producer.version.as_str(),
        batch.contract_version,
        (
            item.worker_source_key.as_str(),
            item.source_url.as_str(),
            item.content_hash.as_str(),
            &item.valid_from,
            &item.valid_to,
        ),
        output_hash,
        (
            manifest.map(|value| acquisition_completeness_as_str(value.claim_status)),
            manifest.map(|value| acquisition_completeness_as_str(value.entity_status)),
            manifest.map_or(item.claims.len() as u32, |value| value.claim_count),
            manifest.map_or(item.entities.len() as u32, |value| value.entity_count),
            manifest.map_or(0, |value| value.claim_windows_covered),
            manifest.map_or(0, |value| value.entity_windows_covered),
        ),
        acquisition_availability_as_str(item.availability),
        &batch.started_at,
        &batch.completed_at,
    );
    let bytes =
        serde_json::to_vec(&payload).map_err(StoreError::AcquisitionPayloadSerialization)?;
    Ok(hex_digest(&bytes))
}

fn normalize_feature_fact_field(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn stored_evidence_payload(
    transaction: &Transaction<'_>,
    event_id: &str,
    span: &nip_domain::AcquisitionEvidenceSpan,
) -> Result<(String, String), StoreError> {
    let query = match span.payload {
        nip_domain::AcquisitionEvidencePayload::ItemContent => {
            "SELECT content_text, content_hash FROM nip_events WHERE event_id = ?"
        }
        nip_domain::AcquisitionEvidencePayload::Transcript => {
            "SELECT transcript_text, content_hash FROM nip_acquisition_transcripts WHERE event_id = ?"
        }
    };
    transaction
        .query_row(query, params![event_id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()?
        .ok_or(StoreError::InvalidAcquisitionPayload)
}

fn span_matches_text(text: &str, quote: &str, start: u32, end: u32) -> bool {
    if start >= end || start > i32::MAX as u32 || end > i32::MAX as u32 {
        return false;
    }
    let chars: Vec<char> = text.chars().collect();
    let (start, end) = (start as usize, end as usize);
    end <= chars.len() && chars[start..end].iter().collect::<String>() == quote
}

fn acquisition_completeness_as_str(value: AcquisitionCompleteness) -> &'static str {
    match value {
        AcquisitionCompleteness::Complete => "complete",
        AcquisitionCompleteness::Partial => "partial",
        AcquisitionCompleteness::NotRequested => "not_requested",
        AcquisitionCompleteness::Failed => "failed",
    }
}

fn acquisition_claim_type_as_str(value: AcquisitionClaimType) -> &'static str {
    match value {
        AcquisitionClaimType::Assertion => "assertion",
        AcquisitionClaimType::Forecast => "forecast",
        AcquisitionClaimType::Commitment => "commitment",
        AcquisitionClaimType::Causal => "causal",
        AcquisitionClaimType::Comparative => "comparative",
        AcquisitionClaimType::Other => "other",
    }
}

fn acquisition_polarity_as_str(value: AcquisitionPolarity) -> &'static str {
    match value {
        AcquisitionPolarity::Positive => "positive",
        AcquisitionPolarity::Neutral => "neutral",
        AcquisitionPolarity::Negative => "negative",
        AcquisitionPolarity::Mixed => "mixed",
    }
}

fn acquisition_entity_role_as_str(value: AcquisitionEntityRole) -> &'static str {
    match value {
        AcquisitionEntityRole::Subject => "subject",
        AcquisitionEntityRole::Object => "object",
        AcquisitionEntityRole::Speaker => "speaker",
        AcquisitionEntityRole::Author => "author",
        AcquisitionEntityRole::Other => "other",
    }
}

fn acquisition_payload_as_str(value: nip_domain::AcquisitionEvidencePayload) -> &'static str {
    match value {
        nip_domain::AcquisitionEvidencePayload::ItemContent => "item_content",
        nip_domain::AcquisitionEvidencePayload::Transcript => "transcript",
    }
}

const MAPPING_SELECT: &str = "SELECT mapping_id, COALESCE(mapping_lineage_id, mapping_id), COALESCE(revision, 1), entity_id, tradeac_instrument_id, symbol, venue, COALESCE(market, ''), COALESCE(asset_class, ''), COALESCE(instrument_type, ''), review_status, valid_from, valid_to, known_at, supersedes_mapping_id, reviewer, reason, COALESCE(evidence_json, '[]'), COALESCE(mapping_hash, '') FROM nip_entity_instruments WHERE mapping_id = ?";

#[derive(Debug)]
struct NipEntityInstrumentRaw {
    mapping_id: String,
    mapping_lineage_id: String,
    revision: i32,
    entity_id: String,
    tradeac_instrument_id: String,
    symbol: String,
    venue: String,
    market: String,
    asset_class: String,
    instrument_type: String,
    review_status: String,
    valid_from: Option<DateTime<Utc>>,
    valid_to: Option<DateTime<Utc>>,
    known_at: DateTime<Utc>,
    supersedes_mapping_id: Option<String>,
    reviewer: String,
    reason: String,
    evidence_json: String,
    mapping_hash: String,
}

fn mapping_row(row: &duckdb::Row<'_>) -> duckdb::Result<NipEntityInstrumentRaw> {
    Ok(NipEntityInstrumentRaw {
        mapping_id: row.get(0)?,
        mapping_lineage_id: row.get(1)?,
        revision: row.get(2)?,
        entity_id: row.get(3)?,
        tradeac_instrument_id: row.get(4)?,
        symbol: row.get(5)?,
        venue: row.get(6)?,
        market: row.get(7)?,
        asset_class: row.get(8)?,
        instrument_type: row.get(9)?,
        review_status: row.get(10)?,
        valid_from: row.get(11)?,
        valid_to: row.get(12)?,
        known_at: row.get(13)?,
        supersedes_mapping_id: row.get(14)?,
        reviewer: row.get(15)?,
        reason: row.get(16)?,
        evidence_json: row.get(17)?,
        mapping_hash: row.get(18)?,
    })
}

fn mapping_with_eligibility(
    raw: NipEntityInstrumentRaw,
    as_of: DateTime<Utc>,
) -> NipEntityInstrumentRecord {
    let mut blocking_reasons = Vec::new();
    if raw.review_status != "accepted" {
        blocking_reasons.push(format!("review_status:{}", raw.review_status));
    }
    if raw.valid_from.is_some_and(|value| value > as_of) {
        blocking_reasons.push("not_effective_yet".into());
    }
    if raw.valid_to.is_some_and(|value| value <= as_of) {
        blocking_reasons.push("expired".into());
    }
    let evidence_refs = serde_json::from_str(&raw.evidence_json).unwrap_or_default();
    NipEntityInstrumentRecord {
        mapping_id: raw.mapping_id,
        mapping_lineage_id: raw.mapping_lineage_id,
        revision: raw.revision.max(0) as u32,
        entity_id: raw.entity_id,
        tradeac_instrument_id: raw.tradeac_instrument_id,
        symbol: raw.symbol,
        venue: raw.venue,
        market: raw.market,
        asset_class: raw.asset_class,
        instrument_type: raw.instrument_type,
        review_status: raw.review_status,
        valid_from: raw.valid_from,
        valid_to: raw.valid_to,
        known_at: raw.known_at,
        supersedes_mapping_id: raw.supersedes_mapping_id,
        reviewer: raw.reviewer,
        reason: raw.reason,
        evidence_refs,
        mapping_hash: raw.mapping_hash,
        eligibility: if blocking_reasons.is_empty() {
            "eligible".into()
        } else {
            "blocked".into()
        },
        blocking_reasons,
    }
}

fn mapping_hash(draft: &NipEntityInstrumentDraft, symbol: &str) -> String {
    let canonical = format!(
        "{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}\0{}",
        draft.mapping_lineage_id,
        draft.revision,
        draft.entity_id,
        draft.tradeac_instrument_id,
        symbol,
        draft.venue,
        draft.market,
        draft.asset_class,
        draft.instrument_type,
        draft.review_status,
        draft
            .valid_from
            .map(|value| value.to_rfc3339())
            .unwrap_or_default(),
        draft
            .valid_to
            .map(|value| value.to_rfc3339())
            .unwrap_or_default(),
        draft.supersedes_mapping_id.as_deref().unwrap_or_default(),
        draft.reviewer,
        draft.reason,
        draft.evidence_refs.join("\0")
    );
    format!("sha256:{}", hex_digest(canonical.as_bytes()))
}

fn hex_digest(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn normalize_mention_surface(surface: &str) -> String {
    surface
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn new_york_wall_clock_utc(day: NaiveDate, hour: u32) -> Result<DateTime<Utc>, StoreError> {
    if hour > 23 {
        return Err(StoreError::InvalidNipEquityExport);
    }
    let second_sunday_march = (1..=14)
        .filter_map(|day_number| NaiveDate::from_ymd_opt(day.year(), 3, day_number))
        .find(|date| date.weekday() == chrono::Weekday::Sun)
        .ok_or(StoreError::InvalidNipEquityExport)?;
    let first_sunday_november = (1..=7)
        .filter_map(|day_number| NaiveDate::from_ymd_opt(day.year(), 11, day_number))
        .find(|date| date.weekday() == chrono::Weekday::Sun)
        .ok_or(StoreError::InvalidNipEquityExport)?;
    let daylight = day >= second_sunday_march && day < first_sunday_november;
    let naive = day
        .and_hms_opt(hour, 0, 0)
        .ok_or(StoreError::InvalidNipEquityExport)?;
    let utc = DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc);
    Ok(utc + chrono::Duration::hours(if daylight { 4 } else { 5 }))
}

fn file_sha256(path: &Path) -> Result<String, StoreError> {
    Ok(format!(
        "sha256:{}",
        hex_digest(&fs::read(path).map_err(StoreError::SnapshotIo)?)
    ))
}

/// Fingerprint the source item and its derivations while excluding timestamps
/// that describe this particular acquisition attempt. The persisted first
/// observation remains unchanged on replay; content and derivation changes
/// still conflict.
fn stable_acquisition_payload_hash(item: &AcquisitionItem) -> Result<String, StoreError> {
    let mut value =
        serde_json::to_value(item).map_err(StoreError::AcquisitionPayloadSerialization)?;
    let Some(object) = value.as_object_mut() else {
        return Err(StoreError::InvalidAcquisitionPayload);
    };
    object.remove("ingested_at");
    if item.availability == AcquisitionAvailability::Live {
        object.remove("valid_from");
    }
    if let Some(transcript) = object.get_mut("transcript").and_then(Value::as_object_mut) {
        transcript.remove("transcribed_at");
    }

    for key in ["claims", "entities"] {
        if let Some(rows) = object.get_mut(key).and_then(Value::as_array_mut) {
            for row in rows {
                if let Some(extraction) = row.get_mut("extraction").and_then(Value::as_object_mut) {
                    extraction.remove("extracted_at");
                }
            }
        }
    }
    // This is a digest of claims/entities, so it changes when their volatile
    // extraction timestamps change even after those timestamps are normalized.
    // The claim/entity payloads themselves remain in the fingerprint above.
    if let Some(manifest) = object
        .get_mut("derivation_manifest")
        .and_then(Value::as_object_mut)
    {
        manifest.remove("output_hash");
    }

    let bytes = serde_json::to_vec(&value).map_err(StoreError::AcquisitionPayloadSerialization)?;
    Ok(hex_digest(&bytes))
}
/// Mirrors fina-scraper::dedup::normalize_body: CRLF to LF, trim each line,
/// collapse repeated blank lines, and remove leading/trailing blank lines.
fn normalized_text_sha256(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n");
    let mut lines = Vec::new();
    let mut previous_blank = false;
    for line in normalized.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !previous_blank {
                lines.push("");
            }
            previous_blank = true;
        } else {
            lines.push(trimmed);
            previous_blank = false;
        }
    }
    while lines.first().is_some_and(|line| line.is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    hex_digest(lines.join("\n").as_bytes())
}

fn acquisition_content_kind_as_str(kind: AcquisitionContentKind) -> &'static str {
    match kind {
        AcquisitionContentKind::Article => "article",
        AcquisitionContentKind::Transcript => "transcript",
        AcquisitionContentKind::Filing => "filing",
        AcquisitionContentKind::Other => "other",
    }
}

fn acquisition_availability_as_str(availability: AcquisitionAvailability) -> &'static str {
    match availability {
        AcquisitionAvailability::Live => "live",
        AcquisitionAvailability::Reconstructed => "reconstructed",
    }
}

struct RawEvent {
    event_id: String,
    source_id: String,
    source_native_id: Option<String>,
    canonical_url: Option<String>,
    content_hash: String,
    content_text: Option<String>,
    published_at: Option<DateTime<Utc>>,
    source_updated_at: Option<DateTime<Utc>>,
    captured_at: DateTime<Utc>,
    ingested_at: DateTime<Utc>,
    revision_of: Option<String>,
    extraction_tier: Option<String>,
    review_status: Option<String>,
}

fn source_category(source_type: String) -> String {
    match source_type.as_str() {
        "podcast" => "podcast",
        "news" => "news",
        "corporate" => "corporate",
        "community" => "community",
        _ => "other",
    }
    .to_owned()
}

fn valid_ticker(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 12
        && trimmed.chars().all(|character| {
            character.is_ascii_uppercase()
                || character.is_ascii_digit()
                || matches!(character, '.' | '-')
        })
}
fn invalid_stored_value(what: &str) -> duckdb::Error {
    duckdb::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(format!(
        "invalid stored {what}"
    ))))
}

fn json_from_row<T: DeserializeOwned>(json: String) -> duckdb::Result<T> {
    serde_json::from_str(&json).map_err(|error| invalid_stored_value(&error.to_string()))
}

fn thesis_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<ThesisRecord> {
    Ok(ThesisRecord {
        thesis_id: row.get(0)?,
        title: row.get(1)?,
        entity_symbol: row.get(2)?,
        direction: ThesisDirection::parse(row.get::<_, String>(3)?.as_str())
            .ok_or_else(|| invalid_stored_value("thesis direction"))?,
        horizon: row.get(4)?,
        as_of: row.get(5)?,
        thesis_basis: ThesisBasis::parse(row.get::<_, String>(6)?.as_str())
            .ok_or_else(|| invalid_stored_value("thesis basis"))?,
        confidence_millis: row
            .get::<_, Option<i32>>(7)?
            .map(|value| value.clamp(0, 1000) as u16),
        reason: row.get(8)?,
        status: ThesisStatus::parse(row.get::<_, String>(9)?.as_str())
            .ok_or_else(|| invalid_stored_value("thesis status"))?,
        invalidation_condition: row.get(10)?,
        what_would_change_mind: row.get(11)?,
        claim_ids: json_from_row(row.get(12)?)?,
        rejected_claims: json_from_row(row.get(13)?)?,
        created_at: row.get(14)?,
        updated_at: row.get(15)?,
    })
}

fn transcript_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<TranscriptRecord> {
    Ok(TranscriptRecord {
        transcript_id: row.get(0)?,
        thesis_id: row.get(1)?,
        transcript_hash: row.get(2)?,
        summary: row.get(3)?,
        beats: json_from_row(row.get(4)?)?,
        fina_import_path: row.get(5)?,
        created_at: row.get(6)?,
    })
}

fn backtest_evidence_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<BacktestEvidenceRecord> {
    Ok(BacktestEvidenceRecord {
        backtest_id: row.get(0)?,
        thesis_id: row.get(1)?,
        run_id_a: row.get(2)?,
        run_id_b: row.get(3)?,
        config_fingerprint: row.get(4)?,
        metrics_a: json_from_row::<BacktestMetrics>(row.get(5)?)?,
        metrics_b: json_from_row::<BacktestMetrics>(row.get(6)?)?,
        delta: json_from_row::<BacktestDelta>(row.get(7)?)?,
        verdict: BacktestVerdict::parse(row.get::<_, String>(8)?.as_str())
            .ok_or_else(|| invalid_stored_value("backtest verdict"))?,
        could_not_run_reason: row.get(9)?,
        recorded_at: row.get(10)?,
        source: row.get(11)?,
    })
}

fn raw_event_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<RawEvent> {
    Ok(RawEvent {
        event_id: row.get(0)?,
        source_id: row.get(1)?,
        source_native_id: row.get(2)?,
        canonical_url: row.get(3)?,
        content_hash: row.get(4)?,
        content_text: row.get(5)?,
        published_at: row.get(6)?,
        source_updated_at: row.get(7)?,
        captured_at: row.get(8)?,
        ingested_at: row.get(9)?,
        revision_of: row.get(10)?,
        extraction_tier: row.get(11)?,
        review_status: row.get(12)?,
    })
}

impl TryFrom<RawEvent> for EventRecord {
    type Error = StoreError;

    fn try_from(raw: RawEvent) -> Result<Self, Self::Error> {
        Ok(Self {
            schema_version: 1,
            event_id: nip_domain::EventId::new(raw.event_id)
                .map_err(|_| StoreError::InvalidEvent)?,
            source_id: SourceId::new(raw.source_id).map_err(|_| StoreError::InvalidEvent)?,
            source_native_id: raw.source_native_id,
            canonical_url: raw.canonical_url,
            content_hash: raw.content_hash,
            content_text: raw.content_text,
            times: nip_domain::EventTimes {
                published_at: raw.published_at,
                source_updated_at: raw.source_updated_at,
                captured_at: raw.captured_at,
                ingested_at: raw.ingested_at,
            },
            revision_of: raw
                .revision_of
                .and_then(|id| nip_domain::EventId::new(id).ok()),
            extraction_tier: raw
                .extraction_tier
                .as_deref()
                .and_then(ExtractionTier::parse),
            review_status: raw
                .review_status
                .as_deref()
                .and_then(ClaimReviewStatus::parse),
        })
    }
}

fn fina_site_profile_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<FinaSiteProfile> {
    Ok(FinaSiteProfile {
        source_id: row.get(0)?,
        site_kind: row.get(1)?,
        profile_schema_version: row.get::<_, i32>(2)?.max(0) as u32,
        profile_json: row.get(3)?,
        revision_hash: row.get(4)?,
        enabled: row.get(5)?,
        archived_at: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

struct RawSource {
    source_id: String,
    kind: String,
    display_name: String,
    locator: Option<String>,
    rights_status: String,
    rights_statement: Option<String>,
    topics_json: String,
    state: String,
    poll_interval_minutes: i32,
    per_scan_limit: i32,
    notes: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    event_count: i64,
    episode_count: i64,
}

fn raw_source_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<RawSource> {
    Ok(RawSource {
        source_id: row.get(0)?,
        kind: row.get(1)?,
        display_name: row.get(2)?,
        locator: row.get(3)?,
        rights_status: row.get(4)?,
        rights_statement: row.get(5)?,
        topics_json: row.get(6)?,
        state: row.get(7)?,
        poll_interval_minutes: row.get(8)?,
        per_scan_limit: row.get(9)?,
        notes: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        event_count: row.get(13)?,
        episode_count: row.get(14)?,
    })
}

impl TryFrom<RawSource> for NarrativeSource {
    type Error = StoreError;

    fn try_from(raw: RawSource) -> Result<Self, Self::Error> {
        Ok(Self {
            source_id: SourceId::new(raw.source_id).map_err(|_| StoreError::InvalidStoredState)?,
            kind: SourceKind::parse(&raw.kind).ok_or(StoreError::InvalidStoredState)?,
            display_name: raw.display_name,
            locator: raw.locator,
            rights_status: raw.rights_status,
            rights_statement: raw.rights_statement,
            topics: serde_json::from_str(&raw.topics_json).unwrap_or_default(),
            state: SourceState::parse(&raw.state).ok_or(StoreError::InvalidStoredState)?,
            poll_interval_minutes: raw.poll_interval_minutes.max(0) as u32,
            per_scan_limit: raw.per_scan_limit.max(0) as u32,
            notes: raw.notes,
            created_at: raw.created_at,
            updated_at: raw.updated_at,
            event_count: raw.event_count.max(0) as u64,
            episode_count: raw.episode_count.max(0) as u64,
        })
    }
}

fn raw_acquisition_binding_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<AcquisitionBinding> {
    Ok(AcquisitionBinding {
        worker_site_id: row.get(0)?,
        source_id: row.get(1)?,
        worker_kind: row.get(2)?,
        worker_locator: row.get(3)?,
        state: row.get(4)?,
        reviewed_by: row.get(5)?,
        review_note: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

struct RawSubscription {
    source_id: String,
    feed_url: String,
    show_name: String,
    rights_statement: String,
    rights_confirmed_at: DateTime<Utc>,
    state: String,
    etag: Option<String>,
    last_modified: Option<String>,
    last_checked_at: Option<DateTime<Utc>>,
    next_poll_at: Option<DateTime<Utc>>,
    last_error_code: Option<String>,
    consecutive_failures: i32,
}

fn raw_podcast_transcription_job(row: &duckdb::Row<'_>) -> duckdb::Result<PodcastTranscriptionJob> {
    Ok(PodcastTranscriptionJob {
        job_id: row.get(0)?,
        source_id: SourceId::new(row.get::<_, String>(1)?)
            .map_err(|_| duckdb::Error::InvalidParameterName("source_id".into()))?,
        source_native_id: row.get(2)?,
        canonical_url: row.get(3)?,
        status: row.get(4)?,
        stage: row.get(5)?,
        chunk_index: row.get::<_, i32>(6)?.max(0) as u32,
        chunk_total: row.get::<_, Option<i32>>(7)?.map(|v| v.max(0) as u32),
        progress_millis: row.get::<_, i32>(8)?.clamp(0, 1000) as u32,
        audio_path: row.get(9)?,
        audio_size_bytes: row.get::<_, Option<i64>>(10)?.map(|v| v.max(0) as u64),
        audio_duration_ms: row.get::<_, Option<i64>>(11)?.map(|v| v.max(0) as u64),
        transcript_preview: row.get(12)?,
        safe_error_code: row.get(13)?,
        safe_error_message: row.get(14)?,
        cancellation_requested: row.get(15)?,
        artifact_delete_requested: row.get(16)?,
        created_at: row.get(17)?,
        started_at: row.get(18)?,
        finished_at: row.get(19)?,
        updated_at: row.get(20)?,
    })
}

fn insert_transcription_job_event(
    transaction: &Transaction<'_>,
    event: &PodcastTranscriptionJobEvent,
) -> duckdb::Result<usize> {
    transaction.execute(
        "INSERT INTO nip_podcast_transcription_job_events
         (event_id, job_id, status, stage, chunk_index, chunk_total, progress_millis, safe_error_code, safe_error_message, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params![event.event_id, event.job_id, event.status, event.stage, event.chunk_index as i32, event.chunk_total.map(|v| v as i32), event.progress_millis as i32, event.safe_error_code, event.safe_error_message, event.recorded_at],
    )
}

fn raw_subscription_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<RawSubscription> {
    Ok(RawSubscription {
        source_id: row.get(0)?,
        feed_url: row.get(1)?,
        show_name: row.get(2)?,
        rights_statement: row.get(3)?,
        rights_confirmed_at: row.get(4)?,
        state: row.get(5)?,
        etag: row.get(6)?,
        last_modified: row.get(7)?,
        last_checked_at: row.get(8)?,
        next_poll_at: row.get(9)?,
        last_error_code: row.get(10)?,
        consecutive_failures: row.get(11)?,
    })
}

impl TryFrom<RawSubscription> for PodcastSubscription {
    type Error = StoreError;

    fn try_from(raw: RawSubscription) -> Result<Self, Self::Error> {
        let state = match raw.state.as_str() {
            "active" => PodcastSubscriptionState::Active,
            "paused" => PodcastSubscriptionState::Paused,
            "removed" => PodcastSubscriptionState::Removed,
            _ => return Err(StoreError::InvalidStoredState),
        };
        Ok(Self {
            source_id: SourceId::new(raw.source_id).map_err(|_| StoreError::InvalidStoredState)?,
            feed_url: raw.feed_url,
            show_name: raw.show_name,
            rights_statement: raw.rights_statement,
            rights_confirmed_at: raw.rights_confirmed_at,
            state,
            etag: raw.etag,
            last_modified: raw.last_modified,
            last_checked_at: raw.last_checked_at,
            next_poll_at: raw.next_poll_at,
            last_error_code: raw.last_error_code,
            consecutive_failures: raw.consecutive_failures.max(0) as u32,
        })
    }
}

struct RawEpisode {
    source_id: String,
    source_native_id: Option<String>,
    canonical_url: Option<String>,
    title: Option<String>,
    enclosure_url: Option<String>,
    published_at: Option<DateTime<Utc>>,
    discovered_at: DateTime<Utc>,
    state: String,
    transcript_url: Option<String>,
    transcript_type: Option<String>,
}

fn raw_episode_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<RawEpisode> {
    Ok(RawEpisode {
        source_id: row.get(0)?,
        source_native_id: row.get(1)?,
        canonical_url: row.get(2)?,
        title: row.get(3)?,
        enclosure_url: row.get(4)?,
        published_at: row.get(5)?,
        discovered_at: row.get(6)?,
        state: row.get(7)?,
        transcript_url: row.get(8)?,
        transcript_type: row.get(9)?,
    })
}

impl TryFrom<RawEpisode> for PodcastEpisode {
    type Error = StoreError;

    fn try_from(raw: RawEpisode) -> Result<Self, Self::Error> {
        let state = match raw.state.as_str() {
            "awaiting_local_transcription" => PodcastEpisodeState::AwaitingLocalTranscription,
            "transcription_unavailable" => PodcastEpisodeState::TranscriptionUnavailable,
            "transcribed" => PodcastEpisodeState::Transcribed,
            "failed" => PodcastEpisodeState::Failed,
            _ => return Err(StoreError::InvalidStoredState),
        };
        Ok(Self {
            source_id: SourceId::new(raw.source_id).map_err(|_| StoreError::InvalidStoredState)?,
            source_native_id: raw.source_native_id,
            canonical_url: raw.canonical_url,
            title: raw.title,
            enclosure_url: raw.enclosure_url,
            published_at: raw.published_at,
            discovered_at: raw.discovered_at,
            state,
            transcript_url: raw.transcript_url,
            transcript_type: raw.transcript_type,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use duckdb::Connection;
    use nip_domain::{
        AcquisitionItem, AcquisitionProducer, AcquisitionTranscript, RejectedClaimRef, SourceId,
        TranscriptBeat, TranscriptEvidenceRef,
    };
    use std::collections::BTreeMap;
    use tempfile::tempdir;

    #[test]
    fn event_search_cursor_pages_and_as_of_filter_are_stable() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let source_id = SourceId::new("pagination-fixture").unwrap();
        let ingestion_times = [
            "2026-11-01T00:00:00Z",
            "2026-11-03T00:00:00Z",
            "2026-11-05T00:00:00Z",
        ];
        for (index, ingested_at) in ingestion_times.iter().enumerate() {
            let event = store
                .import_local_event(
                    &LocalEventImport {
                        source_id: source_id.clone(),
                        source_display_name: "Pagination fixture".into(),
                        source_native_id: Some(format!("native-{index}")),
                        canonical_url: None,
                        title: Some(format!("Fixture item {index}")),
                        content_text: format!("Pagination evidence item {index}."),
                        published_at: None,
                        source_updated_at: None,
                        rights_statement: "Synthetic test fixture".into(),
                        user_confirmed_rights: true,
                        extraction_tier: None,
                        review_status: None,
                    },
                    "2026-11-01T00:00:00Z".parse().unwrap(),
                )
                .unwrap();
            store
                .connection
                .execute(
                    "UPDATE nip_events SET ingested_at = ? WHERE event_id = ?",
                    params![
                        ingested_at.parse::<DateTime<Utc>>().unwrap(),
                        event.event_id.as_str()
                    ],
                )
                .unwrap();
        }

        let expected_ids = store
            .search_events(&EventSearchQuery {
                text: None,
                source_id: Some(source_id.clone()),
                as_of: None,
                cursor: None,
                limit: 10,
            })
            .unwrap()
            .events
            .into_iter()
            .map(|event| event.event_id)
            .collect::<Vec<_>>();
        assert_eq!(expected_ids.len(), 3);

        let mut cursor = None;
        let mut paged_ids = Vec::new();
        let mut pages = 0;
        loop {
            let page = store
                .search_events(&EventSearchQuery {
                    text: None,
                    source_id: Some(source_id.clone()),
                    as_of: None,
                    cursor: cursor.clone(),
                    limit: 1,
                })
                .unwrap();
            pages += 1;
            assert_eq!(page.events.len(), 1);
            paged_ids.extend(page.events.into_iter().map(|event| event.event_id));
            let Some(next_cursor) = page.next_cursor else {
                break;
            };
            cursor = Some(next_cursor);
        }
        assert_eq!(
            pages, 3,
            "the last full page must not require an empty follow-up request"
        );
        assert_eq!(paged_ids, expected_ids);

        let as_of = "2026-11-04T00:00:00Z".parse().unwrap();
        let historical = store
            .search_events(&EventSearchQuery {
                text: None,
                source_id: Some(source_id),
                as_of: Some(as_of),
                cursor: None,
                limit: 10,
            })
            .unwrap();
        assert_eq!(historical.events.len(), 2);
        assert!(historical
            .events
            .iter()
            .all(|event| event.times.ingested_at <= as_of));
        assert!(historical.next_cursor.is_none());
    }

    #[test]
    fn evidence_spans_use_unicode_character_offsets() {
        let source = "Préface 🚀 — Evidence: NVIDIA’s growth.";
        let quote = "NVIDIA’s growth";
        let start = source
            .chars()
            .position(|character| character == 'N')
            .unwrap();
        let end = start + quote.chars().count();

        assert_ne!(source.find(quote).unwrap(), start);
        assert!(Store::unicode_character_span_matches(
            source, quote, start, end
        ));
        assert!(!Store::unicode_character_span_matches(
            source,
            "NVIDIA growth",
            start,
            end
        ));
        assert!(!Store::unicode_character_span_matches(
            source,
            quote,
            start,
            end + 1
        ));
    }

    #[test]
    fn legacy_claim_quotes_are_repaired_to_exact_transcript_spans() {
        let text = "He was intensely involved   in the company. The China hawks are not going to get the scenario they wanted.";
        let quote = "He was intensely involved in the company.";
        let (start, end, repaired) = resolve_claim_evidence_span(text, quote, None, None).unwrap();
        assert_eq!(repaired, "He was intensely involved   in the company.");
        assert_eq!(
            text.chars()
                .skip(start as usize)
                .take((end - start) as usize)
                .collect::<String>(),
            repaired
        );

        // A paraphrased ending still resolves to the long shared excerpt rather
        // than being left with no usable span.
        let paraphrased = "The China hawks are probably not going to get the scenario they wanted.";
        let (start, end, repaired) =
            resolve_claim_evidence_span(text, paraphrased, None, None).unwrap();
        assert!(text.contains(&repaired));
        assert!(repaired.chars().count() >= 30);
        assert_eq!(
            text.chars()
                .skip(start as usize)
                .take((end - start) as usize)
                .collect::<String>(),
            repaired
        );

        assert_eq!(
            resolve_claim_evidence_span(text, "not in this transcript", None, None),
            None
        );
    }

    #[test]
    fn persisted_event_evidence_requires_an_exact_unicode_span_when_supplied() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE nip_events (event_id VARCHAR, content_text VARCHAR);
                 CREATE TABLE nip_acquisition_transcripts (event_id VARCHAR, transcript_text VARCHAR);
                 INSERT INTO nip_events VALUES ('event-1', 'Préface 🚀 — NVIDIA’s outlook includes an extra week.');",
            )
            .unwrap();
        let source = "Préface 🚀 — NVIDIA’s outlook includes an extra week.";
        let quote = "NVIDIA’s outlook includes an extra week";
        let start = source
            .chars()
            .position(|character| character == 'N')
            .unwrap() as u32;
        let exact = VideoEvidenceRef {
            evidence_kind: "event".into(),
            evidence_id: "event-1".into(),
            start_offset: Some(start),
            end_offset: Some(start + quote.chars().count() as u32),
            quote: Some(quote.into()),
        };
        assert!(validate_video_evidence(&connection, "audio-cue", 1, &exact).is_ok());

        let mut altered = exact.clone();
        altered.quote = Some("NVIDIA outlook includes an extra week".into());
        assert!(validate_video_evidence(&connection, "audio-cue", 1, &altered).is_err());

        let mut partial = exact.clone();
        partial.quote = None;
        assert!(validate_video_evidence(&connection, "audio-cue", 1, &partial).is_err());

        let lineage_only = VideoEvidenceRef {
            evidence_kind: "event".into(),
            evidence_id: "event-1".into(),
            start_offset: None,
            end_offset: None,
            quote: None,
        };
        assert!(validate_video_evidence(&connection, "audio-cue", 1, &lineage_only).is_err());
        assert!(validate_video_evidence(&connection, "visual-spec", 1, &lineage_only).is_ok());
    }

    #[test]
    fn clusters_can_be_replaced_once_memberships_exist() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event_id = nip_domain::EventId::new("event-1").unwrap();
        let cluster = |run: &str, label: &str| NarrativeCluster {
            cluster_id: "cluster-1".into(),
            derivation_run_id: run.into(),
            label: label.into(),
            algorithm_version: "centroid-v1".into(),
            member_count: 1,
            created_at: "2026-11-18T01:00:00Z".parse().unwrap(),
            members: vec![NarrativeClusterMember {
                event_id: event_id.clone(),
                similarity_millis: 1000,
                rank: 1,
            }],
        };
        store
            .replace_clusters(std::slice::from_ref(&cluster("run-1", "first")))
            .unwrap();
        // A second rebuild deletes the old run's parent rows; DuckDB refuses
        // that while the old membership rows still exist in the same
        // transaction, which silently froze the clusters after the first run.
        store
            .replace_clusters(std::slice::from_ref(&cluster("run-2", "second")))
            .unwrap();
        let rows = store.clusters().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].derivation_run_id, "run-2");
        assert_eq!(rows[0].label, "second");
    }

    fn subscription(source_id: &str) -> PodcastSubscription {
        PodcastSubscription {
            source_id: SourceId::new(source_id).unwrap(),
            feed_url: "http://127.0.0.1:8765/feed.xml".into(),
            show_name: "Synthetic show".into(),
            rights_statement: "User confirmed rights to fetch and process this feed".into(),
            rights_confirmed_at: "2026-11-16T09:00:00Z".parse().unwrap(),
            state: PodcastSubscriptionState::Active,
            etag: None,
            last_modified: None,
            last_checked_at: None,
            next_poll_at: None,
            last_error_code: None,
            consecutive_failures: 0,
        }
    }

    fn episode(source_id: &str, guid: Option<&str>, url: Option<&str>) -> PodcastEpisode {
        PodcastEpisode {
            source_id: SourceId::new(source_id).unwrap(),
            source_native_id: guid.map(str::to_owned),
            canonical_url: url.map(str::to_owned),
            title: Some("Episode 1".into()),
            enclosure_url: Some("http://127.0.0.1:8765/episode.mp3".into()),
            published_at: Some("2026-11-15T12:00:00Z".parse().unwrap()),
            discovered_at: "2026-11-16T09:01:00Z".parse().unwrap(),
            state: PodcastEpisodeState::AwaitingLocalTranscription,
            transcript_url: None,
            transcript_type: None,
        }
    }

    #[test]
    fn podcast_transcription_jobs_have_canonical_lifecycle_and_safe_deletion() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("transcription.duckdb")).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        assert!(store.has_table("nip_podcast_transcription_jobs").unwrap());
        assert!(store
            .has_table("nip_podcast_transcription_job_events")
            .unwrap());

        let source_id = SourceId::new("transcription-feed").unwrap();
        let sub = subscription("transcription-feed");
        store.add_approved_subscription(&sub).unwrap();
        let ep = episode("transcription-feed", Some("episode-1"), None);
        store
            .record_discovered_episodes(std::slice::from_ref(&ep))
            .unwrap();
        let now = "2026-11-16T09:02:00Z".parse().unwrap();
        let job = PodcastTranscriptionJob {
            job_id: "transcription-job-1".into(),
            source_id: source_id.clone(),
            source_native_id: Some("episode-1".into()),
            canonical_url: None,
            status: "queued".into(),
            stage: "queued".into(),
            chunk_index: 0,
            chunk_total: None,
            progress_millis: 0,
            audio_path: None,
            audio_size_bytes: None,
            audio_duration_ms: None,
            transcript_preview: None,
            safe_error_code: None,
            safe_error_message: None,
            cancellation_requested: false,
            artifact_delete_requested: false,
            created_at: now,
            started_at: None,
            finished_at: None,
            updated_at: now,
        };
        store.create_podcast_transcription_job(&job).unwrap();
        assert_eq!(
            store
                .podcast_transcription_jobs(10, Some(&source_id))
                .unwrap()
                .len(),
            1
        );
        let event_count: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM nip_podcast_transcription_job_events",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(event_count, 1);
        assert!(matches!(
            store.create_podcast_transcription_job(&PodcastTranscriptionJob {
                job_id: "missing-episode".into(),
                source_native_id: Some("does-not-exist".into()),
                ..job.clone()
            }),
            Err(StoreError::InvalidPodcastTranscriptionJob)
        ));
        assert!(matches!(
            store.delete_podcast_transcription_job(&job.job_id, false),
            Err(StoreError::PodcastTranscriptionJobCannotDelete)
        ));
        let cancelled = store
            .cancel_podcast_transcription_job(&job.job_id, now)
            .unwrap();
        assert_eq!(cancelled.status, "cancelled");
        assert!(store
            .cancel_podcast_transcription_job(&job.job_id, now)
            .is_err());
        assert!(store
            .update_podcast_transcription_job(
                &job.job_id,
                "completed",
                "committed",
                0,
                None,
                100,
                Some("late completion".into()),
                None,
                None,
                now,
            )
            .is_err());
        assert_eq!(
            store
                .delete_podcast_transcription_job(&job.job_id, false)
                .unwrap(),
            true
        );
        assert!(store
            .podcast_transcription_job(&job.job_id)
            .unwrap()
            .is_none());
    }

    #[test]
    fn schema_26_to_30_upgrade_preserves_existing_worker_and_job_records_without_schedule_backfill()
    {
        let temp = tempdir().unwrap();
        let path = temp.path().join("v26-upgrade.duckdb");
        let mut connection = Connection::open(&path).unwrap();
        assert_eq!(apply_migrations_through(&mut connection, 26).unwrap(), 26);
        connection
            .execute(
                "INSERT INTO fina_workers
                    (worker_id, display_name, enabled, schedule_kind, schedule_json,
                     worker_config_json, revision_hash)
                 VALUES ('preserved-worker', 'Preserved worker', TRUE, 'manual',
                         '{\"kind\":\"manual\",\"timezone\":\"UTC\"}',
                         '{\"max_items_per_source\":7}', 'revision-v26')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO fina_jobs
                    (job_id, idempotency_key, job_kind, trigger_kind, state, worker_id,
                     request_json, progress_json)
                 VALUES ('preserved-job', 'preserved-idem', 'acquisition', 'manual',
                         'queued', 'preserved-worker', '{\"kept\":true}', '{\"total\":1}')",
                [],
            )
            .unwrap();

        assert_eq!(
            apply_migrations(&mut connection).unwrap(),
            LATEST_SCHEMA_VERSION
        );
        let worker: (String, String, String) = connection
            .query_row(
                "SELECT display_name, worker_config_json, revision_hash
                 FROM fina_workers WHERE worker_id = 'preserved-worker'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            worker,
            (
                "Preserved worker".into(),
                "{\"max_items_per_source\":7}".into(),
                "revision-v26".into()
            )
        );
        let job: (String, String, String, String) = connection
            .query_row(
                "SELECT state, request_json, progress_json, idempotency_key
                 FROM fina_jobs WHERE job_id = 'preserved-job'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(
            job,
            (
                "queued".into(),
                "{\"kept\":true}".into(),
                "{\"total\":1}".into(),
                "preserved-idem".into()
            )
        );
        let mutation_rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM fina_worker_mutations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(mutation_rows, 0);
        let transition_rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM fina_job_state_history", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(transition_rows, 0);
        let schedule_state_rows: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM fina_worker_schedule_state",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(schedule_state_rows, 0);
    }

    #[test]
    fn fresh_database_runs_all_migrations_and_reopen_is_idempotent() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("nip.duckdb");

        {
            let store = Store::open(&path).unwrap();
            assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
            assert!(store.has_table("nip_schema_migrations").unwrap());
            assert!(store.has_table("nip_sources").unwrap());
            assert!(store.has_table("nip_events").unwrap());
            assert!(store.has_table("nip_ingestion_runs").unwrap());
            assert!(store.has_table("nip_podcast_subscriptions").unwrap());
            assert!(store.has_table("nip_podcast_episodes").unwrap());
            assert!(store.has_table("video_projects").unwrap());
            assert!(store.has_table("video_episode_evidence").unwrap());
            assert!(store.has_table("video_asset_lineage").unwrap());
            assert!(store.has_table("nip_agent_narrative_analyses").unwrap());
            assert!(store.has_table("nip_agent_entity_candidates").unwrap());
            assert!(store.has_table("nip_acquisition_runs").unwrap());
            assert!(store.has_table("nip_acquisition_items").unwrap());
            assert!(store.has_table("nip_acquisition_transcripts").unwrap());
            assert!(store.has_table("nip_derivation_runs").unwrap());
            assert!(store.has_table("nip_claim_annotations").unwrap());
            assert!(store.has_table("nip_entity_mentions").unwrap());
            assert!(store.has_table("nip_entities").unwrap());
            assert!(store.has_table("nip_entity_aliases").unwrap());
            assert!(store.has_table("nip_claim_relations").unwrap());
            assert!(store.has_table("nip_feature_definitions").unwrap());
            assert!(store.has_table("nip_entity_feature_values").unwrap());
            assert!(store.has_table("fina_job_state_history").unwrap());
        }

        let reopened = Store::open(&path).unwrap();
        assert_eq!(reopened.schema_version(), LATEST_SCHEMA_VERSION);
        let migration_count: i64 = reopened
            .connection
            .query_row("SELECT COUNT(*) FROM nip_schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(migration_count, i64::from(LATEST_SCHEMA_VERSION));
    }

    #[test]
    fn invalid_temporary_database_keeps_safe_summary_and_exposes_source_cause() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("invalid.duckdb");
        fs::write(&path, b"not a DuckDB database").unwrap();

        let error = match Store::open(&path) {
            Ok(_) => panic!("invalid disposable database unexpectedly opened"),
            Err(error) => error,
        };
        assert_eq!(error.to_string(), "NIP DuckDB operation failed");
        let cause = std::error::Error::source(&error)
            .expect("DuckDB error must remain available as the source")
            .to_string();
        assert!(
            !cause.trim().is_empty() && cause != error.to_string(),
            "expected the underlying DuckDB cause, got {cause:?}"
        );
    }

    #[test]
    fn canonical_site_profile_saves_revision_history_and_rejects_stale_updates() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("profiles.duckdb")).unwrap();
        store
            .insert_source(&narrative_source("profile-site", SourceKind::Other))
            .unwrap();
        let now = "2026-12-02T02:00:00Z".parse().unwrap();
        let first = store
            .save_fina_site_profile(
                "profile-site",
                "rss",
                1,
                r#"{"kind":"rss","enabled":true,"poll_interval_min":60}"#,
                true,
                None,
                now,
            )
            .unwrap();
        assert_eq!(
            store.fina_site_profile("profile-site").unwrap(),
            Some(first.clone())
        );

        let second = store
            .save_fina_site_profile(
                "profile-site",
                "rss",
                1,
                r#"{"kind":"rss","enabled":false,"poll_interval_min":30}"#,
                false,
                Some(&first.revision_hash),
                now + chrono::Duration::seconds(1),
            )
            .unwrap();
        assert_ne!(first.revision_hash, second.revision_hash);

        let stale = store.save_fina_site_profile(
            "profile-site",
            "rss",
            1,
            r#"{"kind":"rss","enabled":true}"#,
            true,
            Some(&first.revision_hash),
            now + chrono::Duration::seconds(2),
        );
        assert!(matches!(
            stale,
            Err(StoreError::FinaSiteProfileRevisionConflict)
        ));

        let revision_count: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM fina_site_profile_revisions WHERE source_id = ?",
                params!["profile-site"],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(revision_count, 2);
        assert_eq!(store.fina_site_profiles().unwrap(), vec![second]);
    }

    #[test]
    fn canonical_source_site_creation_is_atomic_and_uses_one_identity() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("source-site.duckdb")).unwrap();
        let now = "2026-12-02T02:00:00Z".parse().unwrap();
        let profile = store
            .create_fina_source_site(
                "atomic-site",
                SourceKind::Podcast,
                "Atomic site",
                Some("https://example.invalid/feed.xml"),
                Some("user confirmed source access"),
                "podcast",
                1,
                r#"{"id":"atomic-site","kind":"podcast","enabled":true}"#,
                true,
                now,
            )
            .unwrap();
        let source_id = SourceId::new("atomic-site").unwrap();
        let source = store
            .source(&source_id)
            .unwrap()
            .expect("source identity must be created with the profile");
        assert_eq!(source.display_name, "Atomic site");
        assert_eq!(source.kind, SourceKind::Podcast);
        assert_eq!(
            store.fina_site_profile("atomic-site").unwrap(),
            Some(profile)
        );

        let duplicate = store.create_fina_source_site(
            "atomic-site",
            SourceKind::Podcast,
            "Changed name",
            Some("https://example.invalid/other.xml"),
            None,
            "podcast",
            1,
            r#"{"id":"atomic-site","kind":"podcast","enabled":false}"#,
            false,
            now + chrono::Duration::seconds(1),
        );
        assert!(matches!(
            duplicate,
            Err(StoreError::FinaSiteProfileRevisionConflict)
        ));
        assert_eq!(
            store.source(&source_id).unwrap().unwrap().display_name,
            "Atomic site"
        );
    }

    #[test]
    fn canonical_bulk_source_creation_rolls_back_and_approves_only_explicit_rows() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("bulk-source-site.duckdb")).unwrap();
        let now = "2026-12-02T02:00:00Z".parse().unwrap();
        let row = |id: &str, rights: Option<&str>| {
            (
                id.to_owned(),
                SourceKind::Podcast,
                id.to_owned(),
                Some(format!("https://example.invalid/{id}.xml")),
                rights.map(str::to_owned),
                "podcast".to_owned(),
                1,
                format!(r#"{{"id":"{id}","kind":"podcast"}}"#),
                true,
            )
        };
        store
            .create_fina_source_site(
                "preexisting",
                SourceKind::Podcast,
                "preexisting",
                Some("https://example.invalid/existing.xml"),
                None,
                "podcast",
                1,
                r#"{"id":"preexisting","kind":"podcast"}"#,
                true,
                now,
            )
            .unwrap();
        let failed = store.create_fina_source_sites_atomic(
            &[
                row("new-first", Some("explicit consent")),
                row("preexisting", None),
            ],
            now,
        );
        assert!(matches!(
            failed,
            Err(StoreError::FinaSiteProfileRevisionConflict)
        ));
        assert!(store.fina_site_profile("new-first").unwrap().is_none());
        store
            .create_fina_source_sites_atomic(
                &[
                    row("approved", Some("explicit consent")),
                    row("pending", None),
                ],
                now,
            )
            .unwrap();
        assert_eq!(
            store
                .source(&SourceId::new("approved").unwrap())
                .unwrap()
                .unwrap()
                .rights_status,
            "approved"
        );
        assert_eq!(
            store
                .source(&SourceId::new("pending").unwrap())
                .unwrap()
                .unwrap()
                .rights_status,
            "unreviewed"
        );
    }

    #[test]
    fn canonical_source_site_archive_is_confirmed_revisioned_and_retained() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("archive.duckdb");
        let mut store = Store::open(&path).unwrap();
        let now = "2026-12-02T02:00:00Z".parse().unwrap();
        let profile = store
            .create_fina_source_site(
                "archive-site",
                SourceKind::Podcast,
                "Archive site",
                Some("https://example.invalid/archive.xml"),
                Some("reviewed source rights"),
                "podcast",
                1,
                r#"{"id":"archive-site","kind":"podcast","enabled":true}"#,
                true,
                now,
            )
            .unwrap();
        assert!(matches!(
            store.archive_fina_source_site("archive-site", "stale", true, now),
            Err(StoreError::FinaSiteProfileRevisionConflict)
        ));
        assert!(matches!(
            store.archive_fina_source_site("archive-site", &profile.revision_hash, false, now),
            Err(StoreError::FinaSiteProfileArchiveConfirmationRequired)
        ));
        let archived = store
            .archive_fina_source_site(
                "archive-site",
                &profile.revision_hash,
                true,
                now + chrono::Duration::seconds(1),
            )
            .unwrap();
        assert!(!archived.enabled);
        assert_eq!(
            archived.archived_at,
            Some(now + chrono::Duration::seconds(1))
        );
        assert_eq!(
            store
                .source(&SourceId::new("archive-site").unwrap())
                .unwrap()
                .unwrap()
                .state,
            SourceState::Removed
        );
        assert!(matches!(
            store.archive_fina_source_site(
                "archive-site",
                &archived.revision_hash,
                true,
                now + chrono::Duration::seconds(2),
            ),
            Err(StoreError::FinaSiteProfileAlreadyArchived)
        ));
        drop(store);
        let reopened = Store::open(&path).unwrap();
        assert!(reopened.sources(false).unwrap().is_empty());
        assert_eq!(
            reopened.sources(true).unwrap()[0].state,
            SourceState::Removed
        );
        let persisted_profile = reopened.fina_site_profile("archive-site").unwrap().unwrap();
        assert_eq!(persisted_profile.archived_at, archived.archived_at);
    }

    #[test]
    fn unified_runtime_migration_adds_empty_tables_without_changing_legacy_rows() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("unified-v25.duckdb");
        let mut connection = Connection::open(&path).unwrap();
        assert_eq!(apply_migrations_through(&mut connection, 24).unwrap(), 24);
        connection
            .execute(
                "INSERT INTO nip_sources (source_id, source_type, display_name, locator, rights_status)
                 VALUES ('legacy-source', 'podcast', 'Legacy source', 'https://example.invalid/feed', 'approved')",
                [],
            )
            .unwrap();
        assert_eq!(apply_migrations_through(&mut connection, 25).unwrap(), 25);
        let legacy_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM nip_sources WHERE source_id = 'legacy-source'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let new_profile_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM fina_site_profiles", [], |row| {
                row.get(0)
            })
            .unwrap();
        let new_worker_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM fina_workers", [], |row| row.get(0))
            .unwrap();
        drop(connection);

        // Upgrade from v24 preserved existing source data and did not import
        // profiles or schedule workers implicitly.
        let store = Store::open(&path).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        for table in [
            "fina_site_profiles",
            "fina_site_profile_revisions",
            "fina_workers",
            "fina_worker_revisions",
            "fina_worker_sources",
            "fina_worker_mutations",
            "fina_jobs",
            "fina_job_state_history",
            "fina_job_items",
            "fina_feature_definitions",
            "fina_feature_values",
            "fina_feature_sets",
            "fina_feature_set_revisions",
            "fina_feature_set_members",
            "fina_research_experiments",
            "fina_research_variants",
        ] {
            assert!(store.has_table(table).unwrap(), "missing {table}");
        }
        assert_eq!(legacy_count, 1);
        assert_eq!(new_profile_count, 0);
        assert_eq!(new_worker_count, 0);
    }

    #[test]
    fn upgrades_an_existing_version_one_database_without_losing_ledger_tables() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("v1.duckdb");
        let mut connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE nip_schema_migrations (
                     version INTEGER PRIMARY KEY,
                     name VARCHAR NOT NULL,
                     applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                 );",
            )
            .unwrap();
        let transaction = connection.transaction().unwrap();
        transaction.execute_batch(MIGRATION_1).unwrap();
        transaction
            .execute(
                "INSERT INTO nip_schema_migrations (version, name) VALUES (1, 'core')",
                [],
            )
            .unwrap();
        transaction.commit().unwrap();
        drop(connection);

        let store = Store::open(&path).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        assert!(store.has_table("nip_events").unwrap());
        assert!(store.has_table("nip_podcast_subscriptions").unwrap());
    }

    #[test]
    fn upgrades_a_version_21_database_with_phase_4_tables() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("v21.duckdb");
        {
            let store = Store::open(&path).unwrap();
            store
                .connection
                .execute_batch(
                    "DROP TABLE nip_acquisition_transcripts;
                     DROP TABLE nip_acquisition_items;
                     DROP TABLE nip_acquisition_runs;
                     DELETE FROM nip_schema_migrations WHERE version > 21;
                     DELETE FROM nip_feature_definitions WHERE feature_key LIKE 'nip.%';",
                )
                .unwrap();
        }

        let upgraded = Store::open(&path).unwrap();
        assert_eq!(upgraded.schema_version(), LATEST_SCHEMA_VERSION);
        assert!(upgraded.has_table("nip_events").unwrap());
        assert!(upgraded.has_table("nip_acquisition_runs").unwrap());
        assert!(upgraded.has_table("nip_acquisition_items").unwrap());
        assert!(upgraded.has_table("nip_acquisition_transcripts").unwrap());
        let version_22_count: i64 = upgraded
            .connection
            .query_row(
                "SELECT COUNT(*) FROM nip_schema_migrations WHERE version = 22",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version_22_count, 1);
        let version_23_count: i64 = upgraded
            .connection
            .query_row(
                "SELECT COUNT(*) FROM nip_schema_migrations WHERE version = 23",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(version_23_count, 1);
    }

    #[test]
    fn video_project_episode_and_evidence_round_trip_with_revision_guard() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("video-fixture").unwrap(),
                    source_display_name: "Video fixture".into(),
                    source_native_id: Some("transcript-1".into()),
                    canonical_url: None,
                    title: Some("Fixture transcript".into()),
                    content_text: "The retained transcript supports this visual.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "User-owned synthetic fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                "2026-11-18T09:00:00Z".parse().unwrap(),
            )
            .unwrap();
        let now = "2026-11-18T09:01:00Z".parse().unwrap();
        let project = VideoProject {
            project_id: "project-1".into(),
            revision: 1,
            title: "Fixture commentary".into(),
            language: "en".into(),
            target_platform: "youtube".into(),
            target_duration_ms: Some(90_000),
            audience: Some("research analyst".into()),
            style_profile: Some("evidence_first".into()),
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        };
        store.save_video_project(&project).unwrap();
        assert_eq!(
            store.video_project("project-1").unwrap(),
            Some(project.clone())
        );

        let episode = VideoEpisode {
            episode_id: "episode-1".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            title: Some("Fixture episode".into()),
            as_of: None,
            disclosure: Some("Synthetic fixture".into()),
            status: VideoEpisodeStatus::Draft,
            thesis_id: None,
            transcript_id: None,
            transcript_hash: None,
            origin: VideoEpisodeOrigin::default(),
            created_at: now,
            updated_at: now,
        };
        store.save_video_episode(&episode).unwrap();
        store
            .link_video_episode_evidence(
                &episode.episode_id,
                episode.revision,
                &VideoEvidenceRef {
                    evidence_kind: "event".into(),
                    evidence_id: event.event_id.as_str().into(),
                    start_offset: Some(0),
                    end_offset: Some(12),
                    quote: Some("The retained".into()),
                },
            )
            .unwrap();

        let mut revision = project;
        revision.revision = 2;
        revision.title = "Fixture commentary revised".into();
        revision.updated_at = "2026-11-18T09:02:00Z".parse().unwrap();
        store.save_video_project(&revision).unwrap();
        assert_eq!(store.video_project("project-1").unwrap(), Some(revision));

        let stale = VideoProject {
            project_id: "project-1".into(),
            revision: 2,
            title: "stale".into(),
            language: "en".into(),
            target_platform: "youtube".into(),
            target_duration_ms: None,
            audience: None,
            style_profile: None,
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        };
        assert!(matches!(
            store.save_video_project(&stale),
            Err(StoreError::InvalidVideoRecord)
        ));
    }

    fn deletion_fixture_project(project_id: &str, title: &str) -> VideoProject {
        let now = "2026-11-18T09:00:00Z".parse().unwrap();
        VideoProject {
            project_id: project_id.into(),
            revision: 1,
            title: title.into(),
            language: "en".into(),
            target_platform: "youtube".into(),
            target_duration_ms: Some(60_000),
            audience: None,
            style_profile: None,
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        }
    }

    #[test]
    fn video_project_delete_name_mismatch_is_exact_and_non_destructive() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let project = deletion_fixture_project("delete-mismatch", "Exact Title");
        store.save_video_project(&project).unwrap();
        let episode = VideoEpisode {
            episode_id: "delete-mismatch-episode".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            title: Some("Keep this episode".into()),
            as_of: None,
            disclosure: None,
            status: VideoEpisodeStatus::Draft,
            thesis_id: None,
            transcript_id: None,
            transcript_hash: None,
            origin: VideoEpisodeOrigin::default(),
            created_at: project.created_at,
            updated_at: project.updated_at,
        };
        store.save_video_episode(&episode).unwrap();

        assert!(matches!(
            store.delete_video_project(&project.project_id, "exact title"),
            Err(StoreError::VideoProjectConfirmationMismatch)
        ));
        assert_eq!(
            store.video_project(&project.project_id).unwrap(),
            Some(project)
        );
        let episode_count: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM video_episodes WHERE project_id = ?",
                params![episode.project_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(episode_count, 1);
    }

    #[test]
    fn video_project_delete_removes_project_owned_rows_and_keeps_nip_evidence() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("delete-test-source").unwrap(),
                    source_display_name: "Delete test source".into(),
                    source_native_id: Some("delete-test-event".into()),
                    canonical_url: None,
                    title: Some("Canonical event".into()),
                    content_text: "Canonical event evidence remains.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "Synthetic test fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                "2026-11-18T09:00:00Z".parse().unwrap(),
            )
            .unwrap();
        let claim_id = "delete-test-claim";
        store
            .store_claim(&ClaimRecord {
                claim_id: claim_id.into(),
                claim_text: "Canonical event evidence remains.".into(),
                speaker_or_author: None,
                confidence_millis: 900,
                extraction_run_id: "delete-test-run".into(),
                provider: "test".into(),
                model: "test-model".into(),
                prompt_version: "test-v1".into(),
                provider_kind: None,
                provider_profile_id: None,
                reasoning_effort: None,
                extracted_at: "2026-11-18T09:01:00Z".parse().unwrap(),
                extraction_tier: None,
                review_status: None,
                evidence: vec![nip_domain::ClaimEvidence {
                    event_id: event.event_id.clone(),
                    quote: Some("Canonical event evidence remains.".into()),
                    start_offset: Some(0),
                    end_offset: Some(33),
                }],
            })
            .unwrap();

        let project = deletion_fixture_project("delete-success", "Delete me");
        store.save_video_project(&project).unwrap();
        let episode = VideoEpisode {
            episode_id: "delete-success-episode".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            title: Some("Owned episode".into()),
            as_of: None,
            disclosure: None,
            status: VideoEpisodeStatus::Draft,
            thesis_id: None,
            transcript_id: None,
            transcript_hash: None,
            origin: VideoEpisodeOrigin::default(),
            created_at: project.created_at,
            updated_at: project.updated_at,
        };
        store.save_video_episode(&episode).unwrap();
        for (kind, id) in [("event", event.event_id.as_str()), ("claim", claim_id)] {
            store
                .link_video_episode_evidence(
                    &episode.episode_id,
                    episode.revision,
                    &VideoEvidenceRef {
                        evidence_kind: kind.into(),
                        evidence_id: id.into(),
                        start_offset: None,
                        end_offset: None,
                        quote: None,
                    },
                )
                .unwrap();
        }
        store
            .connection
            .execute_batch(
                "INSERT INTO video_narratives VALUES ('delete-success-narrative','delete-success-episode',1,'Summary','Thesis','human_authored','approved',NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,NULL,NULL,'[]',NULL);
                 INSERT INTO video_storyboards VALUES ('delete-success-storyboard','delete-success-narrative',1,'v1','approved',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,'[]',NULL);
                 INSERT INTO video_scenes VALUES ('delete-success-scene','delete-success-storyboard',1,0,'purpose','narration','visual',1000,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
                 INSERT INTO video_shots VALUES ('delete-success-shot','delete-success-scene',1,0,'broll',1000,NULL,NULL,'ready',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
                 INSERT INTO video_narrative_evidence VALUES ('delete-success-narrative',1,'claim','delete-test-claim',-1,-1,NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_scene_evidence VALUES ('delete-success-scene',1,'event','delete-test-event',-1,-1,NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_shot_evidence VALUES ('delete-success-shot',1,'claim','delete-test-claim',-1,-1,NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_visual_specs VALUES ('delete-success-spec',1,'v1','delete-success','delete-success-episode','delete-success-scene','delete-success-shot','evidence_card','{}',TRUE,CURRENT_TIMESTAMP);
                 INSERT INTO video_visual_spec_sources VALUES ('delete-success-spec',1,'claim','delete-test-claim',-1,-1,-1,NULL);
                 INSERT INTO video_export_manifests VALUES ('delete-success-manifest','v1','delete-success',1,'delete-success-episode','delete-success-storyboard','storyboard',TRUE,'{}',NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_export_manifest_files VALUES ('delete-success-manifest','export.json','json',NULL,2,'application/json',NULL,NULL,NULL);
                 INSERT INTO video_export_manifest_evidence VALUES ('delete-success-manifest','event','delete-test-event',-1,-1);
                 INSERT INTO video_qa_reports VALUES ('delete-success-qa','delete-success',1,'passed','[]',CURRENT_TIMESTAMP);
                 INSERT INTO video_timelines VALUES ('delete-success-timeline','delete-success',1,'{}',1,CURRENT_TIMESTAMP);
                 INSERT INTO video_audio_cues VALUES ('delete-success-cue',1,'delete-success',1,'delete-success-episode',1,'delete-success-storyboard',1,'delete-success-scene',1,'delete-global-asset',1,'{}',CURRENT_TIMESTAMP);
                 INSERT INTO video_assets VALUES ('delete-global-asset',1,'audio',NULL,NULL,NULL,NULL,NULL,NULL,'test',NULL,NULL,'fixture','ready','test',NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_asset_lineage VALUES ('delete-global-asset',1,'event','delete-test-event',NULL,'evidence',NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_asset_lineage VALUES ('delete-global-asset',1,'shot','delete-success-shot',1,'derived',NULL,CURRENT_TIMESTAMP);
                 INSERT INTO video_shot_assets VALUES ('delete-success-shot',1,'delete-global-asset',1,'selected',CURRENT_TIMESTAMP);",
            )
            .unwrap();

        let result = store
            .delete_video_project(&project.project_id, "Delete me")
            .unwrap();
        assert!(result.deleted);
        assert!(result.retained_global_media_and_job_history);
        assert!(result.retention_note.contains("video_assets"));
        assert_eq!(store.video_project(&project.project_id).unwrap(), None);
        for table in [
            "video_projects",
            "video_project_heads",
            "video_episodes",
            "video_episode_heads",
            "video_episode_evidence",
            "video_narratives",
            "video_narrative_evidence",
            "video_storyboards",
            "video_scenes",
            "video_scene_evidence",
            "video_shots",
            "video_shot_evidence",
            "video_shot_assets",
            "video_visual_specs",
            "video_visual_spec_sources",
            "video_export_manifests",
            "video_export_manifest_files",
            "video_export_manifest_evidence",
            "video_qa_reports",
            "video_timelines",
            "video_audio_cues",
        ] {
            let count: i64 = store
                .connection
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(count, 0, "expected {table} to be empty after deletion");
        }
        let canonical_counts: (i64, i64, i64) = store
            .connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM nip_events),
                        (SELECT COUNT(*) FROM nip_claims),
                        (SELECT COUNT(*) FROM nip_claim_evidence)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(canonical_counts, (1, 1, 1));
        let retained_asset: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM video_assets WHERE asset_id='delete-global-asset'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained_asset, 1);
        let retained_event_lineage: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM video_asset_lineage WHERE asset_id='delete-global-asset' AND upstream_kind='event'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(retained_event_lineage, 1);
        let removed_project_lineage: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM video_asset_lineage WHERE asset_id='delete-global-asset' AND upstream_kind='shot'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(removed_project_lineage, 0);
        assert!(store.event(event.event_id.as_str()).unwrap().is_some());
        assert_eq!(store.claims().unwrap().len(), 1);
    }

    #[test]
    fn video_evidence_rejects_unknown_canonical_records() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now = "2026-11-18T09:00:00Z".parse().unwrap();
        let project = VideoProject {
            project_id: "project-unknown".into(),
            revision: 1,
            title: "Unknown evidence".into(),
            language: "en".into(),
            target_platform: "local".into(),
            target_duration_ms: None,
            audience: None,
            style_profile: None,
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        };
        store.save_video_project(&project).unwrap();
        let episode = VideoEpisode {
            episode_id: "episode-unknown".into(),
            project_id: project.project_id,
            revision: 1,
            title: None,
            as_of: None,
            disclosure: None,
            status: VideoEpisodeStatus::Draft,
            thesis_id: None,
            transcript_id: None,
            transcript_hash: None,
            origin: VideoEpisodeOrigin::default(),
            created_at: now,
            updated_at: now,
        };
        store.save_video_episode(&episode).unwrap();
        let error = store
            .link_video_episode_evidence(
                &episode.episode_id,
                1,
                &VideoEvidenceRef {
                    evidence_kind: "event".into(),
                    evidence_id: "event-does-not-exist".into(),
                    start_offset: None,
                    end_offset: None,
                    quote: None,
                },
            )
            .unwrap_err();
        assert!(matches!(error, StoreError::InvalidVideoEvidence));
    }

    #[test]
    fn approved_feed_is_persisted_with_lifecycle_and_http_validators() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let subscription = subscription("podcast-1");
        store.add_approved_subscription(&subscription).unwrap();
        let loaded = store
            .subscription(&subscription.source_id)
            .unwrap()
            .unwrap();
        assert_eq!(loaded.rights_statement, subscription.rights_statement);
        assert_eq!(loaded.state, PodcastSubscriptionState::Active);
        assert!(store
            .update_subscription_fetch_state(SubscriptionFetchStateUpdate {
                source_id: &subscription.source_id,
                etag: Some("\"v1\""),
                last_modified: Some("Sun, 15 Nov 2026 12:00:00 GMT"),
                checked_at: "2026-11-16T09:05:00Z".parse().unwrap(),
                next_poll_at: "2026-11-16T15:05:00Z".parse().unwrap(),
                last_error_code: None,
                consecutive_failures: 0,
            })
            .unwrap());
        let loaded = store
            .subscription(&subscription.source_id)
            .unwrap()
            .unwrap();
        assert_eq!(loaded.etag.as_deref(), Some("\"v1\""));
        assert_eq!(loaded.consecutive_failures, 0);
        assert!(store
            .set_subscription_state(&subscription.source_id, PodcastSubscriptionState::Paused)
            .unwrap());
        assert_eq!(
            store
                .subscription(&subscription.source_id)
                .unwrap()
                .unwrap()
                .state,
            PodcastSubscriptionState::Paused
        );
    }

    #[test]
    fn episode_metadata_is_idempotent_per_source_and_guid_or_url() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        store
            .add_approved_subscription(&subscription("feed-a"))
            .unwrap();
        store
            .add_approved_subscription(&subscription("feed-b"))
            .unwrap();

        let first = episode("feed-a", Some("guid-1"), Some("https://example.test/ep-1"));
        assert_eq!(
            store
                .record_discovered_episodes(std::slice::from_ref(&first))
                .unwrap(),
            1
        );
        let replay_with_changed_title = PodcastEpisode {
            title: Some("Changed metadata does not overwrite first observation".into()),
            ..first.clone()
        };
        assert_eq!(
            store
                .record_discovered_episodes(&[replay_with_changed_title])
                .unwrap(),
            0
        );
        assert_eq!(
            store
                .record_discovered_episodes(&[episode("feed-b", Some("guid-1"), None)])
                .unwrap(),
            1
        );

        let no_guid = episode("feed-a", None, Some("https://example.test/ep-2"));
        assert_eq!(
            store
                .record_discovered_episodes(std::slice::from_ref(&no_guid))
                .unwrap(),
            1
        );
        assert_eq!(store.record_discovered_episodes(&[no_guid]).unwrap(), 0);
        let rows = store
            .discovered_episodes(&SourceId::new("feed-a").unwrap())
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0].state,
            PodcastEpisodeState::AwaitingLocalTranscription
        );
    }

    #[test]
    fn publisher_transcript_reference_is_backfilled_on_replay() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        store
            .add_approved_subscription(&subscription("feed-a"))
            .unwrap();
        let first = episode("feed-a", Some("guid-1"), Some("https://example.test/ep-1"));
        assert_eq!(
            store
                .record_discovered_episodes(std::slice::from_ref(&first))
                .unwrap(),
            1
        );
        let with_transcript = PodcastEpisode {
            title: Some("A later refresh does not replace the title".into()),
            transcript_url: Some("https://example.test/ep-1.vtt".into()),
            transcript_type: Some("text/vtt".into()),
            ..first.clone()
        };
        assert_eq!(
            store
                .record_discovered_episodes(&[with_transcript])
                .unwrap(),
            0,
            "a replay must not create a duplicate row"
        );
        let rows = store
            .discovered_episodes(&SourceId::new("feed-a").unwrap())
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].transcript_url.as_deref(),
            Some("https://example.test/ep-1.vtt")
        );
        assert_eq!(rows[0].transcript_type.as_deref(), Some("text/vtt"));
        assert_eq!(rows[0].title.as_deref(), Some("Episode 1"));

        // A stored reference is not replaced by a different one.
        let different = PodcastEpisode {
            transcript_url: Some("https://example.test/ep-1.srt".into()),
            transcript_type: Some("application/x-subrip".into()),
            ..first.clone()
        };
        store
            .record_discovered_episodes(std::slice::from_ref(&different))
            .unwrap();
        let rows = store
            .discovered_episodes(&SourceId::new("feed-a").unwrap())
            .unwrap();
        assert_eq!(
            rows[0].transcript_url.as_deref(),
            Some("https://example.test/ep-1.vtt")
        );
    }

    #[test]
    fn discovered_episode_pages_filter_sort_and_report_total() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        store
            .add_approved_subscription(&subscription("feed-a"))
            .unwrap();
        store
            .add_approved_subscription(&subscription("feed-b"))
            .unwrap();
        let alpha = PodcastEpisode {
            title: Some("Alpha episode".into()),
            published_at: Some("2026-11-10T12:00:00Z".parse().unwrap()),
            ..episode("feed-a", Some("guid-alpha"), None)
        };
        let beta = PodcastEpisode {
            title: Some("Beta episode".into()),
            published_at: Some("2026-11-12T12:00:00Z".parse().unwrap()),
            ..episode("feed-a", Some("guid-beta"), None)
        };
        let gamma = PodcastEpisode {
            title: Some("Gamma episode".into()),
            published_at: Some("2026-11-11T12:00:00Z".parse().unwrap()),
            ..episode("feed-b", Some("guid-gamma"), None)
        };
        store
            .record_discovered_episodes(&[alpha, beta, gamma])
            .unwrap();

        let (first_page, total) = store
            .discovered_episodes_page(None, None, "published_desc", 2, 0)
            .unwrap();
        assert_eq!(total, 3);
        assert_eq!(
            first_page
                .iter()
                .map(|row| row.title.as_deref())
                .collect::<Vec<_>>(),
            vec![Some("Beta episode"), Some("Gamma episode")]
        );
        let (second_page, _) = store
            .discovered_episodes_page(None, None, "published_desc", 2, 2)
            .unwrap();
        assert_eq!(
            second_page
                .iter()
                .map(|row| row.title.as_deref())
                .collect::<Vec<_>>(),
            vec![Some("Alpha episode")]
        );

        let (titles, total) = store
            .discovered_episodes_page(None, None, "title_asc", 10, 0)
            .unwrap();
        assert_eq!(total, 3);
        assert_eq!(
            titles
                .iter()
                .map(|row| row.title.as_deref())
                .collect::<Vec<_>>(),
            vec![
                Some("Alpha episode"),
                Some("Beta episode"),
                Some("Gamma episode")
            ]
        );

        let (beta_only, total) = store
            .discovered_episodes_page(None, Some("BETA"), "published_desc", 10, 0)
            .unwrap();
        assert_eq!(total, 1);
        assert_eq!(beta_only[0].title.as_deref(), Some("Beta episode"));

        let feed_b = SourceId::new("feed-b").unwrap();
        let (feed_b_rows, total) = store
            .discovered_episodes_page(Some(&feed_b), None, "published_desc", 10, 0)
            .unwrap();
        assert_eq!(total, 1);
        assert_eq!(feed_b_rows[0].source_id, feed_b);
    }

    #[test]
    fn transcript_commit_is_atomic_and_marks_episode_transcribed() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let subscription = subscription("feed-transcript");
        store.add_approved_subscription(&subscription).unwrap();
        let episode = episode("feed-transcript", Some("guid-1"), None);
        assert_eq!(
            store
                .record_discovered_episodes(std::slice::from_ref(&episode))
                .unwrap(),
            1
        );
        let transcript = PodcastTranscript {
            source_id: episode.source_id.clone(),
            source_native_id: episode.source_native_id.clone(),
            canonical_url: episode.canonical_url.clone(),
            transcript_text: "reviewed transcript".into(),
            content_hash: "hash-1".into(),
            detected_language: Some("en".into()),
            provenance_json: "{\"provider\":\"fake\"}".into(),
            transcribed_at: "2026-11-16T09:02:00Z".parse().unwrap(),
        };
        store.store_transcript(&episode, &transcript).unwrap();
        store.store_transcript(&episode, &transcript).unwrap();
        assert_eq!(
            store.discovered_episodes(&episode.source_id).unwrap()[0].state,
            PodcastEpisodeState::Transcribed
        );
        let count: i64 = store
            .connection
            .query_row("SELECT COUNT(*) FROM nip_podcast_transcripts", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn parquet_snapshot_round_trip_preserves_events_and_manifest() {
        let temp = tempdir().unwrap();
        let source_path = temp.path().join("source.duckdb");
        let mut source = Store::open(&source_path).unwrap();
        let captured_at = "2026-11-16T09:00:00Z".parse().unwrap();
        source
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("manual-source").unwrap(),
                    source_display_name: "Rights-cleared fixture".into(),
                    source_native_id: Some("fixture-1".into()),
                    canonical_url: Some("https://example.test/fixture-1".into()),
                    title: Some("Fixture event".into()),
                    content_text: "A retained event for snapshot testing.".into(),
                    published_at: Some("2026-11-15T12:00:00Z".parse().unwrap()),
                    source_updated_at: None,
                    rights_statement: "User confirmed rights for this fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                captured_at,
            )
            .unwrap();
        let (snapshot, manifest) = source
            .export_parquet_snapshot(temp.path().join("lake"))
            .unwrap();
        assert_eq!(manifest.event_count, 1);
        assert!(snapshot.join("nip-snapshot-manifest.json").exists());

        let restored_path = temp.path().join("restored.duckdb");
        let restored_manifest = Store::restore_parquet_snapshot(&snapshot, &restored_path).unwrap();
        assert_eq!(restored_manifest, manifest);
        let restored = Store::open(&restored_path).unwrap();
        let events = restored
            .search_events(&EventSearchQuery {
                text: Some("retained event".into()),
                source_id: None,
                as_of: None,
                cursor: None,
                limit: 10,
            })
            .unwrap()
            .events;
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].content_hash,
            hex_digest(b"A retained event for snapshot testing.")
        );
    }

    #[test]
    fn refuses_to_open_a_database_with_a_future_schema() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("future.duckdb");
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE nip_schema_migrations (
                     version INTEGER PRIMARY KEY,
                     name VARCHAR NOT NULL,
                     applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
                 );
                 INSERT INTO nip_schema_migrations (version, name) VALUES (99, 'future');",
            )
            .unwrap();
        drop(connection);

        let error = match Store::open(path) {
            Ok(_) => panic!("future schema must be rejected"),
            Err(error) => error,
        };
        assert!(matches!(
            error,
            StoreError::FutureSchema {
                found: 99,
                supported: LATEST_SCHEMA_VERSION
            }
        ));
    }

    #[test]
    fn provider_consent_is_append_only_and_binding_specific() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let grant = ProviderConsent {
            consent_id: "consent-1".into(),
            action: "granted".into(),
            provider_kind: "remote".into(),
            provider_id: Some("provider-a".into()),
            model: "model-a".into(),
            scope: "remote_transcript_extraction".into(),
            disclosure: "Transcript text and prompt leave the device.".into(),
            actor: "local-user".into(),
            reason: None,
            recorded_at: "2026-11-17T09:00:00Z".parse().unwrap(),
        };
        store.record_provider_consent(&grant).unwrap();
        let active = store
            .latest_provider_consent(
                "remote",
                Some("provider-a"),
                "model-a",
                "remote_transcript_extraction",
            )
            .unwrap()
            .unwrap();
        assert_eq!(active.action, "granted");
        assert!(store
            .latest_provider_consent(
                "remote",
                Some("provider-b"),
                "model-a",
                "remote_transcript_extraction"
            )
            .unwrap()
            .is_none());
        assert!(store
            .latest_provider_consent(
                "remote",
                Some("provider-a"),
                "model-b",
                "remote_transcript_extraction"
            )
            .unwrap()
            .is_none());

        let revoke = ProviderConsent {
            consent_id: "consent-2".into(),
            action: "revoked".into(),
            reason: Some("user revoked".into()),
            recorded_at: "2026-11-17T10:00:00Z".parse().unwrap(),
            ..grant
        };
        store.record_provider_consent(&revoke).unwrap();
        let active = store
            .latest_provider_consent(
                "remote",
                Some("provider-a"),
                "model-a",
                "remote_transcript_extraction",
            )
            .unwrap()
            .unwrap();
        assert_eq!(active.action, "revoked");
        let rows: i64 = store
            .connection
            .query_row("SELECT COUNT(*) FROM nip_provider_consents", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rows, 2);
    }

    #[test]
    fn claim_provenance_and_editorial_review_audit_are_persisted() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("audit-source").unwrap(),
                    source_display_name: "Synthetic audit fixture".into(),
                    source_native_id: Some("audit-1".into()),
                    canonical_url: None,
                    title: None,
                    content_text: "Rates remain restrictive.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "synthetic".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                "2026-11-17T09:00:00Z".parse().unwrap(),
            )
            .unwrap();
        store
            .store_claim(&ClaimRecord {
                claim_id: "claim-audit-1".into(),
                claim_text: "Rates remain restrictive.".into(),
                speaker_or_author: None,
                confidence_millis: 800,
                extraction_run_id: "run-audit-1".into(),
                provider: "riga_bridge".into(),
                model: "model-a".into(),
                prompt_version: "nip-claims-v1".into(),
                provider_kind: Some("remote".into()),
                provider_profile_id: Some("provider-a".into()),
                reasoning_effort: Some("low".into()),
                extracted_at: "2026-11-17T09:01:00Z".parse().unwrap(),
                extraction_tier: None,
                review_status: None,
                evidence: vec![nip_domain::ClaimEvidence {
                    event_id: event.event_id.clone(),
                    quote: Some("Rates remain restrictive.".into()),
                    start_offset: Some(0),
                    end_offset: Some(24),
                }],
            })
            .unwrap();
        let claim = store.claims().unwrap().remove(0);
        assert_eq!(claim.provider_kind.as_deref(), Some("remote"));
        assert_eq!(claim.provider_profile_id.as_deref(), Some("provider-a"));
        assert_eq!(claim.reasoning_effort.as_deref(), Some("low"));

        store
            .replace_editorial_candidates(&[EditorialCandidate {
                candidate_id: "candidate-audit-1".into(),
                title_angle: "A synthetic topic".into(),
                narrative_ids: vec!["narrative-1".into()],
                claim_ids: vec![claim.claim_id.clone()],
                evidence_event_ids: vec![event.event_id.as_str().to_owned()],
                rank: 1,
                component_values: BTreeMap::new(),
                derivation_run_id: "editorial-run-1".into(),
                review_status: "unreviewed".into(),
                review_reason: None,
                reviewer: None,
                reviewed_at: None,
                created_at: "2026-11-17T09:02:00Z".parse().unwrap(),
            }])
            .unwrap();
        store
            .review_editorial_candidate(
                "candidate-audit-1",
                "deferred",
                "Needs another source.",
                "editor-a",
                "2026-11-17T09:03:00Z".parse().unwrap(),
            )
            .unwrap();
        store
            .review_editorial_candidate(
                "candidate-audit-1",
                "relevant",
                "Correction after review.",
                "editor-b",
                "2026-11-17T09:04:00Z".parse().unwrap(),
            )
            .unwrap();
        let audit = store.editorial_review_audit("candidate-audit-1").unwrap();
        assert_eq!(audit.len(), 2);
        assert_eq!(audit[0].review_status, "deferred");
        assert_eq!(audit[1].review_status, "relevant");
        // A reviewed derivation run cannot be regenerated in place.
        assert!(matches!(
            store.replace_editorial_candidates(&[EditorialCandidate {
                candidate_id: "candidate-audit-1".into(),
                title_angle: "Overwrite attempt".into(),
                narrative_ids: vec![],
                claim_ids: vec![],
                evidence_event_ids: vec![event.event_id.as_str().to_owned()],
                rank: 1,
                component_values: BTreeMap::new(),
                derivation_run_id: "editorial-run-1".into(),
                review_status: "unreviewed".into(),
                review_reason: None,
                reviewer: None,
                reviewed_at: None,
                created_at: "2026-11-17T09:05:00Z".parse().unwrap(),
            }]),
            Err(StoreError::InvalidResearchRecord)
        ));
    }

    #[test]
    fn etf_revisions_require_a_valid_supersession_chain() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("etf-source").unwrap(),
                    source_display_name: "Synthetic ETF fixture".into(),
                    source_native_id: Some("etf-1".into()),
                    canonical_url: None,
                    title: None,
                    content_text: "A thematic observation.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "synthetic".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                "2026-11-17T09:00:00Z".parse().unwrap(),
            )
            .unwrap();
        let base = EtfMapping {
            mapping_id: "mapping-v1".into(),
            narrative_id: "narrative-1".into(),
            ticker: "TLT".into(),
            rationale: "First hypothesis".into(),
            evidence_event_ids: vec![event.event_id.as_str().to_owned()],
            author: "analyst".into(),
            reviewer: None,
            version: 1,
            effective_from: "2026-11-17T09:00:00Z".parse().unwrap(),
            effective_to: None,
            known_at: "2026-11-17T09:00:00Z".parse().unwrap(),
            review_status: "unreviewed".into(),
            ticker_status: "unknown".into(),
            market_data_coverage: "unavailable".into(),
            mapping_validity: "pending_review".into(),
            supersedes_mapping_id: None,
            created_at: "2026-11-17T09:00:00Z".parse().unwrap(),
        };
        store.save_etf_mapping(&base).unwrap();
        let mut revision = EtfMapping {
            mapping_id: "mapping-v2".into(),
            version: 2,
            supersedes_mapping_id: Some("mapping-v1".into()),
            rationale: "Revised hypothesis".into(),
            ..base.clone()
        };
        store.save_etf_mapping(&revision).unwrap();
        revision.mapping_id = "mapping-v3".into();
        revision.version = 3;
        revision.supersedes_mapping_id = Some("mapping-v1".into());
        // v1 is already superseded, so it cannot be the base of another revision.
        assert!(matches!(
            store.save_etf_mapping(&revision),
            Err(StoreError::InvalidResearchRecord)
        ));
        let mut bad_version = EtfMapping {
            mapping_id: "mapping-bad".into(),
            version: 5,
            supersedes_mapping_id: Some("mapping-v2".into()),
            ..base
        };
        bad_version.rationale = "Skipped a version".into();
        assert!(matches!(
            store.save_etf_mapping(&bad_version),
            Err(StoreError::InvalidResearchRecord)
        ));
    }

    fn narrative_source(source_id: &str, kind: SourceKind) -> NarrativeSource {
        NarrativeSource {
            source_id: SourceId::new(source_id).unwrap(),
            kind,
            display_name: "Q3 management call".into(),
            locator: Some("https://example.invalid/q3-call".into()),
            rights_status: "approved".into(),
            rights_statement: Some("Internal transcript cleared for local retention".into()),
            topics: vec!["company meeting".into(), "guidance".into()],
            state: SourceState::Active,
            poll_interval_minutes: 360,
            per_scan_limit: 3,
            notes: None,
            created_at: "2026-11-17T09:00:00Z".parse().unwrap(),
            updated_at: "2026-11-17T09:00:00Z".parse().unwrap(),
            event_count: 0,
            episode_count: 0,
        }
    }

    #[test]
    fn source_registry_crud_covers_non_podcast_kinds() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let source = narrative_source("meeting-q3", SourceKind::CompanyMeeting);
        store.insert_source(&source).unwrap();

        let listed = store.sources(false).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].kind, SourceKind::CompanyMeeting);
        assert_eq!(listed[0].state, SourceState::Active);
        assert_eq!(listed[0].topics, vec!["company meeting", "guidance"]);

        let update = SourceUpdate {
            display_name: Some("Q3 earnings call".into()),
            locator: Some("https://example.invalid/q3-earnings".into()),
            per_scan_limit: Some(5),
            ..SourceUpdate::default()
        };
        assert!(store
            .update_source(
                &source.source_id,
                &update,
                "2026-11-17T10:00:00Z".parse().unwrap()
            )
            .unwrap());
        let updated = store.source(&source.source_id).unwrap().unwrap();
        assert_eq!(updated.display_name, "Q3 earnings call");
        assert_eq!(
            updated.locator.as_deref(),
            Some("https://example.invalid/q3-earnings")
        );
        assert_eq!(updated.per_scan_limit, 5);

        assert!(store
            .set_source_state(
                &source.source_id,
                SourceState::Paused,
                "2026-11-17T11:00:00Z".parse().unwrap()
            )
            .unwrap());
        assert!(store.sources(false).unwrap()[0].state == SourceState::Paused);
        assert!(store.sources(true).unwrap().len() == 1);

        assert!(store
            .set_source_state(
                &source.source_id,
                SourceState::Removed,
                "2026-11-17T12:00:00Z".parse().unwrap()
            )
            .unwrap());
        assert!(store.sources(false).unwrap().is_empty());
        assert_eq!(store.sources(true).unwrap()[0].state, SourceState::Removed);
    }

    #[test]
    fn podcast_locator_correction_clears_conditional_fetch_state() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        store
            .add_approved_subscription(&subscription("feed-a"))
            .unwrap();

        let registry = store
            .source(&SourceId::new("feed-a").unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(registry.kind, SourceKind::Podcast);
        assert_eq!(registry.state, SourceState::Active);

        maybe_set_fetch_state(&mut store);
        let corrected = store
            .update_podcast_locator(
                &SourceId::new("feed-a").unwrap(),
                "https://example.invalid/feed.xml",
                "Corrected show",
                "2026-11-17T10:00:00Z".parse().unwrap(),
            )
            .unwrap();
        assert!(corrected);
        let subscription = store
            .subscription(&SourceId::new("feed-a").unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(subscription.feed_url, "https://example.invalid/feed.xml");
        assert_eq!(subscription.show_name, "Corrected show");
        assert!(subscription.etag.is_none());
        assert!(subscription.next_poll_at.is_none());
        assert!(subscription.last_error_code.is_none());
        let registry = store
            .source(&SourceId::new("feed-a").unwrap())
            .unwrap()
            .unwrap();
        assert_eq!(
            registry.locator.as_deref(),
            Some("https://example.invalid/feed.xml")
        );
        assert_eq!(registry.display_name, "Corrected show");
    }

    fn maybe_set_fetch_state(store: &mut Store) {
        let subscription = store
            .subscription(&SourceId::new("feed-a").unwrap())
            .unwrap()
            .unwrap();
        store
            .update_subscription_fetch_state(SubscriptionFetchStateUpdate {
                source_id: &subscription.source_id,
                etag: Some("\"etag-1\""),
                last_modified: Some("Thu, 13 Nov 2026 10:00:00 GMT"),
                checked_at: "2026-11-17T09:00:00Z".parse().unwrap(),
                next_poll_at: "2026-11-17T15:00:00Z".parse().unwrap(),
                last_error_code: Some("feed_unavailable"),
                consecutive_failures: 2,
            })
            .unwrap();
    }

    #[test]
    fn deleting_a_source_is_refused_while_events_reference_it() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let source = narrative_source("filing-10k", SourceKind::Filing);
        store.insert_source(&source).unwrap();
        store
            .import_local_event(
                &LocalEventImport {
                    source_id: source.source_id.clone(),
                    source_display_name: source.display_name.clone(),
                    source_native_id: Some("10k-q3".into()),
                    canonical_url: source.locator.clone(),
                    title: Some("10-K Q3".into()),
                    content_text: "Risk factors unchanged.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "Public filing".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                "2026-11-17T09:30:00Z".parse().unwrap(),
            )
            .unwrap();

        assert_eq!(store.delete_source(&source.source_id).unwrap(), 1);
        assert!(store.source(&source.source_id).unwrap().is_some());

        let empty = narrative_source("filing-8k", SourceKind::Filing);
        store.insert_source(&empty).unwrap();
        assert_eq!(store.delete_source(&empty.source_id).unwrap(), 0);
        assert!(store.source(&empty.source_id).unwrap().is_none());

        let reusable = narrative_source("reusable-podcast", SourceKind::Podcast);
        let locator = reusable.locator.as_deref().unwrap();
        store.insert_source(&reusable).unwrap();
        store
            .upsert_acquisition_binding(
                "reusable-site",
                reusable.source_id.as_str(),
                "podcast",
                locator,
                locator,
                "reviewer",
                Some("rights reviewed"),
                "2026-11-17T13:00:00Z".parse().unwrap(),
            )
            .unwrap();
        assert!(store
            .update_source(
                &reusable.source_id,
                &SourceUpdate {
                    display_name: Some("Overlay name that must not survive".into()),
                    ..SourceUpdate::default()
                },
                "2026-11-17T13:01:00Z".parse().unwrap(),
            )
            .unwrap());
        assert_eq!(store.delete_source(&reusable.source_id).unwrap(), 0);
        let overlay_count: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM nip_source_registry_overlay WHERE source_id = ?",
                params![reusable.source_id.as_str()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(overlay_count, 0);
        let invalidated = store.acquisition_binding("reusable-site").unwrap().unwrap();
        assert_eq!(invalidated.state, "unbound");
        assert_eq!(invalidated.reviewed_by, "system:source-deletion");
        store.insert_source(&reusable).unwrap();
        assert_eq!(
            store
                .source(&reusable.source_id)
                .unwrap()
                .unwrap()
                .display_name,
            reusable.display_name
        );
        assert_eq!(
            store
                .acquisition_binding("reusable-site")
                .unwrap()
                .unwrap()
                .state,
            "unbound",
            "reusing a source ID must not resurrect its old binding"
        );
    }

    #[test]
    fn video_jobs_persist_progress_cancel_retry_payload_and_restart_recovery() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now = "2026-11-18T09:00:00Z".parse().unwrap();
        let spec = serde_json::json!({"scene_id": "fixture-scene", "visual_kind": "evidence_card"});
        let mut job = VideoJob {
            job_id: "video-job-1".into(),
            operation: "linkzag.segment".into(),
            status: "queued".into(),
            input_revision: Some(1),
            progress_millis: 0,
            cancellation_requested: false,
            resource_estimate: Some(spec.clone()),
            output_manifest: None,
            safe_error_message: None,
            started_at: None,
            finished_at: None,
            created_at: now,
        };
        store.save_video_job(&job).unwrap();
        job.status = "running".into();
        job.progress_millis = 42_000;
        job.cancellation_requested = true;
        job.started_at = Some(now);
        store.save_video_job(&job).unwrap();
        let loaded = store.video_job("video-job-1").unwrap().unwrap();
        assert_eq!(loaded.progress_millis, 42_000);
        assert!(loaded.cancellation_requested);
        assert_eq!(loaded.resource_estimate, Some(spec.clone()));

        let recovered = store.recover_video_jobs().unwrap();
        let loaded = recovered
            .into_iter()
            .find(|item| item.job_id == "video-job-1")
            .unwrap();
        assert_eq!(loaded.status, "failed");
        assert_eq!(
            loaded.safe_error_message.as_deref(),
            Some("job interrupted by service restart")
        );

        let retry = VideoJob {
            job_id: "video-job-1-retry-1".into(),
            operation: loaded.operation,
            status: "queued".into(),
            input_revision: loaded.input_revision,
            progress_millis: 0,
            cancellation_requested: false,
            resource_estimate: loaded.resource_estimate,
            output_manifest: None,
            safe_error_message: None,
            started_at: None,
            finished_at: None,
            created_at: now,
        };
        store.save_video_job(&retry).unwrap();
        assert_eq!(
            store
                .video_job("video-job-1-retry-1")
                .unwrap()
                .unwrap()
                .resource_estimate,
            Some(spec)
        );
        let mut old = retry;
        old.job_id = "video-job-old".into();
        old.status = "failed".into();
        old.finished_at = Some("2020-01-01T00:00:00Z".parse().unwrap());
        store.save_video_job(&old).unwrap();
        assert_eq!(
            store
                .cleanup_video_jobs("2021-01-01T00:00:00Z".parse().unwrap())
                .unwrap(),
            1
        );
        assert!(store.video_job("video-job-old").unwrap().is_none());
        assert!(store.video_job("video-job-1-retry-1").unwrap().is_some());
    }

    #[test]
    fn active_video_render_is_recovered_after_simulated_service_restart() {
        let temp = tempdir().unwrap();
        let database = temp.path().join("nip.duckdb");
        {
            let mut store = Store::open(&database).unwrap();
            store
                .save_video_job(&VideoJob {
                    job_id: "video-restart-active".into(),
                    operation: "linkzag.segment".into(),
                    status: "running".into(),
                    input_revision: Some(7),
                    progress_millis: 58_000,
                    cancellation_requested: false,
                    resource_estimate: Some(serde_json::json!({"scene_id": "restart-scene"})),
                    output_manifest: None,
                    safe_error_message: None,
                    started_at: Some("2026-11-18T09:00:01Z".parse().unwrap()),
                    finished_at: None,
                    created_at: "2026-11-18T09:00:00Z".parse().unwrap(),
                })
                .unwrap();
        }
        let mut reopened = Store::open(&database).unwrap();
        let recovered = reopened.recover_video_jobs().unwrap();
        let job = recovered
            .into_iter()
            .find(|item| item.job_id == "video-restart-active")
            .unwrap();
        assert_eq!(job.status, "failed");
        assert_eq!(job.progress_millis, 58_000);
        assert_eq!(job.input_revision, Some(7));
        assert_eq!(
            job.safe_error_message.as_deref(),
            Some("job interrupted by service restart")
        );
    }
    #[test]
    fn visual_specs_and_export_manifests_round_trip_with_lineage() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("visual-spec-source").unwrap(),
                    source_display_name: "Visual spec fixture".into(),
                    source_native_id: Some("visual-spec-event".into()),
                    canonical_url: None,
                    title: Some("Policy outlook".into()),
                    content_text: "Rates remain restrictive.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "synthetic".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                "2026-11-18T09:00:00Z".parse().unwrap(),
            )
            .unwrap();
        let now = "2026-11-18T09:01:00Z".parse().unwrap();
        let spec = VideoVisualSpec {
            spec_id: "visual-spec-1".into(),
            revision: 1,
            schema_version: "video-visual-spec-v1".into(),
            project_id: "project-1".into(),
            episode_id: "episode-1".into(),
            scene_id: Some("scene-1".into()),
            shot_id: Some("shot-1".into()),
            template: nip_domain::VideoVisualTemplate::EvidenceCard,
            duration_ms: 12_000,
            width: 1280,
            height: 720,
            fps: 30,
            payload: nip_domain::VideoVisualPayload::EvidenceCard {
                title: "Policy outlook".into(),
                body: "Rates remain restrictive.".into(),
                disclosure: Some("Synthetic fixture".into()),
            },
            sources: vec![VideoVisualSource {
                source_kind: VideoVisualSourceKind::Event,
                source_id: event.event_id.as_str().into(),
                source_revision: None,
                start_offset: Some(0),
                end_offset: Some(25),
                quote: Some("Rates remain restrictive.".into()),
            }],
            deterministic: true,
            created_at: now,
        };
        store.save_video_visual_spec(&spec).unwrap();
        let loaded = store
            .video_visual_spec("visual-spec-1", 1)
            .unwrap()
            .unwrap();
        assert_eq!(loaded, spec);
        assert!(matches!(
            store.save_video_visual_spec(&spec),
            Err(StoreError::InvalidVideoRecord)
        ));
        let manifest = VideoExportManifest {
            manifest_id: "manifest-1".into(),
            schema_version: "video-export-manifest-v1".into(),
            project_id: "project-1".into(),
            project_revision: 1,
            episode_id: Some("episode-1".into()),
            storyboard_id: Some("storyboard-1".into()),
            export_kind: nip_domain::VideoExportKind::LinkZagScene,
            deterministic: true,
            visual_spec_ids: vec!["visual-spec-1".into()],
            asset_ids: vec!["asset-1".into()],
            files: vec![VideoExportFile {
                relative_path: "segments/scene-1/segment.json".into(),
                format: "json".into(),
                content_hash: Some("sha256:fixture".into()),
                byte_size: Some(512),
                mime_type: Some("application/json".into()),
                width: None,
                height: None,
                duration_ms: None,
            }],
            evidence: vec![VideoEvidenceRef {
                evidence_kind: "event".into(),
                evidence_id: event.event_id.as_str().into(),
                start_offset: None,
                end_offset: None,
                quote: None,
            }],
            content_hash: Some("sha256:manifest".into()),
            created_at: now,
        };
        store.save_video_export_manifest(&manifest).unwrap();
        let loaded_manifest = store.video_export_manifest("manifest-1").unwrap().unwrap();
        assert_eq!(loaded_manifest, manifest);
        assert_eq!(store.video_visual_specs(10).unwrap().len(), 1);
        assert_eq!(store.video_export_manifests(10).unwrap().len(), 1);
    }

    #[test]
    fn video_qa_reports_and_timeline_edl_round_trip_with_revision_guards() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now = "2026-11-18T09:01:00Z".parse().unwrap();
        let project = VideoProject {
            project_id: "qa-project".into(),
            revision: 1,
            title: "Synthetic QA fixture".into(),
            language: "en".into(),
            target_platform: "internal_review".into(),
            target_duration_ms: Some(30_000),
            audience: Some("test".into()),
            style_profile: Some("evidence_first".into()),
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        };
        store.save_video_project(&project).unwrap();
        let episode = VideoEpisode {
            episode_id: "qa-episode".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            title: Some("Synthetic QA fixture episode".into()),
            as_of: None,
            disclosure: Some("Fixture only".into()),
            status: VideoEpisodeStatus::Draft,
            thesis_id: None,
            transcript_id: None,
            transcript_hash: None,
            origin: VideoEpisodeOrigin::default(),
            created_at: now,
            updated_at: now,
        };
        store.save_video_episode(&episode).unwrap();
        let narrative = VideoNarrative {
            narrative_id: "qa-narrative".into(),
            episode_id: episode.episode_id.clone(),
            revision: 1,
            summary: Some("Evidence-first test narrative".into()),
            thesis: None,
            analysis_mode: VideoAnalysisMode::DeterministicCandidate,
            review_status: VideoReviewStatus::Candidate,
            derivation_run_id: None,
            thesis_id: None,
            thesis_basis: None,
            as_of: None,
            backtest_ids: Vec::new(),
            transcript_hash: None,
            created_at: now,
            updated_at: now,
        };
        store.save_video_narrative(&narrative).unwrap();
        assert_eq!(
            store.video_narrative("qa-narrative").unwrap(),
            Some(narrative.clone())
        );
        assert_eq!(
            store.video_narratives("qa-episode", 10).unwrap(),
            vec![narrative.clone()]
        );
        store
            .save_video_storyboard(&VideoStoryboard {
                storyboard_id: "qa-storyboard".into(),
                narrative_id: "qa-narrative".into(),
                revision: 1,
                schema_version: "video-storyboard-v1".into(),
                review_status: VideoReviewStatus::Draft,
                thesis_id: None,
                backtest_refs: Vec::new(),
                source_transcript_hash: None,
                created_at: now,
                updated_at: now,
            })
            .unwrap();
        store
            .save_video_scene(&VideoScene {
                scene_id: "qa-scene".into(),
                storyboard_id: "qa-storyboard".into(),
                revision: 1,
                ordinal: 0,
                purpose: "Fixture scene".into(),
                narration_text: None,
                visual_intent: Some("evidence_card".into()),
                duration_ms: Some(10_000),
                created_at: now,
                updated_at: now,
            })
            .unwrap();
        store
            .save_video_shot(&VideoShot {
                shot_id: "qa-shot".into(),
                scene_id: "qa-scene".into(),
                revision: 1,
                ordinal: 0,
                shot_type: "evidence_card".into(),
                duration_ms: 10_000,
                camera_motion: Some("static".into()),
                visual_prompt: None,
                status: VideoShotStatus::Ready,
                created_at: now,
                updated_at: now,
            })
            .unwrap();

        let report = VideoQaReport {
            report_id: "qa-report-1".into(),
            project_id: project.project_id.clone(),
            input_revision: 1,
            status: VideoQaStatus::Warning,
            findings: vec![VideoQaFinding {
                code: "missing_media".into(),
                severity: VideoQaSeverity::Advisory,
                message: "A fixture asset has not been selected yet.".into(),
                subject_id: Some("qa-shot".into()),
                evidence: vec![],
            }],
            created_at: now,
        };
        store.save_video_qa_report(&report).unwrap();
        assert_eq!(
            store.video_qa_report("qa-report-1").unwrap(),
            Some(report.clone())
        );
        assert_eq!(
            store.video_qa_reports("qa-project", 10).unwrap(),
            vec![report.clone()]
        );

        let invalid_report = VideoQaReport {
            report_id: "qa-report-invalid".into(),
            status: VideoQaStatus::Passed,
            ..report.clone()
        };
        assert!(matches!(
            store.save_video_qa_report(&invalid_report),
            Err(StoreError::InvalidVideoRecord)
        ));

        let timeline = VideoTimeline {
            timeline_id: "timeline-1".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            input_revision: 1,
            export_revision: 1,
            clips: vec![nip_domain::VideoTimelineClip {
                shot_id: "qa-shot".into(),
                shot_revision: 1,
                asset_id: None,
                asset_revision: None,
                start_ms: 0,
                duration_ms: 10_000,
                evidence: vec![],
            }],
            total_duration_ms: 10_000,
            deterministic: true,
            created_at: now,
        };
        store.save_video_timeline(&timeline).unwrap();
        assert_eq!(
            store.video_timeline("timeline-1", 1).unwrap(),
            Some(timeline.clone())
        );
        assert_eq!(
            store.video_timelines("qa-project", 10).unwrap(),
            vec![timeline.clone()]
        );

        let other_project = VideoProject {
            project_id: "other-project".into(),
            ..project.clone()
        };
        store.save_video_project(&other_project).unwrap();
        let other_episode = VideoEpisode {
            episode_id: "other-episode".into(),
            project_id: other_project.project_id.clone(),
            created_at: now,
            updated_at: now,
            ..episode.clone()
        };
        store.save_video_episode(&other_episode).unwrap();
        let repointed_episode = VideoEpisode {
            revision: 2,
            project_id: other_project.project_id.clone(),
            ..episode.clone()
        };
        assert!(matches!(
            store.save_video_episode(&repointed_episode),
            Err(StoreError::InvalidVideoRecord)
        ));
        let repointed_narrative = VideoNarrative {
            revision: 2,
            episode_id: other_episode.episode_id.clone(),
            ..narrative.clone()
        };
        assert!(matches!(
            store.save_video_narrative(&repointed_narrative),
            Err(StoreError::InvalidVideoRecord)
        ));
        let other_narrative = VideoNarrative {
            narrative_id: "other-narrative".into(),
            episode_id: other_episode.episode_id.clone(),
            created_at: now,
            updated_at: now,
            ..narrative.clone()
        };
        store.save_video_narrative(&other_narrative).unwrap();
        store
            .save_video_storyboard(&VideoStoryboard {
                storyboard_id: "other-storyboard".into(),
                narrative_id: other_narrative.narrative_id,
                revision: 1,
                schema_version: "video-storyboard-v1".into(),
                review_status: VideoReviewStatus::Draft,
                thesis_id: None,
                backtest_refs: Vec::new(),
                source_transcript_hash: None,
                created_at: now,
                updated_at: now,
            })
            .unwrap();
        store
            .save_video_scene(&VideoScene {
                scene_id: "other-scene".into(),
                storyboard_id: "other-storyboard".into(),
                revision: 1,
                ordinal: 0,
                purpose: "Other project scene".into(),
                narration_text: None,
                visual_intent: None,
                duration_ms: Some(10_000),
                created_at: now,
                updated_at: now,
            })
            .unwrap();
        store
            .save_video_shot(&VideoShot {
                shot_id: "other-shot".into(),
                scene_id: "other-scene".into(),
                revision: 1,
                ordinal: 0,
                shot_type: "evidence_card".into(),
                duration_ms: 10_000,
                camera_motion: None,
                visual_prompt: None,
                status: VideoShotStatus::Ready,
                created_at: now,
                updated_at: now,
            })
            .unwrap();
        let cross_project_timeline = VideoTimeline {
            timeline_id: "cross-project-timeline".into(),
            clips: vec![nip_domain::VideoTimelineClip {
                shot_id: "other-shot".into(),
                shot_revision: 1,
                asset_id: None,
                asset_revision: None,
                start_ms: 0,
                duration_ms: 10_000,
                evidence: vec![],
            }],
            ..timeline.clone()
        };
        assert!(matches!(
            store.save_video_timeline(&cross_project_timeline),
            Err(StoreError::InvalidVideoRecord)
        ));
        assert!(matches!(
            store.save_video_timeline(&timeline),
            Err(StoreError::InvalidVideoRecord)
        ));
        let invalid_timeline = VideoTimeline {
            revision: 2,
            total_duration_ms: 9_999,
            ..timeline
        };
        assert!(matches!(
            store.save_video_timeline(&invalid_timeline),
            Err(StoreError::InvalidVideoRecord)
        ));
    }

    /// F7-5 (final e2e 2026-11-26): the F4 thesis flow saves narratives with
    /// `analysis_mode = thesis_backtest`, but the 0011 CHECK on
    /// video_narratives allowed only the four pre-thesis modes, so the
    /// save failed. Migration 0020 widens the CHECK (and the
    /// review_status CHECKs) to match the Rust enums; this test pins it,
    /// including an `in_review` storyboard (also missing from 0011).
    #[test]
    fn thesis_backtest_narrative_and_in_review_storyboard_save() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        let now = "2026-11-18T09:01:00Z".parse().unwrap();
        let project = VideoProject {
            project_id: "f7-5-project".into(),
            revision: 1,
            title: "F7-5 fixture".into(),
            language: "en".into(),
            target_platform: "internal_review".into(),
            target_duration_ms: Some(30_000),
            audience: None,
            style_profile: None,
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        };
        store.save_video_project(&project).unwrap();
        let episode = VideoEpisode {
            episode_id: "f7-5-episode".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            title: Some("F7-5 episode".into()),
            as_of: None,
            disclosure: None,
            status: VideoEpisodeStatus::Draft,
            thesis_id: Some("thesis-1".into()),
            transcript_id: Some("thesis-1".into()),
            transcript_hash: Some("deadbeef".into()),
            origin: VideoEpisodeOrigin::Thesis,
            created_at: now,
            updated_at: now,
        };
        store.save_video_episode(&episode).unwrap();
        let narrative = VideoNarrative {
            narrative_id: "f7-5-narrative".into(),
            episode_id: episode.episode_id.clone(),
            revision: 1,
            summary: Some("Thesis-led fixture".into()),
            thesis: Some("Long on the thesis".into()),
            analysis_mode: VideoAnalysisMode::ThesisBacktest,
            review_status: VideoReviewStatus::Draft,
            derivation_run_id: None,
            thesis_id: Some("thesis-1".into()),
            thesis_basis: Some(ThesisBasis::LlmVerifiedOnly),
            as_of: None,
            backtest_ids: Vec::new(),
            transcript_hash: Some("deadbeef".into()),
            created_at: now,
            updated_at: now,
        };
        store.save_video_narrative(&narrative).unwrap();
        assert_eq!(
            store.video_narrative("f7-5-narrative").unwrap(),
            Some(narrative.clone())
        );
        store
            .save_video_storyboard(&VideoStoryboard {
                storyboard_id: "f7-5-storyboard".into(),
                narrative_id: narrative.narrative_id.clone(),
                revision: 1,
                schema_version: "video-storyboard-v1".into(),
                review_status: VideoReviewStatus::InReview,
                thesis_id: Some("thesis-1".into()),
                backtest_refs: Vec::new(),
                source_transcript_hash: Some("deadbeef".into()),
                created_at: now,
                updated_at: now,
            })
            .unwrap();
        // The saves above are the assertions: before migration 0020 the
        // narrative save failed the analysis_mode CHECK and the storyboard
        // save failed the review_status CHECK.
    }

    #[test]
    fn video_asset_lineage_round_trips_idempotently_and_rejects_cycles() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now = "2026-11-18T09:01:00Z".parse().unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("lineage-source").unwrap(),
                    source_display_name: "Lineage fixture".into(),
                    source_native_id: Some("retained-event".into()),
                    canonical_url: None,
                    title: Some("Retained fixture".into()),
                    content_text: "Synthetic retained source for asset lineage.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "User-owned synthetic fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                now,
            )
            .unwrap();
        let asset = |asset_id: &str| VideoAsset {
            asset_id: asset_id.into(),
            revision: 1,
            asset_kind: "fixture".into(),
            relative_path: None,
            mime_type: Some("video/mp4".into()),
            content_hash: Some("sha256:fixture".into()),
            width: Some(1280),
            height: Some(720),
            duration_ms: Some(1_000),
            provider: "test".into(),
            workflow_id: None,
            model: None,
            reproducibility: "fixture".into(),
            capability_state: "ready".into(),
            license_state: "fixture_only".into(),
            job_id: None,
            created_at: now,
        };
        store.save_video_asset(&asset("source-asset")).unwrap();
        store.save_video_asset(&asset("derived-asset")).unwrap();
        let lineage = VideoAssetLineage {
            asset_id: "derived-asset".into(),
            asset_revision: 1,
            upstream_kind: VideoAssetUpstreamKind::Asset,
            upstream_id: "source-asset".into(),
            upstream_revision: Some(1),
            relationship: "derived_from".into(),
            input_hash: Some("sha256:source-fixture".into()),
            created_at: now,
        };
        store.save_video_asset_lineage(&lineage).unwrap();
        store.save_video_asset_lineage(&lineage).unwrap();
        assert_eq!(
            store.video_asset_lineage("derived-asset", 1).unwrap(),
            vec![lineage.clone()]
        );
        assert!(store
            .video_asset_lineage("derived-asset", 2)
            .unwrap()
            .is_empty());

        let event_lineage = VideoAssetLineage {
            upstream_kind: VideoAssetUpstreamKind::Event,
            upstream_id: event.event_id.as_str().into(),
            upstream_revision: None,
            relationship: "source_evidence".into(),
            input_hash: None,
            ..lineage.clone()
        };
        store.save_video_asset_lineage(&event_lineage).unwrap();
        assert_eq!(
            store.video_asset_lineage("derived-asset", 1).unwrap(),
            vec![lineage.clone(), event_lineage.clone()]
        );
        let missing_event = VideoAssetLineage {
            upstream_id: "event-not-in-nip".into(),
            relationship: "unverified_source".into(),
            ..event_lineage
        };
        assert!(matches!(
            store.save_video_asset_lineage(&missing_event),
            Err(StoreError::InvalidVideoEvidence)
        ));

        let missing_source = VideoAssetLineage {
            upstream_id: "missing-asset".into(),
            relationship: "derived_from_missing".into(),
            ..lineage.clone()
        };
        assert!(matches!(
            store.save_video_asset_lineage(&missing_source),
            Err(StoreError::InvalidVideoRecord)
        ));

        let cycle = VideoAssetLineage {
            asset_id: "source-asset".into(),
            upstream_id: "derived-asset".into(),
            relationship: "cycle".into(),
            ..lineage
        };
        assert!(matches!(
            store.save_video_asset_lineage(&cycle),
            Err(StoreError::InvalidVideoRecord)
        ));

        let atomic_asset = asset("atomic-asset");
        let atomic_lineage = VideoAssetLineage {
            asset_id: atomic_asset.asset_id.clone(),
            asset_revision: atomic_asset.revision,
            upstream_kind: VideoAssetUpstreamKind::Asset,
            upstream_id: "source-asset".into(),
            upstream_revision: Some(1),
            relationship: "derived_from".into(),
            input_hash: None,
            created_at: now,
        };
        store
            .save_video_asset_with_lineage(&atomic_asset, std::slice::from_ref(&atomic_lineage))
            .unwrap();
        assert_eq!(
            store.video_asset_lineage("atomic-asset", 1).unwrap(),
            vec![atomic_lineage.clone()]
        );

        let rejected_asset = asset("rejected-atomic-asset");
        let invalid_lineage = VideoAssetLineage {
            asset_id: rejected_asset.asset_id.clone(),
            upstream_id: "missing-asset".into(),
            ..atomic_lineage
        };
        assert!(matches!(
            store.save_video_asset_with_lineage(&rejected_asset, &[invalid_lineage]),
            Err(StoreError::InvalidVideoRecord)
        ));
        assert!(!store
            .video_assets(50)
            .unwrap()
            .iter()
            .any(|item| item.asset_id == "rejected-atomic-asset"));
    }

    #[test]
    fn export_commit_materializes_typed_lineage_and_rolls_back_invalid_refs() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now = "2026-11-18T09:01:00Z".parse().unwrap();
        let npr_event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("export-npr-source").unwrap(),
                    source_display_name: "NPR export-lineage fixture".into(),
                    source_native_id: Some("npr-export-1".into()),
                    canonical_url: None,
                    title: Some("NPR source".into()),
                    content_text: "The board accepted the resignation.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "Synthetic test fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                now,
            )
            .unwrap();
        let nvidia_event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("export-nvidia-source").unwrap(),
                    source_display_name: "NVIDIA export-lineage fixture".into(),
                    source_native_id: Some("nvidia-export-1".into()),
                    canonical_url: None,
                    title: Some("NVIDIA source".into()),
                    content_text: "Quarter revenue rose.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "Synthetic test fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: None,
                    review_status: None,
                },
                now,
            )
            .unwrap();
        let quote = "Quarter revenue rose.";
        store
            .store_claim(&nip_domain::ClaimRecord {
                claim_id: "claim-export-lineage".into(),
                claim_text: quote.into(),
                speaker_or_author: None,
                confidence_millis: 900,
                extraction_run_id: "run-export-lineage".into(),
                provider: "test".into(),
                model: "test".into(),
                prompt_version: "test".into(),
                provider_kind: None,
                provider_profile_id: None,
                reasoning_effort: None,
                extracted_at: now,
                extraction_tier: None,
                review_status: None,
                evidence: vec![nip_domain::ClaimEvidence {
                    event_id: nvidia_event.event_id.clone(),
                    quote: Some(quote.into()),
                    start_offset: Some(0),
                    end_offset: Some(quote.chars().count() as u32),
                }],
            })
            .unwrap();

        let make_asset = |asset_id: &str,
                          content_hash: &str,
                          license_state: &str,
                          job_id: Option<&str>| VideoAsset {
            asset_id: asset_id.into(),
            revision: 1,
            asset_kind: "commentary_video".into(),
            relative_path: Some(format!("video/{asset_id}.mp4")),
            mime_type: Some("video/mp4".into()),
            content_hash: Some(content_hash.into()),
            width: Some(1280),
            height: Some(720),
            duration_ms: Some(52_600),
            provider: "fina-export-test".into(),
            workflow_id: Some("fina-export-test-v1".into()),
            model: None,
            reproducibility: "deterministic".into(),
            capability_state: "ready".into(),
            license_state: license_state.into(),
            job_id: job_id.map(str::to_owned),
            created_at: now,
        };
        let source_asset = make_asset("source-visual-asset", "sha256:source", "fixture_only", None);
        store.save_video_asset(&source_asset).unwrap();

        let make_manifest =
            |manifest_id: &str,
             output_id: &str,
             output_hash: &str,
             lineage_refs: Vec<nip_domain::VideoExportLineageRefV1>| {
                nip_domain::VideoExportManifestV1 {
                    manifest_ref: nip_domain::VideoExportRef {
                        id: manifest_id.into(),
                        revision: 1,
                    },
                    state: "succeeded".into(),
                    project_ref: nip_domain::VideoExportRef {
                        id: "project-export-test".into(),
                        revision: 1,
                    },
                    episode_ref: nip_domain::VideoExportRef {
                        id: "episode-export-test".into(),
                        revision: 1,
                    },
                    timeline_ref: nip_domain::VideoExportRef {
                        id: "timeline-export-test".into(),
                        revision: 1,
                    },
                    timeline_hash: "sha256:timeline".into(),
                    qa_report_ref: nip_domain::VideoExportRef {
                        id: "qa-export-test".into(),
                        revision: 1,
                    },
                    qa_input_fingerprint: "sha256:qa-input".into(),
                    export_profile_ref: nip_domain::VideoExportRef {
                        id: "mp4-h264-720p30-preview-v1".into(),
                        revision: 1,
                    },
                    input_fingerprint: "sha256:export-input".into(),
                    output_asset_ref: nip_domain::VideoExportRef {
                        id: output_id.into(),
                        revision: 1,
                    },
                    output_sha256: output_hash.into(),
                    probe: nip_domain::VideoExportProbeV1 {
                        container: "mp4".into(),
                        video_codec: "h264".into(),
                        audio_codec: Some("aac".into()),
                        width: 1280,
                        height: 720,
                        frame_rate_num: 30,
                        frame_rate_den: 1,
                        duration_ms: 52_600,
                        byte_size: 128,
                        has_audio: true,
                        has_captions: false,
                    },
                    files: vec![nip_domain::VideoExportManifestFileV1 {
                        kind: "master".into(),
                        asset_ref: nip_domain::VideoExportRef {
                            id: output_id.into(),
                            revision: 1,
                        },
                        sha256: output_hash.into(),
                    }],
                    toolchain: nip_domain::VideoExportToolchainV1 {
                        ffmpeg_version: "ffmpeg-test".into(),
                        ffprobe_version: "ffprobe-test".into(),
                        compiler_version: "fina-video-export-producer-test".into(),
                    },
                    deterministic: true,
                    preview_only: true,
                    lineage_refs,
                    created_at: now,
                }
            };
        let make_job = |job_id: &str, status: &str, progress_millis: u32| VideoJob {
            job_id: job_id.into(),
            operation: "video.export.ffmpeg".into(),
            status: status.into(),
            input_revision: Some(1),
            progress_millis,
            cancellation_requested: false,
            resource_estimate: None,
            output_manifest: None,
            safe_error_message: None,
            started_at: None,
            finished_at: None,
            created_at: now,
        };

        let refs = vec![
            nip_domain::VideoExportLineageRefV1 {
                kind: "asset".into(),
                id: source_asset.asset_id.clone(),
                revision: Some(1),
            },
            nip_domain::VideoExportLineageRefV1 {
                kind: "event".into(),
                id: npr_event.event_id.as_str().into(),
                revision: None,
            },
            nip_domain::VideoExportLineageRefV1 {
                kind: "event".into(),
                id: nvidia_event.event_id.as_str().into(),
                revision: None,
            },
            nip_domain::VideoExportLineageRefV1 {
                kind: "claim".into(),
                id: "claim-export-lineage".into(),
                revision: None,
            },
            nip_domain::VideoExportLineageRefV1 {
                kind: "audio_cue".into(),
                id: "cue-export-test".into(),
                revision: Some(1),
            },
            nip_domain::VideoExportLineageRefV1 {
                kind: "timeline".into(),
                id: "timeline-export-test".into(),
                revision: Some(1),
            },
        ];
        let queued_job = make_job("job-export-valid", "queued", 0);
        store
            .create_video_export_job("request-export-valid", "sha256:request-valid", &queued_job)
            .unwrap();
        let finished_job = VideoJob {
            status: "succeeded".into(),
            progress_millis: 100_000,
            started_at: Some(now),
            finished_at: Some(now),
            ..queued_job.clone()
        };
        let output_asset = make_asset(
            "export-output-valid",
            "sha256:output-valid",
            "internal_review_only",
            Some("job-export-valid"),
        );
        let manifest = make_manifest(
            "manifest-export-valid",
            &output_asset.asset_id,
            "sha256:output-valid",
            refs.clone(),
        );
        store
            .commit_video_export(&manifest, &output_asset, &finished_job)
            .unwrap();

        let lineage = store
            .video_asset_lineage(&output_asset.asset_id, output_asset.revision)
            .unwrap();
        assert_eq!(lineage.len(), 4);
        for event_id in [npr_event.event_id.as_str(), nvidia_event.event_id.as_str()] {
            assert!(lineage.iter().any(|edge| {
                edge.upstream_kind == VideoAssetUpstreamKind::Event
                    && edge.upstream_id == event_id
                    && edge.upstream_revision.is_none()
                    && edge.relationship == "produced_from_edl_export"
                    && edge.input_hash.is_none()
            }));
        }
        assert!(lineage.iter().any(|edge| {
            edge.upstream_kind == VideoAssetUpstreamKind::Claim
                && edge.upstream_id == "claim-export-lineage"
        }));
        assert!(lineage.iter().any(|edge| {
            edge.upstream_kind == VideoAssetUpstreamKind::Asset
                && edge.upstream_id == source_asset.asset_id
                && edge.upstream_revision == Some(1)
        }));
        let persisted_manifest = store
            .video_export_manifest_v1("manifest-export-valid")
            .unwrap()
            .unwrap();
        assert_eq!(persisted_manifest.lineage_refs, refs);
        assert_eq!(
            store.video_job("job-export-valid").unwrap().unwrap().status,
            "succeeded"
        );

        let invalid_queued_job = make_job("job-export-invalid", "queued", 0);
        store
            .create_video_export_job(
                "request-export-invalid",
                "sha256:request-invalid",
                &invalid_queued_job,
            )
            .unwrap();
        let invalid_finished_job = VideoJob {
            status: "succeeded".into(),
            progress_millis: 100_000,
            started_at: Some(now),
            finished_at: Some(now),
            ..invalid_queued_job.clone()
        };
        let invalid_output_asset = make_asset(
            "export-output-invalid",
            "sha256:output-invalid",
            "internal_review_only",
            Some("job-export-invalid"),
        );
        let invalid_manifest = make_manifest(
            "manifest-export-invalid",
            &invalid_output_asset.asset_id,
            "sha256:output-invalid",
            vec![
                nip_domain::VideoExportLineageRefV1 {
                    kind: "asset".into(),
                    id: source_asset.asset_id,
                    revision: Some(1),
                },
                nip_domain::VideoExportLineageRefV1 {
                    kind: "event".into(),
                    id: "event-not-in-nip".into(),
                    revision: None,
                },
            ],
        );
        assert!(matches!(
            store.commit_video_export(
                &invalid_manifest,
                &invalid_output_asset,
                &invalid_finished_job
            ),
            Err(StoreError::InvalidVideoEvidence)
        ));
        assert!(!store
            .video_assets(500)
            .unwrap()
            .iter()
            .any(|asset| asset.asset_id == "export-output-invalid"));
        assert!(store
            .video_asset_lineage("export-output-invalid", 1)
            .unwrap()
            .is_empty());
        assert!(store
            .video_export_manifest_v1("manifest-export-invalid")
            .unwrap()
            .is_none());
        assert_eq!(
            store
                .video_job("job-export-invalid")
                .unwrap()
                .unwrap()
                .status,
            "queued"
        );
    }

    fn f2_thesis(now: DateTime<Utc>, basis: ThesisBasis, status: ThesisStatus) -> ThesisRecord {
        ThesisRecord {
            thesis_id: "thesis-nvda-long".into(),
            title: "NVDA long 1-3 days on verified earnings strength".into(),
            entity_symbol: Some("NVDA".into()),
            direction: ThesisDirection::Long,
            horizon: Some("1-3 days".into()),
            as_of: "2026-11-24T16:00:00Z".parse().unwrap(),
            thesis_basis: basis,
            confidence_millis: Some(720),
            reason: Some("Three llm_verified claims agree; sentiment z=3.42.".into()),
            status,
            invalidation_condition: Some("NVDA closes below the pre-earnings low.".into()),
            what_would_change_mind: Some("A second source contradicting the beat.".into()),
            claim_ids: vec!["claim-1".into()],
            rejected_claims: vec![RejectedClaimRef {
                claim_id: "claim-rejected".into(),
                reason: "Span does not support the claim.".into(),
            }],
            created_at: now,
            updated_at: now,
        }
    }

    fn f2_backtest(now: DateTime<Utc>) -> BacktestEvidenceRecord {
        BacktestEvidenceRecord {
            backtest_id: "backtest-nvda-ablation".into(),
            thesis_id: "thesis-nvda-long".into(),
            run_id_a: "run-a-ta-macro".into(),
            run_id_b: "run-b-ta-macro-narr".into(),
            config_fingerprint: Some("cfg-fingerprint-1".into()),
            metrics_a: BacktestMetrics {
                ic: Some(0.02),
                icir: Some(0.4),
                sharpe: Some(0.9),
                total_return: Some(0.05),
                max_drawdown: Some(-0.08),
                feature_importances: BTreeMap::from([("ta_rsi".into(), 0.4)]),
            },
            metrics_b: BacktestMetrics {
                ic: Some(0.05),
                icir: Some(0.9),
                sharpe: Some(1.7),
                total_return: Some(0.09),
                max_drawdown: Some(-0.06),
                feature_importances: BTreeMap::from([
                    ("ta_rsi".into(), 0.3),
                    ("narr_sentiment_z".into(), 0.5),
                ]),
            },
            delta: BacktestDelta {
                ic: Some(0.03),
                icir: Some(0.5),
                sharpe: Some(0.8),
                total_return: Some(0.04),
                max_drawdown: Some(0.02),
            },
            verdict: BacktestVerdict::Supported,
            could_not_run_reason: None,
            recorded_at: now,
            source: "fina-builder:tac-qlib-rd".into(),
        }
    }

    #[test]
    fn f2_migration_applies_on_fresh_store_at_latest_schema() {
        let temp = tempdir().unwrap();
        let store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        assert!(store.has_table("nip_theses").unwrap());
        assert!(store.has_table("nip_transcripts").unwrap());
        assert!(store.has_table("nip_backtest_evidence").unwrap());
        assert!(store.has_table("nip_events").unwrap());
        assert!(store.has_table("nip_claims").unwrap());
    }

    #[test]
    fn f2_imported_event_and_claim_carry_mirrored_tiers() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let event = store
            .import_local_event(
                &LocalEventImport {
                    source_id: SourceId::new("fina-scraper").unwrap(),
                    source_display_name: "Alpaca news".into(),
                    source_native_id: Some("item-nvda-1".into()),
                    canonical_url: Some("https://fixture.test/nvda-1".into()),
                    title: Some("NVDA beats".into()),
                    content_text: "NVIDIA reported revenue above expectations.".into(),
                    published_at: None,
                    source_updated_at: None,
                    rights_statement: "User-owned synthetic fixture".into(),
                    user_confirmed_rights: true,
                    extraction_tier: Some(ExtractionTier::Tier2Llm),
                    review_status: Some(ClaimReviewStatus::LlmVerified),
                },
                "2026-11-24T16:00:00Z".parse().unwrap(),
            )
            .unwrap();
        assert_eq!(event.extraction_tier, Some(ExtractionTier::Tier2Llm));
        assert_eq!(event.review_status, Some(ClaimReviewStatus::LlmVerified));
        assert_eq!(
            store.event(event.event_id.as_str()).unwrap().unwrap(),
            event
        );

        let claim = ClaimRecord {
            claim_id: "claim-1".into(),
            claim_text: "NVIDIA revenue beat expectations.".into(),
            speaker_or_author: None,
            confidence_millis: 900,
            extraction_run_id: "run-tier2".into(),
            provider: "fina-scraper".into(),
            model: "llm:fixture".into(),
            prompt_version: "p1".into(),
            provider_kind: None,
            provider_profile_id: None,
            reasoning_effort: None,
            extracted_at: "2026-11-24T16:00:00Z".parse().unwrap(),
            extraction_tier: Some(ExtractionTier::Tier2Llm),
            review_status: Some(ClaimReviewStatus::LlmCorrected),
            evidence: vec![ClaimEvidence {
                event_id: event.event_id.clone(),
                quote: Some("NVIDIA reported revenue above expectations.".into()),
                start_offset: Some(0),
                end_offset: Some(45),
            }],
        };
        store.store_claim(&claim).unwrap();
        let stored = store
            .claims()
            .unwrap()
            .into_iter()
            .find(|stored| stored.claim_id == "claim-1")
            .unwrap();
        assert_eq!(stored.extraction_tier, Some(ExtractionTier::Tier2Llm));
        assert_eq!(stored.review_status, Some(ClaimReviewStatus::LlmCorrected));
    }

    #[test]
    fn f2_thesis_transcript_backtest_round_trip_with_provisional_gate() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-11-24T16:00:00Z".parse().unwrap();

        // A provisional thesis can be listed, but can never advance.
        let provisional = f2_thesis(now, ThesisBasis::ProvisionalFastGlance, ThesisStatus::Draft);
        store.save_thesis(&provisional).unwrap();
        assert_eq!(
            store.thesis("thesis-nvda-long").unwrap().unwrap(),
            provisional
        );
        let mut advanced = provisional.clone();
        advanced.status = ThesisStatus::Backtested;
        assert!(matches!(
            store.save_thesis(&advanced),
            Err(StoreError::ProvisionalThesisCannotAdvance)
        ));
        // And no transcript exists for a provisional thesis.
        let transcript = TranscriptRecord {
            transcript_id: "transcript-1".into(),
            thesis_id: "thesis-nvda-long".into(),
            transcript_hash: "hash-1".into(),
            summary: Some("NVDA long, verified.".into()),
            beats: vec![TranscriptBeat {
                ordinal: 1,
                title: "Hook".into(),
                script: "NVDA beat expectations.".into(),
                evidence_refs: vec![TranscriptEvidenceRef {
                    kind: "claim".into(),
                    claim_id: Some("claim-1".into()),
                    item_id: None,
                    backtest_id: None,
                    run_id: None,
                    evidence_span: None,
                }],
            }],
            fina_import_path: None,
            created_at: now,
        };
        assert!(matches!(
            store.save_transcript(&transcript),
            Err(StoreError::InvalidTranscriptRecord)
        ));

        // The same thesis on a verified basis advances and gains a
        // transcript and a backtest record.
        let mut verified = provisional.clone();
        verified.thesis_id = "thesis-nvda-long-verified".into();
        verified.thesis_basis = ThesisBasis::LlmVerifiedOnly;
        verified.status = ThesisStatus::Backtested;
        store.save_thesis(&verified).unwrap();
        let mut backtest = f2_backtest(now);
        backtest.thesis_id = verified.thesis_id.clone();
        store.save_backtest_evidence(&backtest).unwrap();
        assert_eq!(
            store
                .backtest_evidence("backtest-nvda-ablation")
                .unwrap()
                .unwrap(),
            backtest
        );
        assert_eq!(
            store
                .backtest_evidence_for_thesis(&verified.thesis_id)
                .unwrap(),
            vec![backtest.clone()]
        );
        let mut verified_transcript = transcript.clone();
        verified_transcript.thesis_id = verified.thesis_id.clone();
        store.save_transcript(&verified_transcript).unwrap();
        assert_eq!(
            store.transcript("transcript-1").unwrap().unwrap(),
            verified_transcript
        );
        assert_eq!(
            store.transcripts_for_thesis(&verified.thesis_id).unwrap(),
            vec![verified_transcript]
        );

        // Backtest validation: identical run ids and a missing reason for
        // could_not_run are both rejected, and nothing is ingested.
        let mut same_runs = backtest.clone();
        same_runs.backtest_id = "backtest-same-runs".into();
        same_runs.run_id_b = same_runs.run_id_a.clone();
        assert!(matches!(
            store.save_backtest_evidence(&same_runs),
            Err(StoreError::InvalidBacktestEvidence)
        ));
        let mut no_reason = backtest.clone();
        no_reason.backtest_id = "backtest-no-reason".into();
        no_reason.verdict = BacktestVerdict::CouldNotRun;
        no_reason.could_not_run_reason = None;
        assert!(matches!(
            store.save_backtest_evidence(&no_reason),
            Err(StoreError::InvalidBacktestEvidence)
        ));
        assert!(store
            .backtest_evidence("backtest-same-runs")
            .unwrap()
            .is_none());
        assert!(store
            .backtest_evidence("backtest-no-reason")
            .unwrap()
            .is_none());

        // Theses list newest as_of first.
        assert_eq!(
            store
                .theses()
                .unwrap()
                .iter()
                .map(|thesis| thesis.thesis_id.as_str())
                .collect::<Vec<_>>(),
            vec!["thesis-nvda-long", "thesis-nvda-long-verified"]
        );
    }

    #[test]
    fn f2_video_evidence_accepts_backtest_and_thesis_refs_and_rejects_unknown_kinds() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-11-24T16:00:00Z".parse().unwrap();
        let mut thesis = f2_thesis(now, ThesisBasis::LlmVerifiedOnly, ThesisStatus::Backtested);
        thesis.thesis_id = "thesis-video".into();
        store.save_thesis(&thesis).unwrap();
        let mut backtest = f2_backtest(now);
        backtest.thesis_id = thesis.thesis_id.clone();
        store.save_backtest_evidence(&backtest).unwrap();

        let project = VideoProject {
            project_id: "project-f2".into(),
            revision: 1,
            title: "F2 fixture".into(),
            language: "en".into(),
            target_platform: "youtube".into(),
            target_duration_ms: None,
            audience: None,
            style_profile: None,
            status: VideoProjectStatus::Draft,
            created_at: now,
            updated_at: now,
        };
        store.save_video_project(&project).unwrap();
        let episode = VideoEpisode {
            episode_id: "episode-f2".into(),
            project_id: project.project_id.clone(),
            revision: 1,
            title: None,
            as_of: Some(now),
            disclosure: None,
            status: VideoEpisodeStatus::Draft,
            thesis_id: Some(thesis.thesis_id.clone()),
            transcript_id: None,
            transcript_hash: None,
            origin: VideoEpisodeOrigin::Thesis,
            created_at: now,
            updated_at: now,
        };
        store.save_video_episode(&episode).unwrap();
        // Episode origin + thesis link round-trip.
        let stored_episode = store.video_episode("episode-f2").unwrap().unwrap();
        assert_eq!(stored_episode.origin, VideoEpisodeOrigin::Thesis);
        assert_eq!(stored_episode.thesis_id.as_deref(), Some("thesis-video"));

        let backtest_ref = VideoEvidenceRef {
            evidence_kind: "backtest".into(),
            evidence_id: backtest.backtest_id.clone(),
            start_offset: None,
            end_offset: None,
            quote: None,
        };
        store
            .link_video_episode_evidence(&episode.episode_id, 1, &backtest_ref)
            .unwrap();
        let thesis_ref = VideoEvidenceRef {
            evidence_kind: "thesis".into(),
            evidence_id: thesis.thesis_id.clone(),
            start_offset: None,
            end_offset: None,
            quote: None,
        };
        store
            .link_video_episode_evidence(&episode.episode_id, 1, &thesis_ref)
            .unwrap();
        assert_eq!(
            store
                .video_episode_evidence(&episode.episode_id, 1)
                .unwrap(),
            vec![backtest_ref, thesis_ref]
        );

        // Unknown kinds, unknown ids, and span-bearing backtest refs are
        // all rejected — and nothing is stored for them.
        for invalid in [
            VideoEvidenceRef {
                evidence_kind: "signal".into(),
                evidence_id: backtest.backtest_id.clone(),
                start_offset: None,
                end_offset: None,
                quote: None,
            },
            VideoEvidenceRef {
                evidence_kind: "backtest".into(),
                evidence_id: "backtest-missing".into(),
                start_offset: None,
                end_offset: None,
                quote: None,
            },
            VideoEvidenceRef {
                evidence_kind: "thesis".into(),
                evidence_id: "thesis-missing".into(),
                start_offset: None,
                end_offset: None,
                quote: None,
            },
            VideoEvidenceRef {
                evidence_kind: "backtest".into(),
                evidence_id: backtest.backtest_id.clone(),
                start_offset: Some(0),
                end_offset: Some(5),
                quote: Some("not a span".into()),
            },
        ] {
            assert!(matches!(
                store.link_video_episode_evidence(&episode.episode_id, 1, &invalid),
                Err(StoreError::InvalidVideoEvidence)
            ));
        }
        assert_eq!(
            store
                .video_episode_evidence(&episode.episode_id, 1)
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn f2_visual_spec_validates_backtest_and_thesis_sources() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-11-24T16:00:00Z".parse().unwrap();
        let thesis = f2_thesis(now, ThesisBasis::LlmVerifiedOnly, ThesisStatus::Backtested);
        store.save_thesis(&thesis).unwrap();
        let backtest = f2_backtest(now);
        store.save_backtest_evidence(&backtest).unwrap();

        let spec = VideoVisualSpec {
            spec_id: "visual-spec-f2".into(),
            revision: 1,
            schema_version: "video-visual-spec-v1".into(),
            project_id: "project-f2".into(),
            episode_id: "episode-f2".into(),
            scene_id: Some("scene-f2".into()),
            shot_id: Some("shot-f2".into()),
            template: nip_domain::VideoVisualTemplate::EvidenceCard,
            duration_ms: 12_000,
            width: 1280,
            height: 720,
            fps: 30,
            payload: nip_domain::VideoVisualPayload::EvidenceCard {
                title: "Ablation A vs B".into(),
                body: "B beat A out-of-sample by +0.8 Sharpe.".into(),
                disclosure: Some("Synthetic fixture".into()),
            },
            sources: vec![
                VideoVisualSource {
                    source_kind: VideoVisualSourceKind::Backtest,
                    source_id: backtest.backtest_id.clone(),
                    source_revision: None,
                    start_offset: None,
                    end_offset: None,
                    quote: None,
                },
                VideoVisualSource {
                    source_kind: VideoVisualSourceKind::Thesis,
                    source_id: thesis.thesis_id.clone(),
                    source_revision: None,
                    start_offset: None,
                    end_offset: None,
                    quote: None,
                },
            ],
            deterministic: true,
            created_at: now,
        };
        store.save_video_visual_spec(&spec).unwrap();
        let loaded = store
            .video_visual_spec("visual-spec-f2", 1)
            .unwrap()
            .unwrap();
        assert_eq!(loaded, spec);

        // Unknown ids and span-bearing backtest refs are rejected, and
        // nothing is stored for them.
        for (spec_id, source) in [
            (
                "visual-spec-f2-bad-backtest",
                VideoVisualSource {
                    source_kind: VideoVisualSourceKind::Backtest,
                    source_id: "backtest-missing".into(),
                    source_revision: None,
                    start_offset: None,
                    end_offset: None,
                    quote: None,
                },
            ),
            (
                "visual-spec-f2-bad-thesis",
                VideoVisualSource {
                    source_kind: VideoVisualSourceKind::Thesis,
                    source_id: "thesis-missing".into(),
                    source_revision: None,
                    start_offset: None,
                    end_offset: None,
                    quote: None,
                },
            ),
            (
                "visual-spec-f2-span-backtest",
                VideoVisualSource {
                    source_kind: VideoVisualSourceKind::Backtest,
                    source_id: backtest.backtest_id.clone(),
                    source_revision: None,
                    start_offset: Some(0),
                    end_offset: Some(5),
                    quote: Some("not a span".into()),
                },
            ),
        ] {
            let mut bad = spec.clone();
            bad.spec_id = spec_id.into();
            bad.sources = vec![source];
            assert!(matches!(
                store.save_video_visual_spec(&bad),
                Err(StoreError::InvalidVideoEvidence)
            ));
            assert!(store.video_visual_spec(spec_id, 1).unwrap().is_none());
        }
    }

    #[test]
    fn acquisition_binding_records_are_forward_only_and_reviewable() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        let now = Utc::now();
        store
            .connection
            .execute(
                "INSERT INTO nip_sources
                    (source_id, source_type, source_kind, display_name, locator,
                     rights_status, rights_statement, state)
                 VALUES ('source-main', 'podcast', 'podcast', 'Fixture podcast',
                         'https://example.test/feed.xml', 'approved', 'fixture rights', 'active')",
                [],
            )
            .unwrap();
        assert!(matches!(
            store.upsert_acquisition_binding(
                "wrong-locator-site",
                "source-main",
                "podcast",
                "https://wrong.example/feed.xml",
                "https://example.test/feed.xml",
                "reviewer@example.test",
                None,
                now,
            ),
            Err(StoreError::InvalidAcquisitionBinding)
        ));
        let binding = store
            .upsert_acquisition_binding(
                "podcast-main",
                "source-main",
                "podcast",
                "https://example.test/feed.xml",
                "https://example.test/feed.xml",
                "reviewer@example.test",
                Some("approved feed and rights reviewed"),
                now,
            )
            .unwrap();
        assert_eq!(binding.state, "bound");
        assert_eq!(store.acquisition_bindings().unwrap().len(), 1);
        assert!(store
            .unbind_acquisition_binding(
                "podcast-main",
                "reviewer@example.test",
                Some("mapping withdrawn for review"),
                now,
            )
            .unwrap());
        let loaded = store.acquisition_binding("podcast-main").unwrap().unwrap();
        assert_eq!(loaded.state, "unbound");
        assert_eq!(
            loaded.review_note.as_deref(),
            Some("mapping withdrawn for review")
        );
    }

    fn acquisition_fixture_store() -> (tempfile::TempDir, Store, DateTime<Utc>) {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let now = Utc::now();
        store
            .connection
            .execute(
                "INSERT INTO nip_sources
                    (source_id, source_type, source_kind, display_name, locator,
                     rights_status, rights_statement, state)
                 VALUES ('fixture-source', 'podcast', 'podcast', 'Fixture podcast',
                         'https://fixture.test/feed.xml', 'approved', 'fixture rights', 'active')",
                [],
            )
            .unwrap();
        (temp, store, now)
    }

    fn acquisition_fixture_batch(now: DateTime<Utc>, content: &str) -> AcquisitionBatch {
        let started_at = now - chrono::Duration::seconds(3);
        let completed_at = now - chrono::Duration::seconds(1);
        let transcript_text = "Fixture transcript: policy remains restrictive.";
        AcquisitionBatch {
            contract_version: 1,
            producer: AcquisitionProducer {
                name: "fina-scraper".into(),
                version: "fixture-0.1".into(),
            },
            run_id: "fixture-run-1".into(),
            started_at,
            completed_at,
            items: vec![AcquisitionItem {
                source_id: SourceId::new("fixture-source").unwrap(),
                worker_source_key: "fixture-site".into(),
                worker_item_id: "episode-01".into(),
                source_url: "https://fixture.test/episodes/one".into(),
                title: "Fixture episode".into(),
                content_kind: AcquisitionContentKind::Transcript,
                content_text: content.into(),
                content_hash: normalized_text_sha256(content),
                published_at: Some(started_at),
                ingested_at: completed_at,
                valid_from: started_at,
                valid_to: None,
                availability: AcquisitionAvailability::Live,
                transcript: Some(AcquisitionTranscript {
                    transcript_text: transcript_text.into(),
                    content_hash: normalized_text_sha256(transcript_text),
                    language: Some("en".into()),
                    method: "fixture_asr".into(),
                    model: Some("fixture-model".into()),
                    model_version: Some("v1".into()),
                    transcribed_at: completed_at,
                }),
                claims: Vec::new(),
                entities: Vec::new(),
                features: Vec::new(),
                derivation_manifest: None,
            }],
        }
    }

    fn ingest_fixture(
        store: &mut Store,
        batch: &AcquisitionBatch,
        received_at: DateTime<Utc>,
    ) -> Result<AcquisitionIngestResult, StoreError> {
        store.ingest_acquisition_item(
            batch,
            "fixture-site",
            "fixture-source",
            "podcast",
            "https://fixture.test/feed.xml",
            "https://fixture.test/feed.xml",
            received_at,
        )
    }

    fn phase5_v2_fixture_batch(
        now: DateTime<Utc>,
        run_id: &str,
        subject: &str,
        object: &str,
    ) -> AcquisitionBatch {
        let mut batch = acquisition_fixture_batch(now, "Episode notes.\n\nA fixture summary.");
        batch.contract_version = 2;
        batch.run_id = run_id.to_owned();
        let claim_quote = "policy remains restrictive.";
        let transcript_text = batch.items[0]
            .transcript
            .as_ref()
            .unwrap()
            .transcript_text
            .clone();
        let claim_start = transcript_text.find(claim_quote).unwrap() as u32;
        let valid_from = batch.items[0].valid_from;
        let provenance = nip_domain::AcquisitionExtractionProvenance {
            tier: nip_domain::ExtractionTier::Tier2Llm,
            model: "fixture-model".into(),
            model_version: "v1".into(),
            prompt_version: Some("phase5-fixture-v1".into()),
            confidence_millis: Some(900),
            extracted_at: now,
        };
        batch.items[0].claims.push(nip_domain::AcquisitionClaim {
            worker_claim_id: "claim-1".into(),
            subject: subject.into(),
            predicate: "raises".into(),
            object: object.into(),
            confidence_millis: 900,
            review_status: nip_domain::ClaimReviewStatus::FastGlance,
            extraction: provenance.clone(),
            evidence: nip_domain::AcquisitionEvidenceSpan {
                payload: nip_domain::AcquisitionEvidencePayload::Transcript,
                quote: claim_quote.into(),
                start_offset: claim_start,
                end_offset: claim_start + claim_quote.chars().count() as u32,
            },
            claim_text: Some(format!("{subject} raises {object}")),
            claim_type: Some(nip_domain::AcquisitionClaimType::Assertion),
            polarity: Some(nip_domain::AcquisitionPolarity::Positive),
            certainty_millis: Some(850),
            horizon: None,
            magnitude_millis: None,
            attribution: Some("Fixture speaker".into()),
            valid_from: Some(valid_from),
            valid_to: None,
            entity_refs: vec![nip_domain::AcquisitionClaimEntityRef {
                worker_entity_id: "entity-1".into(),
                role: nip_domain::AcquisitionEntityRole::Subject,
            }],
        });
        batch.items[0].entities.push(nip_domain::AcquisitionEntity {
            worker_entity_id: "entity-1".into(),
            canonical_id: "untrusted-fixture-id".into(),
            name: "Fixture Apex".into(),
            entity_type: "company".into(),
            ticker: Some("APX".into()),
            extraction: provenance,
            evidence: vec![nip_domain::AcquisitionEvidenceSpan {
                payload: nip_domain::AcquisitionEvidencePayload::Transcript,
                quote: "Fixture transcript".into(),
                start_offset: 0,
                end_offset: "Fixture transcript".chars().count() as u32,
            }],
        });
        let output_hash = hex_digest(
            &serde_json::to_vec(&(&batch.items[0].claims, &batch.items[0].entities)).unwrap(),
        );
        batch.items[0].derivation_manifest = Some(nip_domain::AcquisitionDerivationManifest {
            claim_status: nip_domain::AcquisitionCompleteness::Complete,
            entity_status: nip_domain::AcquisitionCompleteness::Complete,
            claim_count: 1,
            entity_count: 1,
            claim_windows_covered: 1,
            entity_windows_covered: 1,
            output_hash,
        });
        batch
    }

    fn derive_fixture(
        store: &mut Store,
        batch: &AcquisitionBatch,
        received_at: DateTime<Utc>,
    ) -> Result<AcquisitionDerivationResult, StoreError> {
        store.derive_acquisition_item(
            batch,
            "fixture-site",
            "fixture-source",
            "podcast",
            "https://fixture.test/feed.xml",
            "https://fixture.test/feed.xml",
            received_at,
        )
    }

    fn table_count(store: &Store, table: &str) -> i64 {
        store
            .connection
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }

    #[test]
    fn worker_content_hash_matches_normalized_body_fixture() {
        let raw = "  Episode notes  \r\n\r\n \r\n   A fixture summary.  \n";
        assert_eq!(
            normalized_text_sha256(raw),
            "2e3643bbdd488cb4c526f8990f066ace040b385e04d7d707be7d0f111b753a5c"
        );
    }

    #[test]
    fn one_worker_item_becomes_a_canonical_event_and_separate_transcript() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let mut batch = acquisition_fixture_batch(now, "Episode notes\r\n\r\nA fixture summary.");
        batch.items[0].valid_from = batch.items[0].ingested_at;
        let first = ingest_fixture(&mut store, &batch, now).unwrap();
        assert!(!first.replay);
        assert!(first.transcript_stored);
        let event = store.event(&first.event_id).unwrap().unwrap();
        assert_eq!(event.source_id.as_str(), "fixture-source");
        assert_eq!(
            event.source_native_id.as_deref(),
            Some("fina-scraper:fixture-site:episode-01")
        );
        assert_eq!(
            event.content_text.as_deref(),
            Some("Episode notes\r\n\r\nA fixture summary.")
        );
        assert_eq!(event.content_hash, batch.items[0].content_hash);
        assert_eq!(
            store
                .acquisition_title_for_event(&first.event_id)
                .unwrap()
                .as_deref(),
            Some(batch.items[0].title.as_str())
        );
        assert_eq!(
            event.times.captured_at.timestamp_micros(),
            now.timestamp_micros()
        );
        let transcript = store
            .acquisition_transcript(&first.event_id)
            .unwrap()
            .unwrap();
        assert_eq!(
            transcript.transcript_text,
            "Fixture transcript: policy remains restrictive."
        );
        assert_eq!(
            transcript.content_hash,
            normalized_text_sha256(&transcript.transcript_text)
        );
        let second =
            ingest_fixture(&mut store, &batch, now + chrono::Duration::seconds(1)).unwrap();
        assert!(second.replay);
        assert_eq!(second.event_id, first.event_id);
        let mut later_worker_run = batch.clone();
        later_worker_run.run_id = "fixture-run-retry".into();
        later_worker_run.started_at = now + chrono::Duration::seconds(7);
        later_worker_run.completed_at = now + chrono::Duration::seconds(9);
        later_worker_run.items[0].ingested_at = later_worker_run.completed_at;
        later_worker_run.items[0].valid_from = later_worker_run.completed_at;
        later_worker_run.items[0]
            .transcript
            .as_mut()
            .unwrap()
            .transcribed_at = later_worker_run.completed_at;
        let third = ingest_fixture(
            &mut store,
            &later_worker_run,
            now + chrono::Duration::seconds(10),
        )
        .unwrap();
        assert!(third.replay);
        assert_eq!(third.ingestion_run_id, first.ingestion_run_id);
        let changed = acquisition_fixture_batch(now, "Changed body for the same worker identity.");
        assert!(matches!(
            ingest_fixture(&mut store, &changed, now),
            Err(StoreError::AcquisitionIdentityConflict)
        ));
        assert_eq!(table_count(&store, "nip_events"), 1);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 1);
        assert_eq!(table_count(&store, "nip_acquisition_transcripts"), 1);
        assert_eq!(table_count(&store, "nip_ingestion_runs"), 1);
    }

    #[test]
    fn worker_item_persists_claim_derivation_and_entity_mentions_atomically() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let mut batch = acquisition_fixture_batch(now, "Episode notes.\n\nA fixture summary.");
        batch.items[0].valid_from = batch.items[0].ingested_at;
        let transcript_text = batch.items[0]
            .transcript
            .as_ref()
            .unwrap()
            .transcript_text
            .clone();
        let transcript_hash = batch.items[0]
            .transcript
            .as_ref()
            .unwrap()
            .content_hash
            .clone();
        let claim_quote = "policy remains restrictive.";
        let claim_start = transcript_text.find(claim_quote).unwrap() as u32;
        let entity_quote = "Fixture transcript";
        let provenance = nip_domain::AcquisitionExtractionProvenance {
            tier: nip_domain::ExtractionTier::Tier2Llm,
            model: "fixture-model".into(),
            model_version: "v1".into(),
            prompt_version: Some("claims-v1".into()),
            confidence_millis: Some(900),
            extracted_at: now,
        };
        batch.items[0].claims.push(nip_domain::AcquisitionClaim {
            worker_claim_id: "claim-1".into(),
            subject: "Apex".into(),
            predicate: "raises".into(),
            object: "guidance".into(),
            confidence_millis: 900,
            review_status: nip_domain::ClaimReviewStatus::FastGlance,
            extraction: provenance.clone(),
            evidence: nip_domain::AcquisitionEvidenceSpan {
                payload: nip_domain::AcquisitionEvidencePayload::Transcript,
                quote: claim_quote.into(),
                start_offset: claim_start,
                end_offset: claim_start + claim_quote.chars().count() as u32,
            },
            claim_text: None,
            claim_type: None,
            polarity: None,
            certainty_millis: None,
            horizon: None,
            magnitude_millis: None,
            attribution: None,
            valid_from: None,
            valid_to: None,
            entity_refs: Vec::new(),
        });
        batch.items[0].entities.push(nip_domain::AcquisitionEntity {
            worker_entity_id: "entity-1".into(),
            canonical_id: "apex-inc".into(),
            name: "Apex".into(),
            entity_type: "company".into(),
            ticker: Some("APX".into()),
            extraction: provenance,
            evidence: vec![nip_domain::AcquisitionEvidenceSpan {
                payload: nip_domain::AcquisitionEvidencePayload::Transcript,
                quote: entity_quote.into(),
                start_offset: 0,
                end_offset: entity_quote.chars().count() as u32,
            }],
        });

        let first = ingest_fixture(&mut store, &batch, now).unwrap();
        assert!(!first.replay);
        assert_eq!(table_count(&store, "nip_derivation_runs"), 1);
        assert_eq!(table_count(&store, "nip_claim_annotations"), 1);
        assert_eq!(table_count(&store, "nip_entity_mentions"), 1);
        assert_eq!(table_count(&store, "nip_entity_mention_evidence"), 1);
        assert_eq!(table_count(&store, "nip_claim_entity_links"), 0);
        assert_eq!(table_count(&store, "nip_entities"), 0);
        let claim_text: String = store
            .connection
            .query_row("SELECT claim_text FROM nip_claims", [], |row| row.get(0))
            .unwrap();
        assert_eq!(claim_text, "Apex — raises — guidance");
        let evidence: (String, String, Option<String>) = store
            .connection
            .query_row(
                "SELECT quote, payload_kind, payload_hash FROM nip_claim_evidence",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(evidence.0, claim_quote);
        assert_eq!(evidence.1, "transcript");
        assert_eq!(evidence.2.as_deref(), Some(transcript_hash.as_str()));
        let origin: String = store
            .connection
            .query_row(
                "SELECT claim_text_origin FROM nip_claim_annotations",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(origin, "triplet_rendering");

        let mut replay_batch = batch.clone();
        replay_batch.run_id = "fixture-run-derivation-retry".into();
        replay_batch.started_at = now + chrono::Duration::seconds(5);
        replay_batch.completed_at = now + chrono::Duration::seconds(7);
        replay_batch.items[0].ingested_at = replay_batch.completed_at;
        replay_batch.items[0].valid_from = replay_batch.completed_at;
        replay_batch.items[0]
            .transcript
            .as_mut()
            .unwrap()
            .transcribed_at = replay_batch.completed_at;
        for claim in &mut replay_batch.items[0].claims {
            claim.extraction.extracted_at = replay_batch.completed_at;
        }
        for entity in &mut replay_batch.items[0].entities {
            entity.extraction.extracted_at = replay_batch.completed_at;
        }
        let replay = ingest_fixture(
            &mut store,
            &replay_batch,
            now + chrono::Duration::seconds(8),
        )
        .unwrap();
        assert!(replay.replay);
        assert_eq!(table_count(&store, "nip_derivation_runs"), 1);
        assert_eq!(table_count(&store, "nip_claim_annotations"), 1);

        batch.items[0].claims[0].object = "outlook".into();
        assert!(matches!(
            ingest_fixture(&mut store, &batch, now + chrono::Duration::seconds(2)),
            Err(StoreError::AcquisitionIdentityConflict)
        ));
        assert_eq!(table_count(&store, "nip_claim_annotations"), 1);
    }

    #[test]
    fn changed_payload_hash_or_invalid_worker_metadata_writes_nothing() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let mut bad_hash = acquisition_fixture_batch(now, "Episode notes.");
        bad_hash.items[0].content_hash = "0".repeat(64);
        assert!(matches!(
            ingest_fixture(&mut store, &bad_hash, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));
        let mut bad_url = acquisition_fixture_batch(now, "Episode notes.");
        bad_url.items[0].source_url = "file:///private/worker.txt".into();
        assert!(matches!(
            ingest_fixture(&mut store, &bad_url, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));
        let mut bad_time = acquisition_fixture_batch(now, "Episode notes.");
        bad_time.items[0].ingested_at = now + chrono::Duration::seconds(2);
        assert!(matches!(
            ingest_fixture(&mut store, &bad_time, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));
        let mut future_publication = acquisition_fixture_batch(now, "Episode notes.");
        future_publication.items[0].published_at = Some(now + chrono::Duration::seconds(1));
        assert!(matches!(
            ingest_fixture(&mut store, &future_publication, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));
        let mut future_valid_from = acquisition_fixture_batch(now, "Episode notes.");
        future_valid_from.items[0].valid_from = now + chrono::Duration::seconds(1);
        assert!(matches!(
            ingest_fixture(&mut store, &future_valid_from, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));
        let mut unsupported_feature = acquisition_fixture_batch(now, "Episode notes.");
        unsupported_feature.items[0]
            .features
            .push(nip_domain::AcquisitionFeatureValue {
                feature_key: "unregistered-fixture-feature".into(),
                value: serde_json::json!(1.0),
                as_of: now,
                valid_from: now,
                valid_to: None,
                availability: AcquisitionAvailability::Live,
                extraction: nip_domain::AcquisitionExtractionProvenance {
                    tier: nip_domain::ExtractionTier::Tier2Llm,
                    model: "fixture-model".into(),
                    model_version: "v1".into(),
                    prompt_version: None,
                    confidence_millis: None,
                    extracted_at: now,
                },
            });
        assert!(matches!(
            ingest_fixture(&mut store, &unsupported_feature, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));

        let mut invalid_claim = acquisition_fixture_batch(now, "Episode notes.");
        invalid_claim.items[0]
            .claims
            .push(nip_domain::AcquisitionClaim {
                worker_claim_id: "fixture-claim-1".into(),
                subject: "Fixture subject".into(),
                predicate: "reports".into(),
                object: "fixture observation".into(),
                confidence_millis: 900,
                review_status: nip_domain::ClaimReviewStatus::FastGlance,
                extraction: nip_domain::AcquisitionExtractionProvenance {
                    tier: nip_domain::ExtractionTier::Tier2Llm,
                    model: "fixture-model".into(),
                    model_version: "v1".into(),
                    prompt_version: None,
                    confidence_millis: Some(900),
                    extracted_at: now,
                },
                evidence: nip_domain::AcquisitionEvidenceSpan {
                    payload: nip_domain::AcquisitionEvidencePayload::ItemContent,
                    quote: "not the retained content".into(),
                    start_offset: 0,
                    end_offset: 14,
                },
                claim_text: None,
                claim_type: None,
                polarity: None,
                certainty_millis: None,
                horizon: None,
                magnitude_millis: None,
                attribution: None,
                valid_from: None,
                valid_to: None,
                entity_refs: Vec::new(),
            });
        assert!(matches!(
            ingest_fixture(&mut store, &invalid_claim, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));

        let mut invalid_entity = acquisition_fixture_batch(now, "Episode notes.");
        invalid_entity.items[0]
            .entities
            .push(nip_domain::AcquisitionEntity {
                worker_entity_id: "fixture-entity-1".into(),
                canonical_id: "fixture-canonical-1".into(),
                name: "Fixture entity".into(),
                entity_type: "company".into(),
                ticker: None,
                extraction: nip_domain::AcquisitionExtractionProvenance {
                    tier: nip_domain::ExtractionTier::Tier2Llm,
                    model: "fixture-model".into(),
                    model_version: "v1".into(),
                    prompt_version: None,
                    confidence_millis: None,
                    extracted_at: now,
                },
                evidence: vec![nip_domain::AcquisitionEvidenceSpan {
                    payload: nip_domain::AcquisitionEvidencePayload::ItemContent,
                    quote: "misplaced".into(),
                    start_offset: 0,
                    end_offset: 8,
                }],
            });
        assert!(matches!(
            ingest_fixture(&mut store, &invalid_entity, now),
            Err(StoreError::InvalidAcquisitionPayload)
        ));
        assert_eq!(table_count(&store, "nip_events"), 0);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 0);
        assert_eq!(table_count(&store, "nip_ingestion_runs"), 0);
        assert_eq!(table_count(&store, "nip_derivation_runs"), 0);
        assert_eq!(table_count(&store, "nip_claims"), 0);
        assert_eq!(table_count(&store, "nip_entity_mentions"), 0);
    }

    #[test]
    fn ingestion_does_not_require_a_reviewed_binding_record() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let batch = acquisition_fixture_batch(now, "Episode notes.");
        assert!(store.acquisition_binding("fixture-site").unwrap().is_none());
        ingest_fixture(&mut store, &batch, now).unwrap();
        assert_eq!(table_count(&store, "nip_events"), 1);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 1);
    }

    #[test]
    fn rss_article_item_ingests_against_an_approved_web_source_without_a_binding() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        store.connection.execute(
            "UPDATE nip_sources SET source_type = 'other', source_kind = 'web', display_name = 'Fixture RSS source' WHERE source_id = 'fixture-source'",
            [],
        ).unwrap();
        let mut batch =
            acquisition_fixture_batch(now, "A sufficiently detailed fixture RSS article summary.");
        batch.items[0].transcript = None;
        batch.items[0].content_kind = AcquisitionContentKind::Article;
        batch.items[0].source_url = "https://fixture.test/articles/one".into();
        store
            .ingest_acquisition_item(
                &batch,
                "fixture-site",
                "fixture-source",
                "rss",
                "https://fixture.test/feed.xml",
                "https://fixture.test/feed.xml",
                now,
            )
            .unwrap();
        assert_eq!(table_count(&store, "nip_events"), 1);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 1);
        assert!(store.acquisition_binding("fixture-site").unwrap().is_none());
    }

    #[test]
    fn locator_rights_and_source_state_still_gate_worker_item_persistence() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let batch = acquisition_fixture_batch(now, "Episode notes.");
        assert!(matches!(
            store.ingest_acquisition_item(
                &batch,
                "fixture-site",
                "fixture-source",
                "podcast",
                "https://worker-changed.test/feed.xml",
                "https://fixture.test/feed.xml",
                now,
            ),
            Err(StoreError::AcquisitionBindingRejected)
        ));
        store
            .connection
            .execute(
                "UPDATE nip_sources SET rights_status = 'blocked' WHERE source_id = 'fixture-source'",
                [],
            )
            .unwrap();
        assert!(matches!(
            ingest_fixture(&mut store, &batch, now),
            Err(StoreError::AcquisitionBindingRejected)
        ));
        assert_eq!(table_count(&store, "nip_events"), 0);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 0);
        assert_eq!(table_count(&store, "nip_ingestion_runs"), 0);

        store
            .connection
            .execute(
                "UPDATE nip_sources SET rights_status = 'approved', state = 'paused' WHERE source_id = 'fixture-source'",
                [],
            )
            .unwrap();
        assert!(matches!(
            ingest_fixture(&mut store, &batch, now),
            Err(StoreError::AcquisitionBindingRejected)
        ));
        assert_eq!(table_count(&store, "nip_events"), 0);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 0);
        assert_eq!(table_count(&store, "nip_ingestion_runs"), 0);
    }

    #[test]
    fn transcript_insert_failure_rolls_back_run_event_and_item_atomically() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let batch = acquisition_fixture_batch(now, "Episode notes.");
        let event_identity = format!(
            "{}\0{}\0{}",
            batch.items[0].source_id.as_str(),
            batch.items[0].worker_source_key,
            batch.items[0].worker_item_id
        );
        let event_id = format!("event-{}", &hex_digest(event_identity.as_bytes())[..32]);
        store
            .connection
            .execute(
                "INSERT INTO nip_acquisition_transcripts
                    (event_id, transcript_text, content_hash, method, transcribed_at)
                 VALUES (?, 'collision fixture', ?, 'fixture', ?)",
                params![event_id, "a".repeat(64), now],
            )
            .unwrap();

        assert!(ingest_fixture(&mut store, &batch, now).is_err());
        assert_eq!(table_count(&store, "nip_events"), 0);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 0);
        assert_eq!(table_count(&store, "nip_ingestion_runs"), 0);
        assert_eq!(table_count(&store, "nip_acquisition_runs"), 0);
        assert_eq!(table_count(&store, "nip_acquisition_transcripts"), 1);
    }

    #[test]
    fn schema_22_upgrade_preserves_legacy_rows_without_phase5_promotion() {
        let temp = tempdir().unwrap();
        let path = temp.path().join("schema22.duckdb");
        let mut connection = Connection::open(&path).unwrap();
        assert_eq!(apply_migrations_through(&mut connection, 22).unwrap(), 22);
        let now: DateTime<Utc> = "2026-11-28T00:00:00Z".parse().unwrap();
        connection
            .execute(
                "INSERT INTO nip_sources
                    (source_id, source_type, display_name, locator, rights_status, rights_statement)
                 VALUES ('legacy-source', 'local_document', 'Legacy fixture', NULL,
                         'approved', 'fixture-only rights')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO nip_events
                    (event_id, source_id, source_native_id, canonical_url, content_hash,
                     content_text, published_at, source_updated_at, captured_at, ingested_at,
                     revision_of, schema_version)
                 VALUES ('legacy-event', 'legacy-source', 'legacy-native', NULL, ?, ?, NULL,
                         NULL, ?, ?, NULL, 1)",
                params![hex_digest(b"legacy body"), "legacy body", now, now],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO nip_claims
                    (claim_id, claim_text, speaker_or_author, confidence_millis,
                     extraction_run_id, provider, model, prompt_version, extracted_at)
                 VALUES ('legacy-claim', 'Legacy claim text', NULL, 700,
                         'legacy-extraction', 'fixture', 'fixture-model', 'v0', ?)",
                params![now],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO nip_claim_evidence
                    (claim_id, event_id, quote, start_offset, end_offset)
                 VALUES ('legacy-claim', 'legacy-event', 'legacy body', 0, 11)",
                [],
            )
            .unwrap();
        connection.execute_batch("CHECKPOINT").unwrap();
        drop(connection);

        let store = Store::open(&path).unwrap();
        assert_eq!(store.schema_version(), LATEST_SCHEMA_VERSION);
        let event = store.event("legacy-event").unwrap().unwrap();
        assert_eq!(event.content_text.as_deref(), Some("legacy body"));
        let claim = store
            .claims()
            .unwrap()
            .into_iter()
            .find(|claim| claim.claim_id == "legacy-claim")
            .unwrap();
        assert_eq!(claim.claim_text, "Legacy claim text");
        let (quote, payload_kind, payload_hash): (String, Option<String>, Option<String>) = store
            .connection
            .query_row(
                "SELECT quote, payload_kind, payload_hash FROM nip_claim_evidence
                 WHERE claim_id = 'legacy-claim'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(quote, "legacy body");
        assert_eq!(payload_kind, None);
        assert_eq!(payload_hash, None);
        assert_eq!(table_count(&store, "nip_claim_annotations"), 0);
        assert_eq!(table_count(&store, "nip_entity_mentions"), 0);
        assert_eq!(table_count(&store, "nip_entities"), 0);
    }

    #[test]
    fn llm_entity_candidates_persist_with_exact_evidence_and_review_provenance() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let text = "Episode notes.\n\nNVIDIA rises as demand grows.";
        let batch = acquisition_fixture_batch(now, text);
        ingest_fixture(&mut store, &batch, now).unwrap();
        let item = &batch.items[0];
        let event_identity = format!(
            "{}\0{}\0{}",
            item.source_id.as_str(),
            item.worker_source_key,
            item.worker_item_id
        );
        let event_id = format!("event-{}", &hex_digest(event_identity.as_bytes())[..32]);
        let start = text.find("NVIDIA rises as demand grows.").unwrap() as u32;
        let quote = "NVIDIA rises as demand grows.";
        let draft = NipLlmExtractionDraft {
            event_id,
            extraction_run_id: "nip-extract-fixture-1".into(),
            provider_kind: "remote".into(),
            provider_id: Some("provider-a".into()),
            model: "fixture-model".into(),
            reasoning_effort: Some("low".into()),
            prompt_version: "combined-v2".into(),
            claims: Vec::new(),
            entities: vec![NipLlmEntityCandidateDraft {
                surface_form: "NVIDIA".into(),
                canonical_name_hint: Some("NVIDIA Corporation".into()),
                entity_type: "company".into(),
                ticker_hint: Some("NVDA".into()),
                confidence_millis: 920,
                quote: quote.into(),
                quote_start_offset: start,
                quote_end_offset: start + quote.chars().count() as u32,
                start_offset: start,
                end_offset: start + 6,
            }],
            extracted_at: now,
        };

        store.store_llm_extraction(&draft).unwrap();
        store.store_llm_extraction(&draft).unwrap();
        let mut rerun = draft.clone();
        rerun.extraction_run_id = "nip-extract-fixture-2".into();
        rerun.extracted_at = now + chrono::Duration::seconds(1);
        store.store_llm_extraction(&rerun).unwrap();
        let mentions = store.list_nip_entity_mentions(20, true).unwrap();
        assert_eq!(mentions.len(), 1);
        assert_eq!(mentions[0].surface_form, "NVIDIA");
        assert_eq!(mentions[0].resolution_status, "unresolved");
        assert_eq!(mentions[0].evidence[0].quote, quote);
        assert_eq!(mentions[0].evidence[0].start_offset, start);
        let provenance = mentions[0].model_provenance.as_ref().unwrap();
        assert_eq!(provenance.model, "fixture-model");
        assert_eq!(provenance.provider_id.as_deref(), Some("provider-a"));
        assert_eq!(provenance.confidence_millis, 920);
        assert_eq!(table_count(&store, "nip_derivation_runs"), 2);
        assert_eq!(table_count(&store, "nip_entity_mentions"), 1);

        // Simulate a duplicate left by older per-run mention IDs. The current
        // unresolved review API should present one representative and a single
        // resolution should close the whole duplicate group.
        let event = store.event(&draft.event_id).unwrap().unwrap();
        store.connection.execute(
            "INSERT INTO nip_entity_mentions
                (mention_id, derivation_run_id, event_id, source_id, worker_site_id, worker_item_id,
                 worker_entity_id, surface_form, producer_entity_type, canonical_id_hint, ticker_hint,
                 availability, known_at)
             VALUES ('legacy-duplicate-mention', ?, ?, ?, 'riga-llm-bridge', ?,
                     'legacy-duplicate-worker', 'nvidia', 'company', 'NVIDIA Corporation',
                     'NVDA', 'live', ?)",
            duckdb::params![rerun.extraction_run_id, draft.event_id, event.source_id.as_str(),
                draft.event_id, now + chrono::Duration::seconds(2)],
        ).unwrap();
        store.connection.execute(
            "INSERT INTO nip_entity_mention_evidence
                (mention_id, evidence_ordinal, payload_kind, payload_hash, quote, start_offset, end_offset)
             VALUES ('legacy-duplicate-mention', ?, 'item_content', ?, ?, ?, ?)",
            duckdb::params![start as i32, event.content_hash, quote, start as i32,
                (start + quote.chars().count() as u32) as i32],
        ).unwrap();
        store
            .connection
            .execute(
                "INSERT INTO nip_entity_mention_model_provenance
                (mention_id, provider_kind, provider_id, model, reasoning_effort, prompt_version,
                 confidence_millis, mention_start_offset, mention_end_offset)
             VALUES ('legacy-duplicate-mention', 'remote', 'provider-a', 'fixture-model',
                     'low', 'combined-v2', 920, ?, ?)",
                duckdb::params![start as i32, (start + 6) as i32],
            )
            .unwrap();
        assert_eq!(table_count(&store, "nip_entity_mentions"), 2);
        assert_eq!(store.list_nip_entity_mentions(20, true).unwrap().len(), 1);

        let selected = store
            .list_nip_entity_mentions(20, true)
            .unwrap()
            .pop()
            .unwrap();
        let resolved_entity = store
            .review_entity_mention(
                &selected.mention_id,
                None,
                Some("company"),
                Some("NVIDIA Corporation"),
                "resolve",
                "fixture-reviewer",
                "duplicate candidate group reviewed once",
            )
            .unwrap()
            .unwrap();
        assert_eq!(store.list_nip_entity_mentions(20, true).unwrap().len(), 0);
        let all_mentions = store.list_nip_entity_mentions(20, false).unwrap();
        assert_eq!(all_mentions.len(), 2);
        assert!(all_mentions
            .iter()
            .all(|mention| mention.resolution_status == "resolved"));
        assert!(all_mentions
            .iter()
            .all(|mention| mention.resolved_entity_id.as_deref()
                == Some(resolved_entity.entity_id.as_str())));
    }

    #[test]
    fn combined_llm_claim_review_and_snapshot_chain_is_complete() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let text = "Episode notes.\n\nNVIDIA rises as demand grows.";
        let batch = acquisition_fixture_batch(now, text);
        ingest_fixture(&mut store, &batch, now).unwrap();
        let item = &batch.items[0];
        let event_identity = format!(
            "{}\0{}\0{}",
            item.source_id.as_str(),
            item.worker_source_key,
            item.worker_item_id
        );
        let event_id = format!("event-{}", &hex_digest(event_identity.as_bytes())[..32]);
        let start = text.find("NVIDIA rises as demand grows.").unwrap() as u32;
        let quote = "NVIDIA rises as demand grows.";
        let claim_id = "claim-llm-snapshot";
        let draft = NipLlmExtractionDraft {
            event_id: event_id.clone(),
            extraction_run_id: "nip-extract-snapshot-1".into(),
            provider_kind: "remote".into(),
            provider_id: Some("provider-a".into()),
            model: "fixture-model".into(),
            reasoning_effort: Some("low".into()),
            prompt_version: "combined-v2".into(),
            claims: vec![ClaimRecord {
                claim_id: claim_id.into(),
                claim_text: "NVIDIA demand is rising.".into(),
                speaker_or_author: Some("fixture-author".into()),
                confidence_millis: 920,
                extraction_run_id: "nip-extract-snapshot-1".into(),
                provider: "riga_bridge".into(),
                model: "fixture-model".into(),
                prompt_version: "combined-v2".into(),
                provider_kind: Some("remote".into()),
                provider_profile_id: Some("provider-a".into()),
                reasoning_effort: Some("low".into()),
                extracted_at: now,
                extraction_tier: Some(ExtractionTier::Tier2Llm),
                review_status: None,
                evidence: vec![ClaimEvidence {
                    event_id: nip_domain::EventId::new(event_id).unwrap(),
                    quote: Some(quote.into()),
                    start_offset: Some(start),
                    end_offset: Some(start + quote.chars().count() as u32),
                }],
            }],
            entities: vec![NipLlmEntityCandidateDraft {
                surface_form: "NVIDIA".into(),
                canonical_name_hint: Some("NVIDIA Corporation".into()),
                entity_type: "company".into(),
                ticker_hint: Some("NVDA".into()),
                confidence_millis: 920,
                quote: quote.into(),
                quote_start_offset: start,
                quote_end_offset: start + quote.chars().count() as u32,
                start_offset: start,
                end_offset: start + 6,
            }],
            extracted_at: now,
        };
        store.store_llm_extraction(&draft).unwrap();
        assert_eq!(table_count(&store, "nip_claim_annotations"), 1);
        let mention = store
            .list_nip_entity_mentions(20, true)
            .unwrap()
            .pop()
            .unwrap();
        let links = store
            .list_nip_claim_entity_links(Some(claim_id), None, 20, 0)
            .unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].mention_id, mention.mention_id);
        assert_eq!(links[0].role, "other");
        let entity = store
            .review_entity_mention(
                &mention.mention_id,
                None,
                Some("company"),
                Some("NVIDIA Corporation"),
                "resolve",
                "fixture-resolver",
                "verified from retained quote",
            )
            .unwrap()
            .unwrap();
        store
            .review_nip_claim(claim_id, "accepted", "fixture-reviewer", Some("verified"))
            .unwrap();
        let snapshot = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                now - chrono::Duration::days(1),
                now + chrono::Duration::days(1),
                Utc::now(),
            )
            .unwrap();
        assert_eq!(snapshot.claim_count, 1);
        let provenance: (String, String, String) = store
            .connection
            .query_row(
                "SELECT extraction_tier, model, prompt_version FROM nip_claims WHERE claim_id = ?",
                duckdb::params![claim_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            provenance,
            (
                "tier2_llm".into(),
                "fixture-model".into(),
                "combined-v2".into()
            )
        );
    }

    #[test]
    fn derivation_only_replay_fingerprints_manifest_and_producer_metadata() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let base = acquisition_fixture_batch(now, "Episode notes.\n\nA fixture summary.");
        ingest_fixture(&mut store, &base, now).unwrap();
        let mut batch = phase5_v2_fixture_batch(now, "phase5-run-1", "Apex", "guidance");
        store
            .set_source_state(
                &SourceId::new("fixture-source").unwrap(),
                SourceState::Paused,
                now,
            )
            .unwrap();
        assert!(matches!(
            derive_fixture(&mut store, &batch, now),
            Err(StoreError::AcquisitionBindingRejected)
        ));
        store
            .set_source_state(
                &SourceId::new("fixture-source").unwrap(),
                SourceState::Active,
                now,
            )
            .unwrap();
        assert!(matches!(
            store.derive_acquisition_item(
                &batch,
                "fixture-site",
                "fixture-source",
                "podcast",
                "https://worker-changed.test/feed.xml",
                "https://fixture.test/feed.xml",
                now,
            ),
            Err(StoreError::AcquisitionBindingRejected)
        ));
        let first = derive_fixture(&mut store, &batch, now).unwrap();
        assert!(!first.replay);
        assert!(derive_fixture(&mut store, &batch, now).unwrap().replay);

        let mut changed_manifest = batch.clone();
        changed_manifest.items[0]
            .derivation_manifest
            .as_mut()
            .unwrap()
            .claim_windows_covered += 1;
        assert!(matches!(
            derive_fixture(&mut store, &changed_manifest, now),
            Err(StoreError::DerivationRunConflict)
        ));

        let mut changed_producer = batch.clone();
        changed_producer.producer.version = "fixture-0.2".into();
        assert!(matches!(
            derive_fixture(&mut store, &changed_producer, now),
            Err(StoreError::DerivationRunConflict)
        ));

        batch.run_id = "phase5-run-2".into();
        batch.items[0].claims[0].object = "outlook".into();
        batch.items[0].claims[0].claim_text = Some("Apex raises outlook".into());
        batch.items[0]
            .derivation_manifest
            .as_mut()
            .unwrap()
            .output_hash = hex_digest(
            &serde_json::to_vec(&(&batch.items[0].claims, &batch.items[0].entities)).unwrap(),
        );
        let second = derive_fixture(&mut store, &batch, now).unwrap();
        assert!(!second.replay);
        assert_ne!(first.derivation_run_id, second.derivation_run_id);
        assert_eq!(table_count(&store, "nip_derivation_runs"), 2);
        assert_eq!(table_count(&store, "nip_claim_annotations"), 2);
    }

    #[test]
    fn late_role_link_failure_rolls_back_derivation_only_write() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let base = acquisition_fixture_batch(now, "Episode notes.\n\nA fixture summary.");
        ingest_fixture(&mut store, &base, now).unwrap();
        let batch = phase5_v2_fixture_batch(now, "phase5-rollback", "Apex", "guidance");
        let event_identity = "fixture-source\0fixture-site\0episode-01";
        let event_id = format!("event-{}", &hex_digest(event_identity.as_bytes())[..32]);
        let run_identity = format!("fixture-site\0{event_id}\0{}", batch.run_id);
        let derivation_run_id =
            format!("derivation-{}", &hex_digest(run_identity.as_bytes())[..32]);
        let claim_identity = format!("{derivation_run_id}\0claim-1");
        let colliding_claim_id =
            format!("nip-claim-{}", &hex_digest(claim_identity.as_bytes())[..32]);
        store
            .connection
            .execute(
                "INSERT INTO nip_claims
                    (claim_id, claim_text, confidence_millis, extraction_run_id,
                     provider, model, prompt_version, extracted_at)
                 VALUES (?, 'fixture collision', 0, 'fixture', 'fixture', 'fixture', 'fixture', ?)",
                params![colliding_claim_id, now],
            )
            .unwrap();
        assert!(derive_fixture(&mut store, &batch, now).is_err());
        assert_eq!(table_count(&store, "nip_derivation_runs"), 0);
        assert_eq!(table_count(&store, "nip_claim_annotations"), 0);
        assert_eq!(table_count(&store, "nip_entity_mentions"), 0);
        assert_eq!(table_count(&store, "nip_claim_entity_links"), 0);
        assert_eq!(table_count(&store, "nip_claims"), 1);
        assert_eq!(table_count(&store, "nip_events"), 1);
        assert_eq!(table_count(&store, "nip_acquisition_items"), 1);
    }

    #[test]
    fn phase5_reviews_relations_resolution_links_and_feature_snapshots_are_traceable() {
        let (_temp, mut store, now) = acquisition_fixture_store();
        let base = acquisition_fixture_batch(now, "Episode notes.\n\nA fixture summary.");
        ingest_fixture(&mut store, &base, now).unwrap();
        let batch_one =
            phase5_v2_fixture_batch(now, "phase5-linked-1", " Apex  Inc. ", "Raises guidance");
        let first = derive_fixture(&mut store, &batch_one, now).unwrap();
        let first_claim = store
            .list_nip_claim_annotations(20, 0, None)
            .unwrap()
            .into_iter()
            .find(|claim| claim.derivation_run_id == first.derivation_run_id)
            .unwrap();
        let first_mention = store.list_nip_entity_mentions(20, false).unwrap()[0].clone();
        assert_eq!(first_mention.evidence[0].quote, "Fixture transcript");
        let outgoing = store
            .list_nip_claim_entity_links(Some(&first_claim.claim_id), None, 20, 0)
            .unwrap();
        let incoming = store
            .list_nip_claim_entity_links(None, Some(&first_mention.mention_id), 20, 0)
            .unwrap();
        assert_eq!(outgoing, incoming);
        assert_eq!(outgoing[0].role, "subject");

        let entity = store
            .review_entity_mention(
                &first_mention.mention_id,
                None,
                Some("company"),
                Some("Apex Inc."),
                "resolve",
                "fixture-resolver",
                "fixture identity",
            )
            .unwrap()
            .unwrap();
        let feature_start = now - chrono::Duration::days(1);
        let feature_end = now + chrono::Duration::days(1);
        let before_review = Utc::now();
        let before_review_snapshot = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                feature_start,
                feature_end,
                before_review,
            )
            .unwrap();
        assert_eq!(before_review_snapshot.claim_count, 0);
        store
            .review_nip_claim(
                &first_claim.claim_id,
                "accepted",
                "fixture-reviewer",
                Some("verified"),
            )
            .unwrap();
        let review = store
            .list_nip_claim_review_history(&first_claim.claim_id, 10, 0)
            .unwrap()[0]
            .clone();
        assert!(review.known_at >= before_review);
        let after_review = Utc::now() + chrono::Duration::seconds(1);
        let after_review_snapshot = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                feature_start,
                feature_end,
                after_review,
            )
            .unwrap();
        assert_eq!(after_review_snapshot.claim_count, 1);
        let batch_two =
            phase5_v2_fixture_batch(now, "phase5-linked-2", "apex inc.", "raises   guidance");
        let second = derive_fixture(&mut store, &batch_two, now).unwrap();
        let second_claim = store
            .list_nip_claim_annotations(20, 0, None)
            .unwrap()
            .into_iter()
            .find(|claim| claim.derivation_run_id == second.derivation_run_id)
            .unwrap();
        let second_mention = store
            .list_nip_entity_mentions(20, false)
            .unwrap()
            .into_iter()
            .find(|mention| mention.mention_id != first_mention.mention_id)
            .unwrap();
        store
            .review_nip_claim(
                &second_claim.claim_id,
                "accepted",
                "fixture-reviewer",
                Some("verified"),
            )
            .unwrap();
        let before_second_resolution = Utc::now();
        let before_second_resolution_snapshot = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                feature_start,
                feature_end,
                before_second_resolution,
            )
            .unwrap();
        assert_eq!(before_second_resolution_snapshot.claim_count, 1);
        store
            .review_entity_mention(
                &second_mention.mention_id,
                Some(&entity.entity_id),
                None,
                None,
                "resolve",
                "fixture-resolver",
                "same reviewed company",
            )
            .unwrap();
        let resolution = store
            .list_nip_entity_resolution_history(&second_mention.mention_id, 10, 0)
            .unwrap()[0]
            .clone();
        assert!(resolution.known_at >= before_second_resolution);
        assert_eq!(
            resolution.entity_id.as_deref(),
            Some(entity.entity_id.as_str())
        );
        let after_second_resolution = Utc::now() + chrono::Duration::seconds(1);
        let after_second_resolution_snapshot = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                feature_start,
                feature_end,
                after_second_resolution,
            )
            .unwrap();
        assert_eq!(after_second_resolution_snapshot.claim_count, 2);

        let relation = store
            .add_nip_claim_relation(
                &first_claim.claim_id,
                &second_claim.claim_id,
                "restates",
                "fixture relation evidence",
                "fixture-reviewer",
            )
            .unwrap();
        assert!(relation.known_at >= before_second_resolution);
        assert_eq!(
            store
                .list_nip_claim_relations(&second_claim.claim_id, 20)
                .unwrap()[0]
                .relation_id,
            relation.relation_id
        );

        let as_of = Utc::now() + chrono::Duration::seconds(1);
        store
            .connection
            .execute(
                "INSERT INTO nip_feature_definitions
                    (feature_key, definition_version, description, unit, formula_version,
                     formula_description, minimum_observations, registered_at)
                 VALUES ('nip.future_fixture', 1, 'not yet registered', 'count', 'v1',
                         'future test definition', 0, ?)",
                params![as_of + chrono::Duration::hours(1)],
            )
            .unwrap();
        let snapshot = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                now - chrono::Duration::days(1),
                now + chrono::Duration::days(1),
                as_of,
            )
            .unwrap();
        assert_eq!(snapshot.claim_count, 2);
        assert_eq!(snapshot.source_count, 1);
        let observation = snapshot
            .features
            .iter()
            .find(|feature| feature.feature_key == "nip.claim_observation_count")
            .unwrap();
        assert_eq!(observation.value_numeric, Some(1.0));
        assert!(!snapshot
            .features
            .iter()
            .any(|feature| feature.feature_key == "nip.future_fixture"));
        let replay = store
            .compute_nip_feature_snapshot(
                &entity.entity_id,
                now - chrono::Duration::days(1),
                now + chrono::Duration::days(1),
                as_of,
            )
            .unwrap();
        assert_eq!(replay.feature_run_id, snapshot.feature_run_id);
        assert_eq!(replay.known_at, snapshot.known_at);
        assert_eq!(replay.input_hash, snapshot.input_hash);
        assert_eq!(
            store
                .list_nip_feature_snapshots(&entity.entity_id, 20)
                .unwrap()
                .into_iter()
                .find(|record| record.feature_run_id == snapshot.feature_run_id)
                .unwrap()
                .features,
            snapshot.features
        );
    }
    #[test]
    fn nip_entity_instrument_mapping_is_append_only_and_point_in_time() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let known_one = Utc::now() - chrono::Duration::hours(2);
        let known_two = Utc::now() - chrono::Duration::hours(1);
        store.connection.execute("INSERT INTO nip_entities (entity_id, entity_kind, display_name, created_by, created_at) VALUES ('nip-entity-acme', 'company', 'Acme', 'test', ?)", params![known_one]).unwrap();
        let master = NipSymbolMasterBoundary {
            symbol: "ACME".into(),
            market: "US".into(),
            exchange: "NASDAQ".into(),
            asset_class: "equity".into(),
            instrument_type: "common_stock".into(),
            tradable: true,
            status: "active".into(),
        };
        let draft = NipEntityInstrumentDraft {
            mapping_lineage_id: "lineage-acme".into(),
            revision: 1,
            entity_id: "nip-entity-acme".into(),
            tradeac_instrument_id: "tac-us-acme".into(),
            symbol: "ACME".into(),
            venue: "NASDAQ".into(),
            market: "US".into(),
            asset_class: "equity".into(),
            instrument_type: "common_stock".into(),
            review_status: "accepted".into(),
            valid_from: Some(known_one),
            valid_to: None,
            supersedes_mapping_id: None,
            reviewer: "reviewer".into(),
            reason: "issuer and listing evidence reviewed".into(),
            evidence_refs: vec!["event-1#mention-1".into()],
        };
        let first = store
            .record_nip_entity_instrument_decision_at(&draft, &master, known_one)
            .unwrap();
        assert_eq!(first.eligibility, "eligible");
        let revision = NipEntityInstrumentDraft {
            revision: 2,
            supersedes_mapping_id: Some(first.mapping_id.clone()),
            reason: "confirmed after exchange review".into(),
            ..draft.clone()
        };
        let second = store
            .record_nip_entity_instrument_decision_at(&revision, &master, known_two)
            .unwrap();
        assert_eq!(second.revision, 2);
        assert_eq!(
            store
                .list_nip_entity_instruments(
                    Some("nip-entity-acme"),
                    Some(known_one + chrono::Duration::minutes(1)),
                    false,
                    20,
                    0
                )
                .unwrap()
                .len(),
            1
        );
        assert_eq!(
            store
                .list_nip_entity_instruments(
                    Some("nip-entity-acme"),
                    Some(known_two + chrono::Duration::minutes(1)),
                    true,
                    20,
                    0
                )
                .unwrap()
                .len(),
            2
        );
        let invalid = NipEntityInstrumentDraft {
            reason: "".into(),
            ..revision
        };
        assert!(matches!(
            store.record_nip_entity_instrument_decision_at(&invalid, &master, known_two),
            Err(StoreError::InvalidNipEntityInstrumentMapping)
        ));
        let mismatched = NipSymbolMasterBoundary {
            symbol: "OTHER".into(),
            ..master
        };
        assert!(matches!(
            store.record_nip_entity_instrument_decision_at(&draft, &mismatched, known_one),
            Err(StoreError::InvalidNipEntityInstrumentMapping)
        ));
    }

    #[test]
    fn nip_equity_export_plan_requires_calendar_and_excludes_unmapped_symbols() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::open(temp.path().join("nip.duckdb")).unwrap();
        let known_at = "2026-12-01T12:00:00Z".parse().unwrap();
        store
            .connection
            .execute(
                "INSERT INTO nip_entities (entity_id, entity_kind, display_name, created_by, created_at) VALUES ('nip-entity-export', 'company', 'Export Co', 'test', ?)",
                params![known_at],
            )
            .unwrap();
        let master = NipSymbolMasterBoundary {
            symbol: "EXPT".into(),
            market: "US".into(),
            exchange: "NYSE".into(),
            asset_class: "equity".into(),
            instrument_type: "common_stock".into(),
            tradable: true,
            status: "active".into(),
        };
        let draft = NipEntityInstrumentDraft {
            mapping_lineage_id: "lineage-export".into(),
            revision: 1,
            entity_id: "nip-entity-export".into(),
            tradeac_instrument_id: "tac-us-expt".into(),
            symbol: "EXPT".into(),
            venue: "NYSE".into(),
            market: "US".into(),
            asset_class: "equity".into(),
            instrument_type: "common_stock".into(),
            review_status: "accepted".into(),
            valid_from: None,
            valid_to: None,
            supersedes_mapping_id: None,
            reviewer: "reviewer".into(),
            reason: "verified".into(),
            evidence_refs: vec!["event:export".into()],
        };
        store
            .record_nip_entity_instrument_decision_at(&draft, &master, known_at)
            .unwrap();
        let request = NipEquityExportPlanRequest {
            symbols: vec!["EXPT".into(), "MISSING".into()],
            start: NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(),
            end: NaiveDate::from_ymd_opt(2026, 12, 4).unwrap(),
            trading_days: vec![
                NaiveDate::from_ymd_opt(2026, 12, 1).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 2).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 3).unwrap(),
                NaiveDate::from_ymd_opt(2026, 12, 4).unwrap(),
            ],
            market: "US".into(),
            as_of: "2026-12-03T15:00:00Z".parse().unwrap(),
            reconstruction: false,
        };
        let plan = store.plan_nip_equity_feature_export(&request).unwrap();
        assert_eq!(plan.schema, "nip-v1");
        assert_eq!(plan.planned_rows, 4);
        assert_eq!(plan.skipped_symbols, vec!["MISSING"]);
        let exported = store
            .export_nip_equity_features(&request, temp.path())
            .unwrap();
        assert_eq!(exported.manifest.schema, "nip-v1");
        assert_eq!(exported.manifest.feature_family, "nip");
        assert_eq!(exported.manifest.rows_total, 2);
        assert_eq!(exported.manifest.files.len(), 1);
        assert_eq!(exported.manifest.files[0].snapshots.len(), 2);
        assert!(exported.manifest.files[0].path.contains("family=nip"));
        let parquet_path = Path::new(&exported.export_dir).join(&exported.manifest.files[0].path);
        let parquet_rows: i64 = store
            .connection
            .query_row(
                "SELECT COUNT(*) FROM read_parquet(?)",
                params![parquet_path.to_string_lossy().to_string()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(parquet_rows, 2);
        let repeated = store
            .export_nip_equity_features(&request, temp.path())
            .unwrap();
        assert_eq!(repeated.manifest_sha256, exported.manifest_sha256);
        assert_eq!(repeated.manifest_path, exported.manifest_path);
        let mut invalid = request;
        invalid.trading_days[1] = NaiveDate::from_ymd_opt(2026, 12, 5).unwrap();
        assert!(matches!(
            store.plan_nip_equity_feature_export(&invalid),
            Err(StoreError::InvalidNipEquityExport)
        ));
    }
}
