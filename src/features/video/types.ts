export type VideoProjectStatus = 'draft' | 'in_review' | 'ready' | 'rendering' | 'exported' | 'archived'
export type VideoEpisodeStatus = 'draft' | 'in_review' | 'ready' | 'archived'
export type VideoShotStatus = 'planned' | 'ready' | 'rendering' | 'blocked' | 'complete'

export interface VideoProject {
  project_id: string
  revision: number
  title: string
  language: string
  target_platform: string
  target_duration_ms: number | null
  audience: string | null
  style_profile: string | null
  status: VideoProjectStatus
  created_at: string
  updated_at: string
}

export interface VideoProjectDeleteResult {
  project_id: string
  deleted: boolean
  retained_global_media_and_job_history: boolean
  retention_note: string
}

export interface VideoEpisode {
  episode_id: string
  project_id: string
  revision: number
  title: string | null
  as_of: string | null
  disclosure: string | null
  status: VideoEpisodeStatus
  /** Thesis this episode was started from, when origin is 'thesis'. */
  thesis_id?: string | null
  transcript_id?: string | null
  transcript_hash?: string | null
  /** 'thesis' = thesis video; 'event' = event explainer (publish-gated). */
  origin?: 'thesis' | 'event'
  created_at: string
  updated_at: string
}

export interface VideoSourceEvent {
  event_id: string
  source_id: string
  source_native_id: string | null
  canonical_url: string | null
  content_hash: string
  content_text: string | null
  /** Optional independently retained transcript returned by Fina-Scraper. */
  transcript_text?: string | null
}

export interface VideoEvidenceRef {
  evidence_kind: 'event' | 'claim' | 'backtest' | 'thesis' | string
  evidence_id: string
  start_offset: number | null
  end_offset: number | null
  quote: string | null
}

export interface VideoNarrative {
  narrative_id: string
  episode_id: string
  revision: number
  summary: string | null
  thesis: string | null
  analysis_mode: 'human_authored' | 'deterministic_candidate' | 'model_assisted' | 'mixed' | 'thesis_backtest'
  review_status: 'draft' | 'candidate' | 'in_review' | 'approved' | 'rejected'
  derivation_run_id: string | null
  /** Thesis this narrative states, when thesis-led. */
  thesis_id?: string | null
  thesis_basis?: 'llm_verified_only' | 'provisional_fast_glance' | null
  as_of?: string | null
  /** Recorded backtests cited by this narrative. */
  backtest_ids?: string[]
  transcript_hash?: string | null
  created_at: string
  updated_at: string
}

export interface VideoStoryboard {
  storyboard_id: string
  narrative_id: string
  revision: number
  schema_version: string
  review_status: string
  /** Thesis the storyboard was built from, when thesis-led. */
  thesis_id?: string | null
  /** Recorded backtests cited by backtest slides. */
  backtest_refs?: string[]
  source_transcript_hash?: string | null
  created_at: string
  updated_at: string
}

export interface VideoScene {
  scene_id: string
  storyboard_id: string
  revision: number
  ordinal: number
  purpose: string
  narration_text: string | null
  visual_intent: string | null
  duration_ms: number | null
  created_at: string
  updated_at: string
}

export interface VideoShot {
  shot_id: string
  scene_id: string
  revision: number
  ordinal: number
  shot_type: string
  duration_ms: number
  camera_motion: string | null
  visual_prompt: string | null
  status: VideoShotStatus
  created_at: string
  updated_at: string
}

export interface VideoAudioCue {
  cue_id: string
  narration_text: string
  start_ms: number
  duration_ms: number
  status: 'not_configured' | 'ready' | 'failed'
  asset_id: string | null
}

/** Canonical immutable NIP audio-cue record, distinct from the storyboard projection above. */
export interface VideoAudioCueRecord {
  cue_id: string
  revision: number
  project_id: string
  project_revision: number
  episode_id: string
  episode_revision: number
  storyboard_id: string
  storyboard_revision: number
  scene_id: string | null
  scene_revision: number | null
  asset_id: string
  asset_revision: number
  source_text: string
  source_text_hash: string
  voice_id: string
  provider: string
  production_metadata: Record<string, unknown>
  duration_ms: number
  sample_count: number
  sample_rate: number
  channels: number
  evidence: VideoEvidenceRef[]
  created_at: string
}

export interface VideoStoryboardSlide {
  slide_id: string
  ordinal: number
  purpose: string
  scene: VideoScene
  shots: VideoShot[]
  audio_cue: VideoAudioCue
  visual_spec: VideoVisualSpec
  evidence: VideoEvidenceRef[]
}

export interface VideoStoryboardDocument {
  schema_version: 'fina-slides-v1'
  storyboard_id: string
  narrative_id: string
  source_event_id: string
  audio_provider_state: 'not_configured' | 'ready'
  slides: VideoStoryboardSlide[]
  /** Thesis the storyboard was built from, when thesis-led (revamp §d.2). */
  thesis_id?: string | null
  /** Recorded backtests cited by backtest slides. */
  backtest_refs?: string[]
  source_transcript_hash?: string | null
}

