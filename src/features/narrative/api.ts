import { nip } from '../../api/nipTransport'
import { toSnakeKeys } from '../../api/keyCase'
import type { NipAcquisitionJob, NipAcquisitionSourceBinding, NipAcquisitionSubmission, NipCanonicalEntity, NipEntityInstrumentMapping, NipEntityMention, NipEvent, NipFeatureSnapshot, NipSymbolMasterBoundary } from './types'
import type { NipAgentNarrativeGraphImport, NipAsrStatus, NipBacktestEvidence, NipCapabilities, NipClaim, NipComfyWorkspaceReport, NipEditorialCandidate, NipEditorialReviewAudit, NipEpisodeEventLookup, NipEmbeddingManifest, NipEpisodePage, NipEtfMapping, NipEventSearchPage, NipExtractionStatus, NipHealth, NipMediaArtifact, NipNarrativeCluster, NipNarrativeGraph, NipNarrativeSignalSnapshot, NipPodcastEpisode, NipPodcastSubscription, NipProviderConsent, NipProviderStatus, NipResourceStatus, NipSemanticResult, NipSource, NipSourceKind, NipSourceState, NipThesis, NipTranscript, NipTranscriptionJob } from './types'

function fromTransport<T>(value: unknown): T {
  return toSnakeKeys(value) as T
}

function normalizeTranscriptionJob(value: unknown): NipTranscriptionJob {
  const row = fromTransport<Record<string, unknown>>(value)
  const status = typeof row.status === 'string' ? row.status : ''
  const stage = typeof row.stage === 'string' ? row.stage : typeof row.step === 'string' ? row.step : status
  const state = typeof row.state === 'string' ? row.state : status === 'completed' ? 'transcribed' : status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : stage === 'queued' ? 'queued' : stage === 'downloading_audio' ? 'download' : stage === 'committed' ? 'transcribe' : stage
  const createdAt = typeof row.created_at === 'string' ? row.created_at : new Date().toISOString()
  const startedAt = typeof row.started_at === 'string' ? row.started_at : createdAt
  const audioDurationMs = typeof row.audio_duration_ms === 'number' ? row.audio_duration_ms : null
  const warnings = Array.isArray(row.warnings) ? row.warnings.filter((item): item is string => typeof item === 'string') : []
  const events = Array.isArray(row.events) ? row.events as NipTranscriptionJob['events'] : []
  return {
    job_id: typeof row.job_id === 'string' ? row.job_id : '',
    source_id: typeof row.source_id === 'string' ? row.source_id : '',
    source_native_id: typeof row.source_native_id === 'string' ? row.source_native_id : null,
    canonical_url: typeof row.canonical_url === 'string' ? row.canonical_url : null,
    title: typeof row.title === 'string' ? row.title : null,
    state,
    step: stage,
    detail: typeof row.detail === 'string' ? row.detail : typeof row.safe_error_message === 'string' ? row.safe_error_message : null,
    error_code: typeof row.error_code === 'string' ? row.error_code : typeof row.safe_error_code === 'string' ? row.safe_error_code : null,
    error_message: typeof row.error_message === 'string' ? row.error_message : typeof row.safe_error_message === 'string' ? row.safe_error_message : null,
    audio_bytes: typeof row.audio_bytes === 'number' ? row.audio_bytes : typeof row.audio_size_bytes === 'number' ? row.audio_size_bytes : null,
    audio_content_type: typeof row.audio_content_type === 'string' ? row.audio_content_type : null,
    audio_path: typeof row.audio_path === 'string' ? row.audio_path : null,
    audio_url_path: typeof row.audio_url_path === 'string' ? row.audio_url_path : null,
    audio_duration_seconds: typeof row.audio_duration_seconds === 'number' ? row.audio_duration_seconds : audioDurationMs === null ? null : audioDurationMs / 1000,
    chunks_total: typeof row.chunks_total === 'number' ? row.chunks_total : typeof row.chunk_total === 'number' ? row.chunk_total : null,
    chunks_completed: typeof row.chunks_completed === 'number' ? row.chunks_completed : typeof row.chunk_index === 'number' ? row.chunk_index : 0,
    transcript_characters: typeof row.transcript_characters === 'number' ? row.transcript_characters : null,
    transcript_preview: typeof row.transcript_preview === 'string' ? row.transcript_preview : null,
    transcript_path: typeof row.transcript_path === 'string' ? row.transcript_path : null,
    event_id: typeof row.event_id === 'string' ? row.event_id : null,
    warnings,
    started_at: startedAt,
    updated_at: typeof row.updated_at === 'string' ? row.updated_at : createdAt,
    finished_at: typeof row.finished_at === 'string' ? row.finished_at : null,
    events,
  }
}

