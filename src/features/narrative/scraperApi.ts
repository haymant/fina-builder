import { getScraperTransport } from '../../api/scraperTransport'
import { toSnakeKeys } from '../../api/keyCase'
import type {
  ClaimCorroboration,
  ClaimTimelineResponse,
  NoveltyResult,
  ScraperEntitiesResponse,
  ScraperItemsResponse,
  ScraperPodcastProfileResponse,
  ScraperScheduleRecord,
  ScraperSiteProfileResponse,
  ScraperStatus,
  ScraperTranscriptListItem,
  SentimentTrend,
  SymbolFeatures,
  TriageResponse,
  WatchlistChanges,
} from './scraperTypes'

export interface FinaWorkerSchedule {
  kind: 'manual' | 'interval' | 'cron'
  timezone: string
  interval_minutes: number | null
  cron_expression: string | null
}

export interface FinaWorkerDefinition {
  worker_id: string
  display_name: string
  enabled: boolean
  schedule: FinaWorkerSchedule
  source_ids: string[]
  max_items_per_source: number
  per_source_overrides?: Record<string, unknown>
}

export interface FinaWorker extends FinaWorkerDefinition {
  revision: string
  archived_at: string | null
}

export interface FinaSiteProfileRecord {
  source_id: string
  site_kind: string
  profile_schema_version: number
  revision: string
  enabled: boolean
  archived_at: string | null
  profile: Record<string, unknown>
}

export interface FinaJobItem {
  source_id: string
  state: string
  event_id: string | null
  /** Serialized by the worker API as an object in the job item payload. */
  outcome?: { acquired?: number; event_written?: boolean; [key: string]: unknown }
  safe_error_message?: string | null
  error_code?: string | null
}

export interface FinaJob {
  job_id: string
  worker_id: string | null
  trigger_kind: string
  state: string
  items: FinaJobItem[]
  safe_error_message?: string | null
  error_code?: string | null
}

export interface FinaPage<T> {
  items: T[]
  next_cursor: string | null
}

function fromTransport<T>(value: unknown): T {
  return toSnakeKeys(value) as T
}

function call<T>(name: string, args?: unknown): Promise<T> {
  return getScraperTransport().callTool<T>(name, args).then((value) => fromTransport<T>(value))
}

function callData<T>(name: string, args?: unknown): Promise<T> {
  return call<{ data?: T }>(name, args).then((result) => {
    if (!result || result.data === undefined) throw new Error(`${name} returned an invalid response`)
    return result.data
  })
}

/**
 * Typed wrappers over the fina-scraper MCP sidecar (revamp §b, S1–S4).
 * Components never call the sidecar directly — they go through here, the
 * same way NIP data goes through `narrativeApi`. Every method rejects when
 * the sidecar is down; callers render that as "sidecar unavailable" and
 * keep showing the NIP-side data they already have. No tier or
 * review_status is computed here; the lake rows carry them.
 */