export interface VideoCapabilities {
  planning: string
  evidence_linkage: string
  deterministic_renderer: string
  mock_assets: string
  generative_video: string
  tts: string
  tts_reason?: string
  tts_engine?: string | null
  tts_fallback?: string | null
  tts_detail?: {
    ready: boolean
    blockers: string[]
    next_actions: string[]
    comfyui_url?: string | null
    nodes_present?: boolean
    tts_engine?: string | null
    tts_fallback?: string | null
    engines?: Array<{ id: string; label: string; available: boolean; blocker?: string | null }>
  }
  asr: string
  disclosure: string
}

export interface VideoAsset {
  asset_id: string
  revision: number
  asset_kind: string
  relative_path: string | null
  mime_type: string | null
  content_hash: string | null
  width: number | null
  height: number | null
  duration_ms: number | null
  provider: string
  workflow_id: string | null
  model: string | null
  reproducibility: string
  capability_state: string
  license_state: string
  job_id: string | null
  created_at: string
}

export type VideoAssetUpstreamKind = 'event' | 'claim' | 'visual_spec' | 'asset' | 'scene' | 'shot'

export interface VideoAssetLineage {
  asset_id: string
  asset_revision: number
  upstream_kind: VideoAssetUpstreamKind
  upstream_id: string
  upstream_revision: number | null
  relationship: string
  input_hash: string | null
  created_at: string
}

export interface VideoWorkflow {
  workflow_id: string
  revision: number
  capability: string
  provider_adapter: string
  schema_version: string
  model_identity: string | null
  parameters: Record<string, unknown>
  created_at: string
}

export type VideoVisualTemplate = 'evidence_card' | 'quote_card' | 'kinetic_text' | 'chart_transition' | 'caption' | 'scene_transition'
export type VideoVisualSourceKind = 'event' | 'claim' | 'transcript_span' | 'signal_snapshot' | 'backtest' | 'thesis'

export interface VideoChartPoint {
  label: string
  value_millis: number
}

export type VideoVisualPayload =
  | { kind: 'evidence_card'; title: string; body: string; disclosure?: string | null }
  | { kind: 'quote_card'; quote: string; speaker?: string | null; source_label?: string | null }
  | { kind: 'kinetic_text'; text: string }
  | { kind: 'chart_transition'; title: string; x_axis_label?: string | null; y_axis_label?: string | null; points: VideoChartPoint[] }
  | { kind: 'caption'; text: string }
  | { kind: 'scene_transition'; label?: string | null }

export interface VideoVisualSource {
  source_kind: VideoVisualSourceKind
  source_id: string
  source_revision?: number | null
  start_offset?: number | null
  end_offset?: number | null
  quote?: string | null
}

export interface VideoVisualSpec {
  spec_id: string
  revision: number
  schema_version: string
  project_id: string
  episode_id: string
  scene_id?: string | null
  shot_id?: string | null
  template: VideoVisualTemplate
  duration_ms: number
  width: number
  height: number
  fps: number
  payload: VideoVisualPayload
  sources: VideoVisualSource[]
  deterministic: boolean
  created_at: string
}

export type VideoExportKind = 'storyboard' | 'shot_list' | 'asset_requirements' | 'linkzag_scene' | 'timeline' | 'media_bundle'

export interface VideoExportFile {
  relative_path: string
  format: string
  content_hash?: string | null
  byte_size?: number | null
  mime_type?: string | null
  width?: number | null
  height?: number | null
  duration_ms?: number | null
}

export interface VideoExportManifest {
  manifest_id: string
  schema_version: string
  project_id: string
  project_revision: number
  episode_id?: string | null
  storyboard_id?: string | null
  export_kind: VideoExportKind
  deterministic: boolean
  visual_spec_ids: string[]
  asset_ids: string[]
  files: VideoExportFile[]
  evidence: VideoEvidenceRef[]
  content_hash?: string | null
  created_at: string
}

export type VideoQaStatus = 'passed' | 'warning' | 'blocked'
export type VideoQaSeverity = 'advisory' | 'blocker'

export interface VideoQaFinding {
  code: string
  severity: VideoQaSeverity
  message: string
  subject_id: string | null
  evidence: VideoEvidenceRef[]
}

export interface VideoQaReport {
  report_id: string
  project_id: string
  input_revision: number
  status: VideoQaStatus
  findings: VideoQaFinding[]
  created_at: string
}

export interface VideoTimelineClip {
  shot_id: string
  shot_revision: number
  asset_id: string | null
  asset_revision: number | null
  start_ms: number
  duration_ms: number
  evidence: VideoEvidenceRef[]
}

export interface VideoTimeline {
  timeline_id: string
  project_id: string
  revision: number
  input_revision: number
  export_revision: number
  clips: VideoTimelineClip[]
  total_duration_ms: number
  deterministic: boolean
  created_at: string
}

export interface LinkZagRenderResult {
  run_id: string
  asset: VideoAsset
  renderer: string
  renderer_revision: string
  scene_checksum: string
  scene_path_managed: boolean
  output_manifest: Record<string, unknown> | null
  state: string
  message: string
}

export interface VideoJob {
  job_id: string
  operation: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | string
  input_revision: number | null
  progress_millis: number
  cancellation_requested: boolean
  resource_estimate: Record<string, unknown> | null
  output_manifest: { asset?: VideoAsset; lineage?: VideoAssetLineage[]; [key: string]: unknown } | null
  safe_error_message: string | null
  started_at: string | null
  finished_at: string | null
  created_at: string
}