export const narrativeApi = {
  health: async () => fromTransport<NipHealth>(await nip.callTool('health')),
  capabilities: async () => fromTransport<NipCapabilities>(await nip.callTool('capabilities')),
  getEvent: (eventId: string) => nip.callTool('get_event', { event_id: eventId }).then((value) => fromTransport<NipEvent>(value)),
  searchEvents: (args: { text?: string; sourceId?: string; asOf?: string; cursor?: string; limit?: number } = {}) =>
    nip.callTool('search_events', {
      text: args.text,
      source_id: args.sourceId,
      as_of: args.asOf,
      cursor: args.cursor,
      limit: args.limit ?? 50,
    }).then((value) => fromTransport<NipEventSearchPage>(value)),
  /** External-agent read route: canonical evidence search stays behind NIP. */
  agentSearchEvidence: (args: { text?: string; sourceId?: string; asOf?: string; cursor?: string; limit?: number } = {}) =>
    nip.callTool('agent_search_evidence', {
      text: args.text,
      source_id: args.sourceId,
      as_of: args.asOf,
      cursor: args.cursor,
      limit: args.limit ?? 50,
    }).then((value) => fromTransport<NipEventSearchPage>(value)),
  listClaims: () => nip.callTool('list_claims').then((value) => fromTransport<NipClaim[]>(value)),
  reviewNipClaim: (args: { claimId: string; reviewStatus: 'accepted' | 'rejected' | 'correction_requested'; reviewer: string; reason?: string }) =>
    nip.callTool('review_nip_claim', {
      claim_id: args.claimId,
      review_status: args.reviewStatus,
      reviewer: args.reviewer,
      reason: args.reason,
    }).then((value) => fromTransport<{ claim_id: string; review_status: string; appended: boolean }>(value)),
  listNipEntityInstruments: (args: { entityId?: string; asOf?: string; includeHistory?: boolean; limit?: number; offset?: number } = {}) =>
    nip.callTool('list_nip_entity_instruments', {
      entity_id: args.entityId,
      as_of: args.asOf,
      include_history: args.includeHistory ?? false,
      limit: args.limit ?? 100,
      offset: args.offset ?? 0,
    }).then((value) => fromTransport<NipEntityInstrumentMapping[]>(value)),
  recordNipEntityInstrumentDecision: (args: { mappingLineageId: string; revision: number; entityId: string; tradeacInstrumentId: string; symbol: string; venue: string; market: string; assetClass: string; instrumentType: string; reviewStatus: 'pending' | 'accepted' | 'rejected'; validFrom?: string | null; validTo?: string | null; supersedesMappingId?: string | null; reviewer: string; reason: string; evidenceRefs?: string[]; symbolMaster: NipSymbolMasterBoundary }) =>
    nip.callTool('record_nip_entity_instrument_decision', {
      mapping_lineage_id: args.mappingLineageId, revision: args.revision, entity_id: args.entityId, tradeac_instrument_id: args.tradeacInstrumentId,
      symbol: args.symbol, venue: args.venue, market: args.market, asset_class: args.assetClass, instrument_type: args.instrumentType,
      review_status: args.reviewStatus, valid_from: args.validFrom, valid_to: args.validTo, supersedes_mapping_id: args.supersedesMappingId,
      reviewer: args.reviewer, reason: args.reason, evidence_refs: args.evidenceRefs ?? [], symbol_master: args.symbolMaster,
    }).then((value) => fromTransport<NipEntityInstrumentMapping>(value)),
  listNipEntityMentions: (args: { unresolvedOnly?: boolean; limit?: number } = {}) =>
    nip.callTool('list_nip_entity_mentions', { unresolved_only: args.unresolvedOnly ?? true, limit: args.limit ?? 100 }).then((value) => fromTransport<NipEntityMention[]>(value)),
  listNipEntities: (limit = 100) =>
    nip.callTool('list_nip_entities', { limit }).then((value) => fromTransport<NipCanonicalEntity[]>(value)),
  reviewNipEntityMention: (args: { mentionId: string; decisionKind: 'resolve' | 'reject'; reviewer: string; reason: string; entityId?: string; entityKind?: string; displayName?: string }) =>
    nip.callTool('review_nip_entity_mention', {
      mention_id: args.mentionId, decision_kind: args.decisionKind, reviewer: args.reviewer, reason: args.reason,
      entity_id: args.entityId, entity_kind: args.entityKind, display_name: args.displayName,
    }).then((value) => fromTransport<NipCanonicalEntity | null>(value)),
  computeNipFeatureSnapshot: (args: { entityId: string; windowStart: string; windowEnd: string; asOf: string }) =>
    nip.callTool('compute_nip_feature_snapshot', {
      entity_id: args.entityId, window_start: args.windowStart, window_end: args.windowEnd, as_of: args.asOf,
    }).then((value) => fromTransport<NipFeatureSnapshot>(value)),
  listNipFeatureSnapshots: (entityId: string, limit = 20) =>
    nip.callTool('list_nip_feature_snapshots', { entity_id: entityId, limit }).then((value) => fromTransport<NipFeatureSnapshot[]>(value)),
  listPodcastSubscriptions: () => nip.callTool('list_podcast_subscriptions').then((value) => fromTransport<NipPodcastSubscription[]>(value)),
  refreshDuePodcastFeeds: () => nip.callTool('refresh_podcast_feeds').then((value) => fromTransport<{ results: Array<Record<string, unknown>> }>(value)),
  listPodcastEpisodes: (sourceId: string) => nip.callTool('list_podcast_episodes', { source_id: sourceId }).then((value) => fromTransport<NipPodcastEpisode[]>(value)),
  listEpisodePage: (args: { sourceId?: string; titleContains?: string; sort?: string; limit?: number; offset?: number } = {}) =>
    nip.callTool('list_episode_page', {
      source_id: args.sourceId,
      title_contains: args.titleContains,
      sort: args.sort,
      limit: args.limit ?? 50,
      offset: args.offset ?? 0,
    }).then((value) => fromTransport<NipEpisodePage>(value)),
  subscribePodcastFeed: (args: { sourceId: string; feedUrl: string; showName: string; rightsStatement: string; userConfirmedRights: boolean }) =>
    nip.callTool('subscribe_podcast_feed', {
      source_id: args.sourceId,
      feed_url: args.feedUrl,
      show_name: args.showName,
      rights_statement: args.rightsStatement,
      user_confirmed_rights: args.userConfirmedRights,
    }).then((value) => fromTransport<Record<string, unknown>>(value)),
  listSources: (includeRemoved = true) => nip.callTool('list_sources', { include_removed: includeRemoved }).then((value) => fromTransport<NipSource[]>(value)),
  listAcquisitionSourceBindings: () => nip.callTool('list_acquisition_source_bindings').then((value) => fromTransport<NipAcquisitionSourceBinding[]>(value)),
  bindAcquisitionSource: (args: { workerSiteId: string; sourceId: string; reviewedBy: string; reviewNote?: string }) =>
    nip.callTool('bind_acquisition_source', {
      worker_site_id: args.workerSiteId,
      source_id: args.sourceId,
      reviewed_by: args.reviewedBy,
      review_note: args.reviewNote,
      user_confirmed: true,
    }).then((value) => fromTransport<{ worker_site_id: string; state: string }>(value)),
  unbindAcquisitionSource: (args: { workerSiteId: string; reviewedBy: string; reviewNote?: string }) =>
    nip.callTool('unbind_acquisition_source', {
      worker_site_id: args.workerSiteId,
      reviewed_by: args.reviewedBy,
      review_note: args.reviewNote,
      user_confirmed: true,
    }).then((value) => fromTransport<{ worker_site_id: string; state: string }>(value)),
  triggerNipAcquisition: (sourceId: string) =>
    nip.callTool('trigger_nip_acquisition', { source_id: sourceId }).then((value) => fromTransport<NipAcquisitionSubmission>(value)),
  listAcquisitionJobs: (sourceId?: string, limit = 25) =>
    nip.callTool('list_acquisition_jobs', { source_id: sourceId, limit }).then((value) => fromTransport<NipAcquisitionJob[]>(value)),
  createSource: (args: { sourceId: string; kind: NipSourceKind; displayName: string; locator?: string | null; rightsStatement: string; userConfirmedRights: boolean; topics?: string[]; pollIntervalMinutes?: number; perScanLimit?: number; notes?: string }) =>
    nip.callTool('create_source', {
      source_id: args.sourceId,
      kind: args.kind,
      display_name: args.displayName,
      locator: args.locator ?? undefined,
      rights_statement: args.rightsStatement,
      user_confirmed_rights: args.userConfirmedRights,
      topics: args.topics,
      poll_interval_minutes: args.pollIntervalMinutes,
      per_scan_limit: args.perScanLimit,
      notes: args.notes,
    }).then((value) => fromTransport<NipSource>(value)),
  updateSource: (args: { sourceId: string; displayName?: string; locator?: string; rightsStatement?: string; topics?: string[]; perScanLimit?: number; pollIntervalMinutes?: number; sync?: boolean }) =>
    nip.callTool('update_source', {
      source_id: args.sourceId,
      display_name: args.displayName,
      locator: args.locator,
      rights_statement: args.rightsStatement,
      topics: args.topics,
      per_scan_limit: args.perScanLimit,
      poll_interval_minutes: args.pollIntervalMinutes,
      sync: args.sync,
    }).then((value) => fromTransport<NipSource>(value)),
  setSourceState: (sourceId: string, state: NipSourceState) => nip.callTool('set_source_state', { source_id: sourceId, state }).then((value) => fromTransport<NipSource>(value)),
  setPodcastSubscriptionState: (sourceId: string, state: NipSourceState) => nip.callTool('set_podcast_subscription_state', { source_id: sourceId, state }).then((value) => fromTransport<{ source_id: string; state: string }>(value)),
  deleteSource: (sourceId: string) => nip.callTool('delete_source', { source_id: sourceId, user_confirmed: true }).then((value) => fromTransport<{ source_id: string; deleted: boolean }>(value)),
  transcribePodcastEpisode: (args: { sourceId: string; sourceNativeId?: string | null; canonicalUrl?: string | null }) =>
    nip.callTool('transcribe_podcast_episode', {
      source_id: args.sourceId,
      source_native_id: args.sourceNativeId,
      canonical_url: args.canonicalUrl,
    }).then((value) => normalizeTranscriptionJob(value)),
  asrStatus: () => nip.callTool('nip_asr_status').then((value) => fromTransport<NipAsrStatus>(value)),
  ensureComfyWorkspace: () => nip.callTool('ensure_comfy_workspace').then((value) => fromTransport<NipComfyWorkspaceReport>(value)),
  findPodcastEpisodeEvent: (args: { sourceId: string; sourceNativeId?: string | null; canonicalUrl?: string | null }) =>
    nip.callTool('find_podcast_episode_event', {
      source_id: args.sourceId,
      source_native_id: args.sourceNativeId,
      canonical_url: args.canonicalUrl,
    }).then((value) => {
      const payload = fromTransport<unknown>(value)
      if (payload && typeof payload === 'object' && 'event' in payload) return payload as NipEpisodeEventLookup
      return { event: payload as NipEvent | null }
    }),
  startPodcastTranscription: (args: { sourceId: string; sourceNativeId?: string | null; canonicalUrl?: string | null }) =>
    nip.callTool('start_podcast_transcription', {
      source_id: args.sourceId,
      source_native_id: args.sourceNativeId,
      canonical_url: args.canonicalUrl,
    }).then((value) => normalizeTranscriptionJob(value)),
  podcastTranscriptionStatus: (jobId: string) =>
    nip.callTool('podcast_transcription_status', { job_id: jobId }).then((value) => normalizeTranscriptionJob(value)),
  listPodcastTranscriptionJobs: (sourceId?: string, limit = 20) =>
    nip.callTool('list_podcast_transcription_jobs', { source_id: sourceId, limit }).then((value) => (fromTransport<unknown[]>(value) ?? []).map(normalizeTranscriptionJob)),
  cancelPodcastTranscription: (jobId: string) =>
    nip.callTool('cancel_podcast_transcription', { job_id: jobId }).then((value) => normalizeTranscriptionJob(value)),
  deletePodcastTranscriptionJob: (jobId: string, deleteArtifacts = true) =>
    nip.callTool('delete_podcast_transcription_job', { job_id: jobId, delete_artifacts: deleteArtifacts }).then((value) => fromTransport<{ removed: boolean }>(value)),
  listMediaArtifacts: (limit = 50) =>
    nip.callTool('list_media_artifacts', { limit }).then((value) => fromTransport<NipMediaArtifact[]>(value)),
  deleteMediaArtifact: (jobId: string, name: string) =>
    nip.callTool('delete_media_artifact', { job_id: jobId, name }).then((value) => fromTransport<{ removed: boolean }>(value)),
  semanticSearch: (text: string, limit = 20) => nip.callTool('semantic_search', { text, limit }).then((value) => fromTransport<NipSemanticResult[]>(value)),
  rebuildSemanticIndex: () => nip.callTool('rebuild_semantic_index').then((value) => fromTransport<NipEmbeddingManifest>(value)),
  rebuildNarrativeClusters: () => nip.callTool('rebuild_narrative_clusters').then((value) => fromTransport<NipNarrativeCluster[]>(value)),
  listNarrativeClusters: () => nip.callTool('list_narrative_clusters').then((value) => fromTransport<NipNarrativeCluster[]>(value)),
  rebuildNarrativeGraph: () => nip.callTool('rebuild_narrative_graph').then((value) => fromTransport<NipNarrativeGraph>(value)),
  listNarrativeGraph: () => nip.callTool('list_narrative_graph').then((value) => fromTransport<NipNarrativeGraph | null>(value)),
  resourceStatus: () => nip.callTool('nip_resource_status').then((value) => fromTransport<NipResourceStatus>(value)),
  extractionStatus: () => nip.callTool('nip_extraction_status').then((value) => fromTransport<NipExtractionStatus>(value)),
  providerStatus: () => nip.callTool('nip_provider_status').then((value) => fromTransport<NipProviderStatus>(value)),
  grantRemoteConsent: (args: { actor?: string; reason?: string } = {}) =>
    nip.callTool('nip_grant_remote_consent', { actor: args.actor ?? 'local-user', reason: args.reason }).then((value) => fromTransport<NipProviderConsent>(value)),
  revokeRemoteConsent: (args: { actor?: string; reason?: string } = {}) =>
    nip.callTool('nip_revoke_remote_consent', { actor: args.actor ?? 'local-user', reason: args.reason }).then((value) => fromTransport<NipProviderConsent>(value)),
  extractClaimsFromEvent: (eventId: string) => nip.callTool('extract_claims_from_event', { event_id: eventId }).then((value) => fromTransport<{ extraction_run_id: string; model: string; claims_count: number; entity_candidates_count: number; entity_candidates_require_review: boolean }>(value)),
  buildAgentNarrativeGraph: (payload: NipAgentNarrativeGraphImport | Record<string, unknown>) =>
    nip.callTool('build_agent_narrative_graph', payload).then((value) => fromTransport<{ analysis: Record<string, unknown>; claims: NipClaim[]; graph: NipNarrativeGraph }>(value)),
  listEditorialReviewAudit: (candidateId: string) => nip.callTool('list_editorial_review_audit', { candidate_id: candidateId }).then((value) => fromTransport<NipEditorialReviewAudit[]>(value)),
  signalSnapshot: (asOf?: string) => nip.callTool('narrative_signal_snapshot', { as_of: asOf }).then((value) => fromTransport<NipNarrativeSignalSnapshot>(value)),
  listEtfMappings: () => nip.callTool('list_etf_mappings').then((value) => fromTransport<NipEtfMapping[]>(value)),
  saveEtfMapping: (mapping: NipEtfMapping) => nip.callTool('save_etf_mapping', { mapping }).then((value) => fromTransport<NipEtfMapping>(value)),
  listEditorialCandidates: () => nip.callTool('list_editorial_candidates').then((value) => fromTransport<NipEditorialCandidate[]>(value)),
  reviewEditorialCandidate: (args: { candidateId: string; status: string; reason: string; reviewer: string; reviewedAt: string }) => nip.callTool('review_editorial_candidate', { candidate_id: args.candidateId, status: args.status, reason: args.reason, reviewer: args.reviewer, reviewed_at: args.reviewedAt }),
  // Thesis / transcript / backtest records (revamp F2 §c.5). The store
  // enforces the provisional gate: save_thesis refuses a
  // provisional_fast_glance thesis past draft, and save_transcript refuses
  // to write a transcript for one. The UI mirrors the gate; it never is the gate.
  listTheses: () => nip.callTool('list_theses').then((value) => fromTransport<NipThesis[]>(value)),
  getThesis: (thesisId: string) => nip.callTool('get_thesis', { thesis_id: thesisId }).then((value) => fromTransport<NipThesis>(value)),
  saveThesis: (thesis: NipThesis) => nip.callTool('save_thesis', { thesis }).then((value) => fromTransport<NipThesis>(value)),
  listTranscripts: (thesisId: string) => nip.callTool('list_transcripts', { thesis_id: thesisId }).then((value) => fromTransport<NipTranscript[]>(value)),
  getTranscript: (transcriptId: string) => nip.callTool('get_transcript', { transcript_id: transcriptId }).then((value) => fromTransport<NipTranscript>(value)),
  saveTranscript: (transcript: NipTranscript) => nip.callTool('save_transcript', { transcript }).then((value) => fromTransport<NipTranscript>(value)),
  listBacktestEvidence: (thesisId: string) => nip.callTool('list_backtest_evidence', { thesis_id: thesisId }).then((value) => fromTransport<NipBacktestEvidence[]>(value)),
  getBacktestEvidence: (backtestId: string) => nip.callTool('get_backtest_evidence', { backtest_id: backtestId }).then((value) => fromTransport<NipBacktestEvidence>(value)),
  saveBacktestEvidence: (evidence: NipBacktestEvidence) => nip.callTool('save_backtest_evidence', { backtest: evidence }).then((value) => fromTransport<NipBacktestEvidence>(value)),
}