export const scraperApi = {
  /** S3: latest run + lake counts + schedules (each with last/next run) + today's budgets. */
  scrapeStatus: (runId?: string) =>
    call<ScraperStatus>('scrape_status', runId ? { run_id: runId } : {}),
  /** Read the complete versioned SiteConfig JSON document. */
  scrapeSiteProfile: (siteId: string) =>
    call<ScraperSiteProfileResponse>('get_site_profile', { site_id: siteId }),
  /** Validate a complete SiteConfig without writing it. */
  validateSiteProfile: (profileJson: string) =>
    call<{ status: string; schema_version?: number; site_id?: string; error?: string }>('validate_site_profile', { profile_json: profileJson }),
  /** Save a complete profile under optimistic concurrency with a recoverable YAML backup. */
  saveSiteProfile: (args: { siteId: string; expectedSha256: string; profileJson: string }) =>
    call<ScraperSiteProfileResponse>('save_site_profile', { site_id: args.siteId, expected_sha256: args.expectedSha256, profile_json: args.profileJson }),
  /** Create a validated complete profile. */
  createSiteProfile: (profileJson: string) =>
    call<ScraperSiteProfileResponse>('create_site_profile', { profile_json: profileJson }),
  /** Reversibly archive a profile using its current revision. */
  archiveSiteProfile: (args: { siteId: string; expectedSha256: string; confirm: boolean }) =>
    call<ScraperSiteProfileResponse>('archive_site_profile', { site_id: args.siteId, expected_sha256: args.expectedSha256, confirm: args.confirm }),
  /** Update only supported profile fields, guarded by the previously read revision hash. */
  updateScrapeSiteProfile: (args: { siteId: string; expectedSha256: string; pollIntervalMin: number; politenessDelayMs: number; transcriptSelector: string; asrEnabled: boolean; asrModel: string; asrLanguage: string; asrInitialPrompt: string }) =>
    call<ScraperPodcastProfileResponse>('scrape_site_profile', {
      site_id: args.siteId,
      expected_sha256: args.expectedSha256,
      poll_interval_min: args.pollIntervalMin,
      politeness_delay_ms: args.politenessDelayMs,
      transcript_selector: args.transcriptSelector,
      asr_enabled: args.asrEnabled,
      asr_model: args.asrModel,
      asr_language: args.asrLanguage,
      asr_initial_prompt: args.asrInitialPrompt,
    }),
  /** Record (create/update) a schedule. The MCP records it; it does not execute it. */
  scrapeSchedule: (args: { siteId: string; pollIntervalMin: number; enabled?: boolean; llmDailyBudget?: number; thesisDailyBudget?: number }) =>
    call<ScraperScheduleRecord>('scrape_schedule', {
      site_id: args.siteId,
      poll_interval_min: args.pollIntervalMin,
      enabled: args.enabled,
      llm_daily_budget: args.llmDailyBudget,
      thesis_daily_budget: args.thesisDailyBudget,
    }),
  /** Run a scrape now for the given sites (default: all enabled sites). */
  scrapeTrigger: (args: { sites?: string[]; force?: boolean } = {}) =>
    call<Record<string, unknown>>('scrape_trigger', { sites: args.sites, force: args.force }),
  /** Backload history (default 90 days, max 180); dryRun lists windows and writes nothing. */
  scrapeBackload: (args: { days?: number; sites?: string[]; dryRun?: boolean; endDate?: string } = {}) =>
    call<Record<string, unknown>>('scrape_backload', {
      days: args.days,
      sites: args.sites,
      dry_run: args.dryRun,
      end_date: args.endDate,
    }),
  /** Per-entity aggregation at as_of, optionally with the last-3-bucket trend. */
  queryEntities: (args: { asOf: string; entity?: string; ticker?: string; start?: string; limit?: number; bucket?: string; includeTrend?: boolean; llmVerifiedOnly?: boolean } = { asOf: '' }) =>
    call<ScraperEntitiesResponse>('query_entities', {
      as_of: args.asOf,
      entity: args.entity,
      ticker: args.ticker,
      start: args.start,
      limit: args.limit ?? 50,
      bucket: args.bucket ?? '1h',
      include_trend: args.includeTrend ?? true,
      llm_verified_only: args.llmVerifiedOnly,
    }),
  /** Temporal source-item read; this never mutates the scraper lake. */
  queryItems: (args: { asOf: string; end?: string; siteId?: string; entity?: string; start?: string; limit?: number; includeBody?: boolean }) =>
    call<ScraperItemsResponse>('query_items', {
      as_of: args.asOf,
      end: args.end,
      site_id: args.siteId,
      entity: args.entity,
      start: args.start,
      limit: args.limit ?? 50,
      include_body: args.includeBody ?? false,
    }),
  /** Hourly sentiment buckets + z-score vs the 30d baseline for one entity/ticker. */
  querySentimentTrend: (args: { asOf: string; entity?: string; ticker?: string; bucket?: string; windowHours?: number; baselineDays?: number }) =>
    call<SentimentTrend>('query_sentiment_trend', {
      as_of: args.asOf,
      entity: args.entity,
      ticker: args.ticker,
      bucket: args.bucket ?? '1h',
      window_hours: args.windowHours ?? 24,
      baseline_days: args.baselineDays ?? 30,
    }),
  /** Burst ratio + first-seen for one entity/ticker/topic. */
  queryNovelty: (args: { asOf: string; entity?: string; ticker?: string; topic?: string; windowMin?: number }) =>
    call<NoveltyResult>('query_novelty', {
      as_of: args.asOf,
      entity: args.entity,
      ticker: args.ticker,
      topic: args.topic,
      window_min: args.windowMin ?? 60,
    }),
  /** Sentiment/mention deltas between two as_ofs, per ticker. */
  queryWatchlistChanges: (args: { tickers: string[]; asOfPrev: string; asOfNow: string; includeFastGlance?: boolean }) =>
    call<WatchlistChanges>('query_watchlist_changes', {
      tickers: args.tickers,
      as_of_prev: args.asOfPrev,
      as_of_now: args.asOfNow,
      include_fast_glance: args.includeFastGlance ?? true,
    }),
  /** S2: ranked deep-dive candidates + rejected_count/rejected_reasons. */
  queryTriage: (args: { asOf: string; entity?: string; tickers?: string[]; windowHours?: number; baselineDays?: number }) =>
    call<TriageResponse>('query_triage', {
      as_of: args.asOf,
      entity: args.entity,
      tickers: args.tickers,
      window_hours: args.windowHours ?? 24,
      baseline_days: args.baselineDays ?? 30,
    }),
  /** Same claim over time, ordered by published_at. */
  queryClaimTimeline: (args: { asOf: string; subject: string; predicate: string; windowDays?: number }) =>
    call<ClaimTimelineResponse>('query_claim_timeline', {
      as_of: args.asOf,
      subject: args.subject,
      predicate: args.predicate,
      window_days: args.windowDays ?? 30,
    }),
  /** Agreeing sources + contradicting claims for one claim. */
  queryClaimCorroboration: (args: { asOf: string; claimId?: string; subject?: string; predicate?: string; object?: string }) =>
    call<ClaimCorroboration>('query_claim_corroboration', {
      as_of: args.asOf,
      claim_id: args.claimId,
      subject: args.subject,
      predicate: args.predicate,
      object: args.object,
    }),
  /** Claims for a subject, optionally with per-claim corroboration counts. */
  queryClaims: (args: { asOf: string; subject?: string; predicate?: string; limit?: number; corroboration?: boolean; llmVerifiedOnly?: boolean; reviewStatus?: string }) =>
    call<{ claims: Array<Record<string, unknown>>; n: number }>('query_claims', {
      as_of: args.asOf,
      subject: args.subject,
      predicate: args.predicate,
      limit: args.limit ?? 20,
      corroboration: args.corroboration ?? false,
      llm_verified_only: args.llmVerifiedOnly,
      review_status: args.reviewStatus,
    }),
  /** S1: narrative feature vector for one symbol at as_of, per tier. */
  querySymbolFeatures: (args: { symbol: string; asOf: string; bucket?: string }) =>
    call<SymbolFeatures>('query_symbol_features', {
      symbol: args.symbol,
      as_of: args.asOf,
      bucket: args.bucket ?? '1d',
    }),
  /** S4: transcripts the scraper wrote (one row per thesis). */
  listScraperTranscripts: () =>
    call<{ transcripts: ScraperTranscriptListItem[]; n: number }>('list_transcripts'),
  /** S4: one transcript (structured record + Markdown). */
  getScraperTranscript: (thesisId: string) =>
    call<Record<string, unknown>>('get_transcript', { thesis_id: thesisId }),

  listNarrativeEvents: () =>
    call<{ events: Array<{ event_id: string; title?: string | null; source_id: string }> }>('list_narrative_events', {}),
  buildNarrativeFeatures: (args: { buildId: string; eventIds: string[]; featureFamilies: string[]; idempotencyKey: string }) =>
    call<{ build_id: string; state: string; results: Array<Record<string, unknown>> }>('build_narrative_features', {
      build_id: args.buildId,
      event_ids: args.eventIds,
      feature_families: args.featureFamilies,
      idempotency_key: args.idempotencyKey,
    }),
  latestNarrativeFeatures: () =>
    call<{ build_id: string; state: string; results: Array<{ family: string; state: string; event_ids?: string[]; provenance?: unknown; values?: unknown }> } | null>('latest_narrative_features', {}),
  listNarrativeFeatureSets: () =>
    call<Array<{ feature_set_id: string; display_name: string; description?: string | null; version: number; revision_hash: string; feature_keys: string[] }>>('list_narrative_feature_sets', {}),
  saveNarrativeFeatureSet: (args: { featureSetId: string; displayName: string; description?: string; featureKeys: string[]; expectedRevision?: string }) =>
    call<{ feature_set_id: string; display_name: string; description?: string | null; version: number; revision_hash: string; feature_keys: string[] }>('save_narrative_feature_set', {
      feature_set_id: args.featureSetId, display_name: args.displayName, description: args.description,
      feature_keys: args.featureKeys, expected_revision: args.expectedRevision,
    }),
  listFinaWorkers: () =>
    call<Array<{ worker_id: string; display_name: string; revision_hash: string; enabled: boolean }>>('list_fina_workers', {}),
  listCanonicalSiteProfiles: () =>
    callData<FinaSiteProfileRecord[]>('list_site_profiles', {}),
  getCanonicalSiteProfile: (sourceId: string) =>
    callData<FinaSiteProfileRecord>('get_site_profile', { source_id: sourceId }),
  createCanonicalSiteProfile: (profileJson: string) =>
    callData<FinaSiteProfileRecord>('create_site_profile', { profile_json: profileJson }),
  saveCanonicalSiteProfile: (args: { sourceId: string; siteKind: string; profileSchemaVersion: number; enabled: boolean; expectedRevision?: string; profileJson: string }) =>
    callData<FinaSiteProfileRecord>('save_site_profile', {
      source_id: args.sourceId,
      site_kind: args.siteKind,
      profile_schema_version: args.profileSchemaVersion,
      enabled: args.enabled,
      ...(args.expectedRevision ? { expected_revision: args.expectedRevision } : {}),
      profile_json: args.profileJson,
    }),
  archiveCanonicalSiteProfile: (args: { sourceId: string; expectedRevision: string; confirm: boolean }) =>
    callData<FinaSiteProfileRecord>('archive_canonical_site_profile', {
      source_id: args.sourceId,
      expected_revision: args.expectedRevision,
      confirm: args.confirm,
    }),
  listWorkers: (limit = 200) =>
    callData<FinaPage<FinaWorker>>('workers__list', { limit }),
  listJobs: (limit = 200) =>
    callData<FinaPage<FinaJob>>('jobs__list', { limit }),
  createWorker: (args: { worker: FinaWorkerDefinition; idempotencyKey: string }) =>
    callData<FinaWorker>('workers__create', { worker: args.worker, idempotency_key: args.idempotencyKey }),
  updateWorker: (args: { workerId: string; expectedRevision: string; idempotencyKey: string; worker: FinaWorkerDefinition }) =>
    callData<FinaWorker>('workers__update', {
      worker_id: args.workerId,
      expected_revision: args.expectedRevision,
      idempotency_key: args.idempotencyKey,
      worker: args.worker,
    }),
  archiveWorker: (args: { workerId: string; expectedRevision: string; confirm: boolean }) =>
    callData<FinaWorker>('workers__delete', { worker_id: args.workerId, expected_revision: args.expectedRevision, confirm: args.confirm }),
  runWorkerNow: (args: { workerId: string; expectedRevision: string; idempotencyKey: string; asOf?: string; since?: string }) =>
    callData<Record<string, unknown>>('workers__run_now', {
      worker_id: args.workerId,
      expected_revision: args.expectedRevision,
      idempotency_key: args.idempotencyKey,
      ...(args.asOf ? { as_of: args.asOf } : {}),
      ...(args.since ? { since: args.since } : {}),
    }),
  createResearchExperiment: (args: Record<string, unknown>) =>
    call<Record<string, unknown>>('create_research_experiment', args),
  runResearchSimulation: (experimentId: string) =>
    call<Record<string, unknown>>('run_research_simulation', { experiment_id: experimentId }),
  getResearchExperiment: (experimentId: string) =>
    call<Record<string, unknown> | null>('get_research_experiment', { experiment_id: experimentId }),
}
