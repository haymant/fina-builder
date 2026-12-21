import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Activity, AlertCircle, ArrowLeft, BarChart3, BookOpen, CheckCircle2, ChevronRight, Circle, Clapperboard, Clock3, Database, FileText, ListChecks, Network, RefreshCw, Search, ShieldCheck, Sparkles, WifiOff } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { createHttpTransport } from '@rigai/assistant-ui/http'
import { createTauriTransport } from '@rigai/assistant-ui/tauri'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import { AsrReadiness, CachedMediaPanel, JobProgress, TranscriptionActivity } from './TranscriptionReview'
import { NarrativeGraphChart } from './NarrativeGraphChart'
import { DirectLocalSettingsPanel } from './DirectLocalSettingsPanel'
import { relationshipName } from '../graph'
import { jobIsActive } from '../jobs'
import { narrativeRepository } from '../repository'
import type { NarrativeEvidencePage, NarrativeEvidenceRecord } from '../repository'
import type { ScraperStatus } from '../scraperTypes'
import type { WatchlistChanges } from '../scraperTypes'
import { nipMediaBaseUrl } from '../../../api/nipTransport'
import type { NipAsrStatus, NipCapabilities, NipClaim, NipEditorialCandidate, NipEtfMapping, NipEvent, NipExtractionStatus, NipHealth, NipMediaArtifact, NipNarrativeCluster, NipNarrativeGraph, NipPodcastEpisode, NipPodcastSubscription, NipProviderStatus, NipResourceStatus, NipSource, NipThesis, NipTranscriptionJob } from '../types'
import { reviewStatusLabel, tierLabel } from '../thesisGates'
import { matchesAllFilterWords, searchText } from '../filtering'
import { CreateVideoEpisodeDialog } from './CreateVideoEpisodeDialog'
import { SourcesView } from './SourcesView'
import { UnifiedWorkersView } from './UnifiedWorkersView'
import { SchedulesView } from './SchedulesView'
import { NarrativeFeatureBuilder } from './NarrativeFeatureBuilder'
import { NarrativeFeatureSets } from './NarrativeFeatureSets'
import { RadarView } from './RadarView'
import { TimelineView } from './TimelineView'
import { EntitiesView } from './EntitiesView'
import { ThesisView } from './ThesisView'
import { useConfirm } from '../../workspace/components/useConfirm'
import { createTranscriptAnalysisOperation, findLinkedTranscriptSessions, parseTranscriptAnalysisOutput, startTranscriptAnalysis, type TranscriptAnalysisOperation, type TranscriptAnalysisSession, type TranscriptAnalysisSource, type TranscriptAnalysisTransport } from '../rigaTranscriptAnalysis'
import './narrative.css'

const narrativeApi = narrativeRepository.nip
const scraperApi = narrativeRepository.scraper

type TranscriptRunEnvelope = { session_id: string; run_id: string; event: unknown }
type TranscriptRunView = { eventId: string; sessionId: string; runId: string; state: 'starting' | 'running' | 'completed' | 'failed' | 'cancelled'; output: string; error: string | null; activity: string[] }
type TranscriptReviewDraftResult = { eventId: string; extractionRunId: string; model: string; claimsCount: number; entityCandidatesCount: number }
type TranscriptReviewDraftStatus = { eventId: string; message: string; isError: boolean }
type RigaProviderView = { providerId: string | null; model: string }

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function rigaOpenSession(sessionId: string, runId: string) {
  window.dispatchEvent(new CustomEvent('fina:riga-open-session', { detail: { sessionId, runId } }))
}

/** Revamp §c.1: every view is a first-class, deep-linkable destination. */
export type NarrativeView = 'overview' | 'radar' | 'timeline' | 'graph' | 'entities' | 'sources' | 'workers' | 'schedules' | 'themes' | 'editorial' | 'claims' | 'thesis' | 'features' | 'feature-sets'

function formatDate(value: string | null | undefined): string {
  if (!value) return 'Not available'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function formatContentHashPreview(value: string | null | undefined, length = 12): string {
  const hash = value?.trim()
  return hash ? `${hash.slice(0, length)}…` : 'not recorded'
}

function extractionFailureMessage(reason: unknown, depth = 0): string {
  if (depth > 3) return 'Claim extraction failed.'
  if (reason instanceof Error) return reason.message.trim() || 'Claim extraction failed.'
  if (typeof reason === 'string') {
    const text = reason.trim()
    if (!text) return 'Claim extraction failed.'
    const jsonStart = text.indexOf('{')
    if (jsonStart >= 0) {
      try {
        const parsed: unknown = JSON.parse(text.slice(jsonStart))
        const nested = extractionFailureMessage(parsed, depth + 1)
        if (nested !== 'Claim extraction failed.') return nested
      } catch {
        // Preserve the original transport detail if its JSON suffix is malformed.
      }
    }
    return text.slice(0, 600)
  }
  if (typeof reason === 'object' && reason !== null) {
    const detail = reason as Record<string, unknown>
    for (const key of ['message', 'error', 'details', 'cause']) {
      const message = extractionFailureMessage(detail[key], depth + 1)
      if (message !== 'Claim extraction failed.') return message
    }
  }
  return 'Claim extraction failed.'
}

function readableEventText(value: string | null | undefined): string {
  if (!value) return 'No retained content text.'
  if (typeof DOMParser === 'undefined' || !/<(?:p|div|br|li|h[1-6])\b/i.test(value)) return value
  const html = value.replace(/<br\s*\/?\s*>/gi, '<br>\n').replace(/<\/(?:p|div|li|h[1-6])\s*>/gi, '</p>\n')
  return new DOMParser().parseFromString(html, 'text/html').body.textContent?.replace(/[ \t]+\n/g, '\n').trim() || value
}

function confidenceLabel(millis: number): string {
  return `${Math.round(millis / 10)}% confidence`
}

function ErrorNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  const permissionIssue = /operation not permitted|permission denied|access denied|could not be opened/i.test(message)
  const lakePath = message.match(/at (\/[^:]+?)(?::\s|$)/)?.[1]
  const macOS = typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)
  const openPrivacySettings = () => {
    const url = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'
    void invoke('open_external', { url }).catch(() => window.open(url, '_blank', 'noopener,noreferrer'))
  }
  const copyLakeCommand = () => {
    if (!lakePath || typeof navigator === 'undefined' || !navigator.clipboard) return
    void navigator.clipboard.writeText(`NIP_LAKE_DIR=${lakePath}`)
  }
  return (
    <div className="narrative-notice narrative-notice-error" role="alert">
      <AlertCircle size={16} />
      <div className="min-w-0 flex-1">
        <strong>NIP service unavailable</strong>
        <p>{message}</p>
        {permissionIssue && macOS ? <div className="mt-2 rounded border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-950" data-testid="nip-permission-guidance">
          <strong> macOS permission is blocking the unified DuckDB.</strong>
          <ol className="mt-1 list-decimal space-y-0.5 pl-4">
            <li>Open <b>System Settings → Privacy &amp; Security → Full Disk Access</b>.</li>
            <li>Enable access for Manus, Terminal/iTerm, or FinA Builder—the app launching this desktop process.</li>
            <li>Quit and restart FinA Builder, then choose Retry.</li>
          </ol>
          {lakePath ? <p className="mt-1">Lake path: <code>{lakePath}</code></p> : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={openPrivacySettings}>Open Privacy Settings</Button>
            {lakePath ? <Button variant="outline" size="sm" onClick={copyLakeCommand}>Copy NIP_LAKE_DIR</Button> : null}
          </div>
        </div> : null}
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}><RefreshCw size={13} /> Retry</Button>
    </div>
  )
}

export function EvidencePanel({ page, loading, error, onRetry, onOpenNipEvent, onRunScraperProfile, busySiteId, profileMessage, filter = '' }: { page: NarrativeEvidencePage | null; loading: boolean; error: string | null; onRetry: () => void; onOpenNipEvent: (event: NipEvent) => void; onRunScraperProfile?: (siteId: string) => void; busySiteId?: string | null; profileMessage?: string | null; filter?: string }) {
  const scraperSiteIds = [...new Set(page?.records.flatMap((record) => record.origin === 'scraper_item' ? [record.item.site_id] : []) ?? [])]
  const visibleRecords = page?.records.filter((record) => record.origin === 'nip_event'
    ? matchesAllFilterWords(searchText(record.event.source_id, record.event.source_native_id, record.event.event_id, record.event.content_text), filter)
    : matchesAllFilterWords(searchText(record.item.site_id, record.item.id, record.item.title, record.item.source_url, record.item.body_markdown), filter)) ?? []
  const renderRecord = (record: NarrativeEvidenceRecord) => {
    if (record.origin === 'nip_event') {
      const event = record.event
      return <button type="button" className="narrative-event-row" key={`${record.origin}:${record.native_id}`} onClick={() => onOpenNipEvent(event)}><div className="narrative-event-icon"><FileText size={15} /></div><div className="min-w-0 flex-1 text-left"><div className="flex items-center gap-2"><strong className="truncate text-xs text-main">{event.source_native_id || event.event_id}</strong><span className="narrative-chip">NIP event</span></div><p className="mt-1 line-clamp-2 text-[11px] text-muted">{readableEventText(event.content_text)}</p><p className="mt-1 text-[10px] text-muted">{event.source_id} · published {formatDate(event.times.published_at)} · hash <code>{formatContentHashPreview(event.content_hash, 12)}…</code></p></div><ChevronRight size={15} className="shrink-0 text-muted" /></button>
    }
    const item = record.item
    return <article className="narrative-event-row" key={`${record.origin}:${record.native_id}`}><div className="narrative-event-icon"><Database size={15} /></div><div className="min-w-0 flex-1"><div className="flex items-center gap-2"><strong className="truncate text-xs text-main">{item.title || item.id}</strong><span className="narrative-chip">Scraper item</span></div><p className="mt-1 line-clamp-2 text-[11px] text-muted">{item.body_markdown || 'Body not requested for this read.'}</p><p className="mt-1 text-[10px] text-muted">{item.site_id} · published {formatDate(item.published_at)} · {item.availability_mode} · hash <code>{formatContentHashPreview(item.content_hash, 12)}…</code></p><p className="mt-1 truncate text-[10px] text-muted" title={item.source_url}>{item.source_url}</p></div></article>
  }
  return <PanelCard title="Canonical evidence" subtitle="Read-only unified view · records retain their native provenance" collapsible={false} bodyClassName="overflow-auto" actions={<Button variant="outline" size="sm" onClick={onRetry} disabled={loading}><RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh</Button>}>
    {error ? <div className="narrative-notice narrative-notice-warning" role="status"><WifiOff size={15} /><div className="min-w-0 flex-1"><strong>Evidence origin unavailable</strong><p>{error}</p></div></div> : null}
    {profileMessage ? <p className="mb-2 text-[10px] text-muted" role="status" data-testid="scraper-profile-run-message">{profileMessage}</p> : null}
    {onRunScraperProfile && scraperSiteIds.length ? <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="scraper-profile-actions"><span className="text-[10px] text-muted">Run scraper profile by site (once per site, not per episode):</span>{scraperSiteIds.map((siteId) => <Button key={siteId} variant="outline" size="sm" disabled={Boolean(busySiteId)} title="Runs the configured fina-scraper site profile; ASR and extraction depend on that profile's settings." onClick={() => onRunScraperProfile(siteId)}>{busySiteId === siteId ? `Running ${siteId} profile…` : `Run ${siteId} profile`}</Button>)}</div> : null}
    {busySiteId ? <p className="mb-2 text-[10px] text-muted" role="status" data-testid="scraper-profile-running-scope">One site-wide scraper run is active for {busySiteId}; its progress is shown on the single profile control above.</p> : null}
    {page?.unavailable_origins.length ? <p className="mb-2 text-[10px] text-amber-700" role="status">Unavailable origins: {page.unavailable_origins.join(', ')}. Results from available origins remain visible.</p> : null}
    {loading && !page ? <div className="narrative-empty"><RefreshCw size={18} className="animate-spin" /><p>Loading canonical evidence…</p></div> : visibleRecords.length ? <div className="narrative-event-list">{visibleRecords.map(renderRecord)}</div> : <div className="narrative-empty"><Database size={20} /><p>No canonical evidence matches this filter.</p><span>Clear the all-words filter or try another search.</span></div>}
  </PanelCard>
}

export function StatusCard({ health, subscriptions, loading }: { health: NipHealth | null; subscriptions: NipPodcastSubscription[]; loading: boolean }) {
  return (
    <PanelCard title="Local readiness" subtitle="NIP-owned DuckDB and service boundary" collapsible={false} bodyClassName="narrative-card-body">
      <div>
        <div className="flex items-center gap-3">
          <span className={`narrative-status-dot ${health ? 'is-ready' : 'is-pending'}`} aria-hidden />
          <div><p className="text-sm font-semibold text-main">{loading ? 'Checking local service…' : health ? 'Ready for local review' : 'Not connected'}</p><p className="text-xs text-muted">{health ? `Schema v${health.schema_version} · API v${health.api_version}` : 'Start the desktop canonical service to review retained events and claims.'}</p></div>
        </div>
        <dl className="narrative-kv-list"><div><dt>Storage</dt><dd>DuckDB ledger</dd></div><div><dt>Search</dt><dd>{health ? 'Text + optional hybrid' : 'Unavailable'}</dd></div><div><dt>Semantic index</dt><dd>Optional Qdrant</dd></div><div><dt>Approved feeds</dt><dd>{subscriptions.length ? `${subscriptions.length} · ${subscriptions[0].state}` : 'None yet'}</dd></div></dl>
      </div>
    </PanelCard>
  )
}

export function NarrativeWorkflowGuide({ onOpen }: { onOpen: (view: NarrativeView) => void }) {
  return <PanelCard title="From acquired source to research views" subtitle="What each button does—and what it does not do" collapsible defaultCollapsed bodyClassName="narrative-card-body">
    <ol className="space-y-2 text-[11px] text-main">
      <li><strong>1. Retain and review a source.</strong> Sources → Schedules → NIP acquisition runs → <em>Run now</em> acquires a bound podcast feed item. For a full audio transcript, open Event review → Discovered episodes and choose <em>Transcribe locally</em>; feed acquisition and transcription are separate.</li>
      <li><strong>2. Build the NIP graph.</strong> Open Graph, choose <em>Rebuild clusters</em>, then <em>Rebuild graph</em>. These explicit rebuilds use retained NIP events and claims; entity nodes are not part of this graph projection.</li>
      <li><strong>3. Resolve entities and build NIP snapshots.</strong> Entities now lists canonical NIP mentions imported from worker Tier-0/Tier-1 output. Review the evidence, resolve or reject each mention, then compute a 24h NIP feature snapshot for the resolved entity. Snapshots use only accepted, linked claims; this does not yet ingest them into R&amp;D. The separate fina-scraper entity lake table and Radar still require a scraper schedule and completed scrape.</li>
      <li><strong>4. Use the thesis panel carefully.</strong> Thesis → enter tickers → <em>Run triage</em> ranks candidates; it does not create a thesis. Existing theses show their review/gate/status controls. The UI currently has no sweep/deep-dive runner or thesis-creation action, so triage cannot produce a new thesis by itself.</li>
    </ol>
    <nav className="mt-3 flex flex-wrap gap-2" aria-label="Workflow destinations">
      <Button size="sm" variant="outline" onClick={() => onOpen('schedules')}>Schedules</Button>
      <Button size="sm" variant="outline" onClick={() => onOpen('graph')}>Graph</Button>
      <Button size="sm" variant="outline" onClick={() => onOpen('entities')}>Entities</Button>
      <Button size="sm" variant="outline" onClick={() => onOpen('radar')}>Radar</Button>
      <Button size="sm" variant="outline" onClick={() => onOpen('thesis')}>Thesis</Button>
    </nav>
  </PanelCard>
}

type SetupState = 'done' | 'next' | 'action' | 'blocked' | 'pending'

function setupStateLabel(state: SetupState): string {
  if (state === 'done') return 'Complete'
  if (state === 'next') return 'Next'
  if (state === 'action') return 'Consent needed'
  if (state === 'blocked') return 'Blocked'
  return 'Waiting'
}

export function SetupChecklist({ health, provider, subscriptions, events, claims }: { health: NipHealth | null; provider: NipProviderStatus | null; subscriptions: NipPodcastSubscription[]; events: NipEvent[]; claims: NipClaim[] }) {
  const directLocal = provider?.provider_id === 'direct-local'
  const providerDetail = !provider
    ? 'Checking the host-selected provider…'
    : !provider.configured
      ? directLocal ? 'Set NIP_LOCAL_LLM_URL and NIP_LOCAL_LLM_MODEL to a loopback OpenAI-compatible server, then restart.' : 'Configure a local or remote model in RIGA.'
      : provider.remote && provider.consent !== 'granted'
        ? `${provider.model ?? 'Configured model'} · remote consent is required.`
        : `${provider.model ?? 'Configured model'} · ${directLocal ? 'direct local' : provider.remote ? 'remote' : 'local'} · extraction ${provider.extraction_state.replace('_', ' ')}.`
  const providerStepState: SetupState = !provider
    ? 'pending'
    : provider.extraction_state === 'consent_required'
      ? 'action'
      : provider.extraction_state === 'available' ? 'done' : 'blocked'
  const steps: Array<{ id: string; title: string; detail: string; state: SetupState }> = [
    { id: 'service', title: 'Local service', detail: health ? `DuckDB schema v${health.schema_version} · API v${health.api_version}` : 'Start the NIP sidecar to open the local ledger.', state: health ? 'done' : 'blocked' },
    { id: 'provider', title: 'Extraction provider', detail: providerDetail, state: providerStepState },
    { id: 'source', title: 'Approved source', detail: subscriptions.length ? `${subscriptions.length} feed${subscriptions.length === 1 ? '' : 's'} approved with rights confirmation.` : 'Confirm access and retention rights before NIP fetches a feed.', state: subscriptions.length ? 'done' : 'next' },
    { id: 'transcript', title: 'Retained transcript', detail: events.length ? `${events.length} source-linked event${events.length === 1 ? '' : 's'} in the ledger.` : subscriptions.length ? 'Review a discovered episode and transcribe it locally.' : 'Waiting for an approved feed.', state: events.length ? 'done' : subscriptions.length ? 'next' : 'pending' },
    { id: 'claims', title: 'Evidence-linked claims', detail: claims.length ? `${claims.length} claim${claims.length === 1 ? '' : 's'} retain event quotes and derivation provenance.` : events.length ? 'Run extraction and review the evidence links.' : 'Waiting for a retained transcript.', state: claims.length ? 'done' : events.length ? 'next' : 'pending' },
  ]
  const complete = steps.filter((step) => step.state === 'done').length
  return <section className="narrative-setup" aria-label="NIP setup checklist" data-testid="nip-setup-checklist">
    <div className="narrative-setup-head"><span className="narrative-setup-icon"><ListChecks size={16} /></span><div><p className="eyebrow">First-run setup</p><h2 className="text-sm font-semibold text-main">From source rights to reviewable evidence</h2><p className="text-[10px] text-muted">Desktop sidecar · local DuckDB ledger · host-selected extraction provider</p></div><span className="narrative-chip">{complete}/{steps.length} complete</span></div>
    <ol className="narrative-setup-steps">{steps.map((step, index) => <li key={step.id} data-state={step.state}><span className="narrative-setup-index" aria-hidden>{step.state === 'done' ? <CheckCircle2 size={13} /> : <Circle size={13} />}</span><div><strong>{step.title}</strong><p>{step.detail}</p></div><span className="narrative-setup-state">{setupStateLabel(step.state)}</span><span className="sr-only">step {index + 1}</span></li>)}</ol>
  </section>
}

export function OperationalMonitor({ resource, extraction }: { resource: NipResourceStatus | null; extraction: NipExtractionStatus | null }) {
  return <PanelCard title="Operational monitor" bodyClassName="narrative-card-body" subtitle="What is local, derived, and currently reviewable" collapsible={false}>
    <div className="grid grid-cols-2 gap-2 text-[10px]">
      <div className="evidence-card"><Database size={13} className="text-primary" /><span className="mt-1 block text-muted">Ledger</span><strong className="text-main">{resource ? `${resource.event_count} events · ${resource.database_bytes} B` : 'Checking…'}</strong></div>
      <div className="evidence-card"><Activity size={13} className="text-primary" /><span className="mt-1 block text-muted">Extraction</span><strong className="text-main">{extraction ? `${extraction.claim_count} claims · ${extraction.extraction_run_count} runs` : 'Checking…'}</strong></div>
      <div className="evidence-card"><Network size={13} className="text-primary" /><span className="mt-1 block text-muted">Graph</span><strong className="text-main">{resource ? `${resource.graph_edge_count} evidence edges` : 'Checking…'}</strong></div>
      <div className="evidence-card"><Clock3 size={13} className="text-primary" /><span className="mt-1 block text-muted">Scheduler</span><strong className="text-main">{resource ? `Every ${resource.scheduler_interval_seconds / 3600}h · ${resource.scheduler_state}` : 'Checking…'}</strong></div>
    </div>
    {extraction?.latest_provider ? <p className="mt-3 text-[10px] text-muted">Latest extraction: {extraction.latest_provider} / {extraction.latest_model} · run {extraction.latest_run_id}</p> : <p className="mt-3 text-[10px] text-amber-700">No extraction run has committed claims yet.</p>}
    {resource?.warnings.length ? <p className="mt-2 text-[10px] text-amber-700">Resource warnings: {resource.warnings.join(' · ')}</p> : null}
    {extraction?.warnings.length ? <p className="mt-2 text-[10px] text-amber-700">Extraction warnings: {extraction.warnings.join(' · ')}</p> : null}
  </PanelCard>
}

export function ProviderStatusPanel({ status, busy, onGrant, onRevoke }: { status: NipProviderStatus | null; busy: boolean; onGrant: () => Promise<void>; onRevoke: () => Promise<void> }) {
  if (!status) return <PanelCard title="Extraction provider" bodyClassName="narrative-card-body" subtitle="Configured through the RIGA assistant · credentials stay in the desktop host" collapsible={false}><p className="text-[11px] text-muted">Checking the configured provider…</p></PanelCard>
  if (!status.configured) return <PanelCard title="Extraction provider" bodyClassName="narrative-card-body" subtitle="Configured through the RIGA assistant · credentials stay in the desktop host" collapsible={false}><div className="space-y-2"><div className="flex items-center gap-2"><WifiOff size={14} className="text-amber-700" /><strong className="text-xs text-main">{status.bridge_state === 'not_configured' ? 'Provider bridge not configured' : 'Provider unavailable'}</strong></div><p className="text-[10px] text-muted">Claim extraction stays unavailable. NIP does not fall back to a different or fake provider.</p>{status.warnings.length ? <p className="text-[10px] text-amber-700">{status.warnings.join(' · ')}</p> : null}</div></PanelCard>
  const consentLabel = status.remote ? status.consent.replace('_', ' ') : 'not required for local models'
  return <PanelCard title="Extraction provider" bodyClassName="narrative-card-body" subtitle="Configured through the RIGA assistant · credentials stay in the desktop host" collapsible={false}><div className="space-y-2"><div className="flex items-center justify-between gap-2"><strong className="text-xs text-main">{status.model}</strong><span className="narrative-chip">{status.remote ? 'remote' : 'local'}</span></div><dl className="narrative-provenance"><div><dt>Provider</dt><dd>{status.provider_id || status.provider_api || 'Configured provider'}</dd></div><div><dt>Reasoning</dt><dd>{status.reasoning_effort || 'Default'}</dd></div><div><dt>Consent</dt><dd>{consentLabel}</dd></div><div><dt>Extraction gate</dt><dd>{status.extraction_state.replace('_', ' ')}</dd></div></dl>{status.remote && status.disclosure && status.consent !== 'granted' ? <p className="text-[10px] text-amber-700" role="status">{status.disclosure}</p> : null}{status.consent_recorded_at ? <p className="text-[10px] text-muted">Consent recorded {formatDate(status.consent_recorded_at)}</p> : null}{status.warnings.length ? <p className="text-[10px] text-amber-700">{status.warnings.join(' · ')}</p> : null}<div className="flex flex-wrap gap-2">{status.remote && status.consent !== 'granted' ? <Button size="sm" disabled={busy} onClick={() => void onGrant()}><ShieldCheck size={13} /> {busy ? 'Recording…' : 'Allow remote extraction'}</Button> : null}{status.remote && status.consent === 'granted' ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void onRevoke()}><WifiOff size={13} /> {busy ? 'Revoking…' : 'Revoke remote consent'}</Button> : null}</div>{status.provider_type === 'opencode_open_ai_compatible' ? <details className="narrative-adapter-guide" open><summary>How NIP uses OpenCode</summary><p>NIP claim and entity extraction invokes <code>opencode run</code> directly with the selected model <code>{status.model}</code>. It does not use the Responses adapter at <code>http://127.0.0.1:8791/v1</code>; a healthy adapter only proves the HTTP service is running.</p><p>Provider status checks RIGA configuration and consent, not model inference. NIP stages the prompt in a private temporary file and removes it after the CLI run. OpenCode&rsquo;s archived CLI session may still retain conversation content in its local session store.</p></details> : null}</div></PanelCard>
}

type EpisodeSort = 'published_desc' | 'title_asc'
type AcquisitionTranscriptDetail = {
  transcript_text: string
  content_hash: string
  language: string | null
  method: string
  model: string | null
  model_version: string | null
  transcribed_at: string
}
type CanonicalEventDetail = { title: string | null; transcript: AcquisitionTranscriptDetail | null }

export interface EpisodeFilters {
  sort: EpisodeSort
  sourceId: string
  title: string
}

/** Keep the card responsive when a feed has thousands of discovered items. */
const EPISODE_PAGE_SIZE = 50

function formatEpisodeCount(total: number): string {
  return `${total.toLocaleString()} episode${total === 1 ? '' : 's'}`
}

export function EpisodePanel({ subscriptions, episodes, total, loading, hasMore, filters, onFiltersChange, onLoadMore, busyKey, message, messageIsError = false, onTranscribe, transcriptionAvailable, jobs = [], asrStatus = null, mediaBase = null, asrBusy = false, asrMessage = null, onPrepareWorkspace, onRefreshAsr, onOpenTranscript, onOpenJobEvent, onCancelJob, onRetryDownload, selectedEpisodeKey, onSelectEpisode, reviewFilter = '' }: { subscriptions: NipPodcastSubscription[]; episodes: NipPodcastEpisode[]; total: number; loading: boolean; hasMore: boolean; filters: EpisodeFilters; onFiltersChange: (filters: EpisodeFilters) => void; onLoadMore: () => void; busyKey: string | null; message: string | null; messageIsError?: boolean; onTranscribe: (episode: NipPodcastEpisode) => Promise<void>; transcriptionAvailable: boolean; jobs?: NipTranscriptionJob[]; asrStatus?: NipAsrStatus | null; mediaBase?: string | null; asrBusy?: boolean; asrMessage?: string | null; onPrepareWorkspace?: () => void; onRefreshAsr?: () => void; onOpenTranscript?: (episode: NipPodcastEpisode) => void; onOpenJobEvent?: (job: NipTranscriptionJob) => void; onCancelJob?: (job: NipTranscriptionJob) => void; onRetryDownload?: (job: NipTranscriptionJob) => void; selectedEpisodeKey?: string | null; onSelectEpisode?: (episode: NipPodcastEpisode) => void; reviewFilter?: string }) {
  const sentinel = useRef<HTMLDivElement | null>(null)
  const showNames = useMemo(() => new Map(subscriptions.map((subscription) => [subscription.source_id, subscription.show_name])), [subscriptions])
  const sourceOptions = useMemo(() => [...showNames.entries()].sort((left, right) => left[1].localeCompare(right[1])), [showNames])
  const asrUsable = transcriptionAvailable && (asrStatus ? asrStatus.ready : true)
  const hasActiveJob = jobs.some((job) => jobIsActive(job))
  const hasPublisherTranscript = episodes.some((episode) => Boolean(episode.transcript_url))
  const visibleEpisodes = useMemo(() => episodes.filter((episode) => matchesAllFilterWords(searchText(episode.title, episode.source_id, episode.source_native_id, episode.canonical_url), `${filters.title} ${reviewFilter}`)), [episodes, filters.title, reviewFilter])
  const jobsByEpisode = useMemo(() => {
    const map = new Map<string, NipTranscriptionJob>()
    for (const job of jobs) {
      const key = `${job.source_id}:${job.source_native_id ?? job.canonical_url ?? job.title ?? 'episode'}`
      const existing = map.get(key)
      if (!existing || new Date(job.started_at) > new Date(existing.started_at)) map.set(key, job)
    }
    return map
  }, [jobs])

  useEffect(() => {
    const node = sentinel.current
    if (!node || !hasMore || loading) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore()
    }, { rootMargin: '240px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMore, loading, onLoadMore])

  return <PanelCard title="Discovered episodes" bodyClassName="narrative-card-body" subtitle={`RSS metadata · ${EPISODE_PAGE_SIZE} per page · local transcription is a separate, explicit step`} collapsible={false}>
    {subscriptions.length ? <>
      <div className="episode-controls" role="group" aria-label="Episode filters and sorting">
        <label className="episode-control"><span>Sort</span><select aria-label="Sort episodes" value={filters.sort} onChange={(event) => onFiltersChange({ ...filters, sort: event.target.value as EpisodeSort })}><option value="published_desc">Published · newest first</option><option value="title_asc">Title · A–Z</option></select></label>
        <label className="episode-control"><span>Source</span><select aria-label="Filter episodes by source" value={filters.sourceId} onChange={(event) => onFiltersChange({ ...filters, sourceId: event.target.value })}><option value="all">All sources</option>{sourceOptions.map(([sourceId, showName]) => <option key={sourceId} value={sourceId}>{showName}</option>)}</select></label>
        <label className="episode-control episode-control-title"><span>Filter episodes (all words)</span><input type="search" aria-label="Filter episodes by title" placeholder="e.g. edgar nvda…" value={filters.title} onChange={(event) => onFiltersChange({ ...filters, title: event.target.value })} /></label>
      </div>
      <p className="episode-count" role="status">Showing {episodes.length.toLocaleString()} of {formatEpisodeCount(total)}{filters.sourceId === 'all' ? '' : ` · ${showNames.get(filters.sourceId) ?? filters.sourceId}`}{filters.title.trim() ? ` · title contains “${filters.title.trim()}”` : ''}</p>
      {asrStatus && !asrStatus.ready && !hasActiveJob ? <AsrReadiness status={asrStatus} preparing={asrBusy} message={asrMessage} onPrepare={onPrepareWorkspace ?? (() => {})} onRefresh={onRefreshAsr ?? (() => {})} /> : !transcriptionAvailable && !hasActiveJob ? <p className="episode-empty episode-empty-error" role="alert"><strong>Local ASR is unavailable.</strong> Start ComfyUI Desktop (or set <code>NIP_COMFYUI_URL</code> to a loopback server) so NIP can reach the Qwen3-ASR workflow. NIP will not upload audio or substitute a remote ASR service.</p> : null}
      {!asrUsable && hasPublisherTranscript ? <p className="episode-empty" role="status">Local ASR is blocked, but episodes that advertise a publisher transcript can still be transcribed without it: NIP fetches the feed text directly and never uploads audio.</p> : null}
      {loading && !episodes.length ? <p className="episode-empty"><RefreshCw size={14} className="animate-spin" /> Loading episodes…</p> : visibleEpisodes.length ? <ul className="episode-list">{visibleEpisodes.map((episode, index) => {
        const key = `${episode.source_id}:${episode.source_native_id ?? episode.canonical_url ?? episode.title ?? index}`
        const job = jobsByEpisode.get(key) ?? null
        const canTranscribe = !jobIsActive(job) && (episode.state === 'awaiting_local_transcription' || episode.state === 'failed' || episode.state === 'transcription_unavailable')
        // A publisher transcript is fetched as text and needs no local ASR, so
        // it must stay available while the ComfyUI/Qwen path is blocked.
        const hasPublisherTranscript = Boolean(episode.transcript_url)
        // A canonical episode page is not proof that it contains a usable
        // publisher transcript. Only an advertised transcript URL may bypass
        // local ASR readiness; otherwise the job falls through to audio
        // download and can fail later with a misleading ComfyUI error.
        const publisherFirstAvailable = hasPublisherTranscript
        const canStart = canTranscribe && (asrUsable || publisherFirstAvailable)
        return <li className="episode-row" key={key}><div className="flex items-start justify-between gap-2"><div className="min-w-0"><strong className="block truncate text-[11px] text-main">{episode.title ?? episode.source_native_id ?? 'Untitled episode'}</strong><p className="mt-1 text-[10px] text-muted">{showNames.get(episode.source_id) ?? episode.source_id} · {episode.source_native_id ?? 'No episode GUID'} · published {formatDate(episode.published_at)}</p></div><span className="narrative-chip">{(job?.state ?? episode.state).replaceAll('_', ' ')}</span><Button variant={selectedEpisodeKey === key ? 'default' : 'ghost'} size="sm" aria-pressed={selectedEpisodeKey === key} title="Select this episode for the NIP Notebook" onClick={() => onSelectEpisode?.(episode)}>{selectedEpisodeKey === key ? 'Selected' : 'Use in Notebook'}</Button></div>{episode.state === 'transcribed' ? <div className="mt-2 flex flex-wrap items-center gap-2"><span className="text-[10px] text-emerald-700">Transcript available.</span>{onOpenTranscript ? <Button variant="outline" size="sm" onClick={() => onOpenTranscript(episode)}><FileText size={12} /> Open retained transcript</Button> : null}</div> : canTranscribe ? <><Button className="mt-2" variant="outline" size="sm" disabled={busyKey === key || !canStart || (!episode.enclosure_url && !publisherFirstAvailable)} title={!canStart ? 'Local ASR is blocked; see the readiness details above.' : !episode.enclosure_url && !publisherFirstAvailable ? 'No audio enclosure is available for this episode.' : undefined} onClick={() => void onTranscribe(episode)}><Sparkles size={12} /> {busyKey === key ? 'Starting…' : publisherFirstAvailable ? 'Use publisher transcript' : episode.state === 'failed' || episode.state === 'transcription_unavailable' ? 'Retry local transcription' : 'Transcribe locally'}</Button>{!episode.enclosure_url && !publisherFirstAvailable ? <p className="mt-2 text-[10px] text-amber-700">No audio enclosure is available for this episode.</p> : null}</> : job ? null : <p className="mt-2 text-[10px] text-amber-700">Local transcription is unavailable for this episode. NIP will not upload audio or substitute a remote ASR service.</p>}
        {job ? <JobProgress job={job} mediaBase={mediaBase} onCancel={onCancelJob} onOpenEvent={onOpenJobEvent} onRetryDownload={onRetryDownload} /> : null}
      </li>
      })}</ul> : total ? <p className="episode-empty">No episodes match the current filters. Clear the title filter or choose another source.</p> : <p className="episode-empty">No RSS episodes discovered yet. Run a due-feed refresh after the initial sync.</p>}
      {hasMore ? <div className="episode-sentinel" ref={sentinel} aria-hidden>{loading ? <RefreshCw size={14} className="animate-spin" /> : <span>Scroll for more episodes…</span>}</div> : null}
    </> : <div className="space-y-1 text-[11px] text-muted"><p>Approve a podcast feed to discover episodes. The primary journey never asks you to import each episode file.</p><p>EDGAR and other non-RSS worker records do not appear in this RSS-only list. Review those acquired filings in <strong>Canonical evidence</strong> and <strong>Retained events</strong> below.</p></div>}
    {message ? <p className={messageIsError ? 'episode-empty episode-empty-error' : 'mt-2 text-[10px] text-muted'} role={messageIsError ? 'alert' : 'status'}>{message}</p> : null}
  </PanelCard>
}

export function GraphExplorer({ graph, events, onOpenEvent, onBackToEvents, filter = '' }: { graph: NipNarrativeGraph | null; events: NipEvent[]; onOpenEvent: (eventId: string) => void; onBackToEvents?: () => void; filter?: string }) {
  const [edgeType, setEdgeType] = useState<string>('all')
  const [showAllOrigins, setShowAllOrigins] = useState(false)
  const [graphTab, setGraphTab] = useState<'summary' | 'map' | 'origins' | 'claims' | 'narratives' | 'edges'>('summary')
  const eventById = useMemo(() => new Map(events.map((event) => [event.event_id, event])), [events])
  const nodeById = useMemo(() => new Map((graph?.nodes ?? []).map((node) => [node.node_id, node])), [graph])
  const originLabel = (eventId: string) => (eventById.get(eventId) ? (eventById.get(eventId)!.source_native_id || eventId) : eventId)
  const nodeLabel = (nodeId: string) => nodeById.get(nodeId)?.label ?? nodeId
  if (!graph) return <div className="narrative-empty"><Network size={22} /><p>No graph projection has been built.</p><span>Rebuild the graph after retained events exist; the last successful version remains authoritative.</span></div>
  const nodeMatches = (node: NipNarrativeGraph['nodes'][number]) => matchesAllFilterWords(searchText(
    node.node_id, node.node_type, node.label,
    ...node.evidence_event_ids.flatMap((eventId) => { const event = eventById.get(eventId); return [eventId, event?.source_id, event?.source_native_id, event?.content_text] }),
  ), filter)
  const edgeMatches = (edge: NipNarrativeGraph['edges'][number]) => matchesAllFilterWords(searchText(
    edge.edge_id, edge.edge_type, relationshipName(edge.edge_type), edge.confidence_millis,
    nodeLabel(edge.from_node_id), nodeLabel(edge.to_node_id),
    ...edge.evidence_event_ids.flatMap((eventId) => { const event = eventById.get(eventId); return [eventId, event?.source_id, event?.source_native_id, event?.content_text] }),
  ), filter)
  const origins = graph.nodes.filter((node) => node.node_type === 'event')
  const claims = graph.nodes.filter((node) => node.node_type === 'claim')
  const narratives = graph.nodes.filter((node) => node.node_type === 'narrative')
  const visibleOrigins = (showAllOrigins ? origins : origins.slice(0, 80)).filter(nodeMatches)
  const visibleClaims = claims.filter(nodeMatches)
  const visibleNarratives = narratives.filter(nodeMatches)
  const edgeTypes = [...new Set(graph.edges.map((edge) => edge.edge_type))]
  const searchableEdges = graph.edges.filter(edgeMatches)
  const visibleEdges = (edgeType === 'all' ? searchableEdges : searchableEdges.filter((edge) => edge.edge_type === edgeType))
  const summaryMatches = matchesAllFilterWords(searchText(graph.algorithm_version, graph.derivation_run_id, graph.created_at, graph.nodes.length, graph.edges.length), filter)
  const matchedEdges = graph.edges.filter(edgeMatches)
  const mapNodeIds = new Set([...graph.nodes.filter(nodeMatches).map((node) => node.node_id), ...matchedEdges.flatMap((edge) => [edge.from_node_id, edge.to_node_id])])
  const mapGraph = { ...graph, nodes: graph.nodes.filter((node) => mapNodeIds.has(node.node_id)), edges: matchedEdges }
  if (!graph.nodes.length) return <div className="narrative-empty" data-testid="graph-empty"><Network size={22} /><p>The graph has no origin nodes yet.</p><span>Transcribe an episode (or import a document) to create a retained event, then rebuild the graph. Claims and narrative clusters add the interpretive layer on top of those origins.</span>{onBackToEvents ? <Button className="mt-2" size="sm" variant="outline" onClick={onBackToEvents}><FileText size={12} /> Open retained events</Button> : null}</div>
  return <div className="space-y-3">
    <div className="narrative-subtabs" role="tablist" aria-label="Graph sections">
      {([['summary', 'Summary'], ['map', 'Projection map'], ['origins', `Retained origins · ${origins.length}`], ['claims', `Claims · ${claims.length}`], ['narratives', `Narratives · ${narratives.length}`], ['edges', `Evidence edges · ${graph.edges.length}`]] as const).map(([tab, label]) => <button type="button" role="tab" aria-selected={graphTab === tab} className={graphTab === tab ? 'is-active' : ''} onClick={() => setGraphTab(tab)} key={tab} data-testid={`graph-tab-${tab}`}>{label}</button>)}
    </div>
    {graphTab === 'summary' ? (summaryMatches ? <div className="evidence-card"><p className="eyebrow">Versioned graph projection</p><h2 className="mt-1 text-sm font-semibold text-main">{graph.algorithm_version}</h2><p className="mt-1 text-[10px] text-muted">Run {graph.derivation_run_id} · built {formatDate(graph.created_at)} · {graph.nodes.length} nodes · {graph.edges.length} evidence-linked edges</p><div className="mt-2 flex flex-wrap gap-1"><span className="narrative-chip">{origins.length} retained origins</span><span className="narrative-chip">{claims.length} claims</span><span className="narrative-chip">{narratives.length} narratives</span></div><p className="mt-2 text-[10px] text-muted">Every node and edge cites retained events; use the origin chips to open the source record.</p><p className="mt-2 text-[10px] text-muted">Entity nodes are not in this projection yet — the NIP graph has event / claim / narrative nodes only. Entity co-occurrence lives in the Entities view (query_cooccurrence / query_entities), and the Thesis tab shows which cited claims are — and are not — graph nodes.</p></div> : <div className="narrative-empty"><p>No graph summary matches this filter.</p></div>) : null}
    {graphTab === 'map' ? (mapGraph.nodes.length ? <div className="evidence-card"><p className="eyebrow">Projection map</p><p className="mt-1 text-[10px] text-muted">Nodes are stories, claims and narrative clusters; edges are the evidence that connects them. Drag to arrange, scroll to zoom, and click a node to open its origin.</p><NarrativeGraphChart graph={mapGraph} onOpenEvent={onOpenEvent} /></div> : <div className="narrative-empty"><p>No graph records match this filter.</p></div>) : null}
    {graphTab === 'origins' ? (visibleOrigins.length ? <div className="evidence-card"><p className="eyebrow">Retained origins</p><ul className="mt-2 space-y-1">{visibleOrigins.map((node) => { const eventId = node.evidence_event_ids[0] ?? node.node_id.replace('event:', ''); const event = eventById.get(eventId); return <li key={node.node_id} className="flex flex-wrap items-center gap-2 text-[11px]"><span className="narrative-chip">event</span><button type="button" className="max-w-[42ch] truncate text-left underline" title={node.label} onClick={() => onOpenEvent(eventId)}>{node.label}</button><span className="text-[10px] text-muted">{event ? `${event.source_id} · published ${formatDate(event.times.published_at)}` : 'origin not in the current event page'}</span><code className="text-[9px] text-muted">{eventId.slice(0, 14)}…</code></li> })}</ul>{origins.length > 80 ? showAllOrigins ? <Button className="mt-2" size="sm" variant="outline" onClick={() => setShowAllOrigins(false)}>Show fewer origins</Button> : <p className="mt-2 text-[10px] text-muted">Showing 80 of {origins.length} retained origins. <button type="button" className="underline" onClick={() => setShowAllOrigins(true)} data-testid="graph-load-more-origins">Load more</button></p> : null}</div> : <div className="narrative-empty"><p>No retained origins match this filter.</p></div>) : null}
    {graphTab === 'claims' ? (visibleClaims.length ? <div className="evidence-card"><p className="eyebrow">Claim nodes</p><div className="mt-2 space-y-2">{visibleClaims.map((node) => <div key={node.node_id}><strong className="text-xs text-main">{node.label}</strong><div className="mt-1 flex flex-wrap gap-1">{node.evidence_event_ids.map((eventId) => <button className="narrative-chip underline" type="button" key={eventId} onClick={() => onOpenEvent(eventId)}>Origin {originLabel(eventId).slice(0, 24)}…</button>)}</div></div>)}</div></div> : <div className="narrative-empty"><p>No claim nodes match this filter.</p></div>) : null}
    {graphTab === 'narratives' ? (visibleNarratives.length ? <div className="evidence-card"><p className="eyebrow">Narrative clusters</p><div className="mt-2 space-y-1">{visibleNarratives.map((node) => <div key={node.node_id} className="flex flex-wrap items-center gap-2 text-[11px]"><span className="narrative-chip">narrative</span><span className="text-main">{node.label}</span><span className="text-[10px] text-muted">{node.evidence_event_ids.length} member{node.evidence_event_ids.length === 1 ? '' : 's'}</span></div>)}</div></div> : <div className="narrative-empty"><p>No narrative clusters match this filter.</p></div>) : null}
    {graphTab === 'edges' ? (searchableEdges.length ? <div className="evidence-card"><p className="eyebrow">Evidence-linked edges</p><label className="mt-1 flex items-center gap-2 text-[11px] text-muted">Edge type <select aria-label="Filter edges by type" value={edgeType} onChange={(event) => setEdgeType(event.target.value)} data-testid="graph-edge-type"><option value="all">All types</option>{edgeTypes.map((type) => <option key={type} value={type}>{relationshipName(type)}</option>)}</select></label><div className="mt-2 space-y-2">{visibleEdges.map((edge) => <div className="evidence-card" key={edge.edge_id}><div className="flex items-center justify-between gap-3"><strong className="text-xs text-main">{relationshipName(edge.edge_type)}</strong><span className="narrative-chip">{Math.round(edge.confidence_millis / 10)}% confidence</span></div><p className="mt-1 text-[10px] text-muted"><span className="text-main">{nodeLabel(edge.from_node_id)}</span> → <span className="text-main">{nodeLabel(edge.to_node_id)}</span></p><div className="mt-2 flex flex-wrap gap-1">{edge.evidence_event_ids.map((eventId) => <button className="narrative-chip underline" type="button" key={eventId} onClick={() => onOpenEvent(eventId)}>Origin {originLabel(eventId).slice(0, 24)}…</button>)}</div></div>)}</div>{visibleEdges.length === 0 ? <p className="mt-2 text-[10px] text-muted">No edges match this filter and type.</p> : null}</div> : <div className="narrative-empty"><p>No evidence-linked edges match this filter.</p></div>) : null}
  </div>
}

function EventRow({ event, onOpen }: { event: NipEvent; onOpen: () => void }) {
  const preview = readableEventText(event.content_text).replace(/\s+/g, ' ').slice(0, 180) || 'No retained text preview.'
  return (
    <button type="button" className="narrative-event-row" onClick={onOpen}>
      <div className="narrative-event-icon"><FileText size={15} /></div>
      <div className="min-w-0 flex-1 text-left"><div className="flex items-center gap-2"><strong className="truncate text-xs text-main">{event.source_native_id || event.event_id}</strong><span className="narrative-chip">{event.source_id}</span></div><p className="mt-1 line-clamp-2 text-[11px] text-muted">{preview}</p><p className="mt-1 text-[10px] text-muted">Published {formatDate(event.times.published_at)} · captured {formatDate(event.times.captured_at)}</p></div><ChevronRight size={15} className="shrink-0 text-muted" />
    </button>
  )
}

export function TranscriptDialog({ event, busy, status, statusIsError = false, extractionAvailable, onClose, onExtract, onOpenInList, analysis = null, linkedSessions = [], provider = null, onOpenRun, onCancelRun, lookupBusy = false, reviewDraftBusy = false, reviewDraftAvailable = false, reviewDraftStatus = null, reviewDraftResult = null, onCreateReviewDrafts, onOpenClaims, onOpenEntities, embedded = false }: { event: NipEvent; busy: boolean; status: string | null; statusIsError?: boolean; extractionAvailable: boolean; onClose: () => void; onExtract: () => void; onOpenInList: () => void; analysis?: TranscriptRunView | null; linkedSessions?: TranscriptAnalysisSession[]; provider?: RigaProviderView | null; onOpenRun?: (sessionId: string, runId: string) => void; onCancelRun?: () => void; lookupBusy?: boolean; reviewDraftBusy?: boolean; reviewDraftAvailable?: boolean; reviewDraftStatus?: TranscriptReviewDraftStatus | null; reviewDraftResult?: TranscriptReviewDraftResult | null; onCreateReviewDrafts?: () => void; onOpenClaims?: () => void; onOpenEntities?: () => void; embedded?: boolean }) {
  const parsedOutput = analysis?.output
    ? parseTranscriptAnalysisOutput(analysis.output, { eventId: event.event_id, text: readableEventText(event.content_text) })
    : null
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])
  return (
    <div id={embedded ? 'retained-transcript-panel' : undefined} className={embedded ? 'narrative-transcript-panel' : 'narrative-dialog-backdrop'} data-testid="transcript-dialog" onMouseDown={embedded ? undefined : onClose}>
      <div className={`narrative-dialog${embedded ? ' narrative-dialog-embedded' : ''}`} role={embedded ? 'complementary' : 'dialog'} {...(embedded ? {} : { 'aria-modal': 'true' })} aria-label="Retained transcript" onMouseDown={(event) => event.stopPropagation()}>
        <header className="narrative-dialog-head">
          <div className="min-w-0"><p className="eyebrow">Retained transcript</p><h2 className="mt-1 truncate text-sm font-semibold text-main">{event.source_native_id || event.event_id}</h2><p className="mt-1 text-[10px] text-muted">{event.source_id} · published {formatDate(event.times.published_at)} · captured {formatDate(event.times.captured_at)}</p></div>
          <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
        </header>
        <p className="narrative-dialog-text">{readableEventText(event.content_text)}</p>
        <footer className="narrative-dialog-foot">
          <div className="flex flex-col items-start gap-1"><code className="text-[10px] text-muted" data-testid="retained-event-id">{event.event_id}</code><code className="text-[10px] text-muted">content hash {formatContentHashPreview(event.content_hash, 18)}…</code></div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" size="sm" onClick={onOpenInList}>Show in event list</Button>
            {extractionAvailable ? <Button size="sm" disabled={busy || lookupBusy || analysis?.state === 'running'} onClick={onExtract}>{busy ? 'Starting RIGA analysis…' : lookupBusy ? 'Finding linked RIGA session…' : 'Analyze transcript with RIGA'}</Button> : null}
          </div>
        </footer>
        <section className="mt-3 rounded border border-current/10 p-3" aria-label="RIGA transcript analysis" data-testid="riga-transcript-analysis">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="eyebrow">RIGA session · transcript_analysis</p><p className="mt-1 text-[10px] text-muted">Transcript-only analysis draft; no workspace context or tools.</p></div>{provider ? <span className="narrative-chip" data-testid="riga-transcript-provider">{provider.providerId ? `${provider.providerId} · ` : ''}{provider.model}</span> : <span className="narrative-chip">Provider not reported</span>}</div>
          {analysis ? <div className="mt-3 space-y-2" data-testid="riga-run-view" data-run-state={analysis.state}>
            <p className="text-[11px] text-main" role="status">Run {analysis.state} · {analysis.runId}</p>
            <p className="text-[10px] text-muted">Session {analysis.sessionId || 'creating…'} · scenario transcript_analysis · token usage not reported by the current transport.</p>
            {onOpenRun && analysis.sessionId ? <Button variant="outline" size="sm" onClick={() => onOpenRun?.(analysis.sessionId, analysis.runId)}>Open exact RIGA trace</Button> : null}
            {analysis.state === 'running' && onCancelRun ? <Button variant="outline" size="sm" onClick={onCancelRun}>Cancel RIGA run</Button> : null}
            {analysis.activity.length ? <div><p className="text-[10px] font-semibold text-main">Events and tool activity</p><ul className="mt-1 space-y-1 text-[10px] text-muted">{analysis.activity.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div> : null}
            {analysis.error ? <p className="text-[11px] text-amber-700" role="alert">{analysis.error}</p> : null}
            {analysis.output ? <div>
              <p className="text-[10px] font-semibold text-main">Final result</p>
              {parsedOutput?.ok
                ? <p className={`mt-1 text-[10px] ${parsedOutput.incomplete ? 'text-amber-700' : 'text-muted'}`} data-testid="riga-transcript-json-status">{parsedOutput.incomplete ? 'Incomplete structured JSON recovered' : 'Valid structured JSON'} · {parsedOutput.value.claims.length} claim candidates · {parsedOutput.value.entities.length} entity candidates{parsedOutput.warning ? ` · ${parsedOutput.warning}` : ''}</p>
                : <p className="mt-1 text-[10px] text-amber-700" role="alert" data-testid="riga-transcript-json-error">{parsedOutput?.error ?? 'The result is not valid structured JSON.'} Raw provider response is preserved below.</p>}
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap text-xs text-main" data-testid="riga-transcript-result">{parsedOutput?.ok ? JSON.stringify(parsedOutput.value, null, 2) : analysis.output}</pre>
            </div> : null}
          </div> : null}
          {linkedSessions.length ? <div className="mt-3"><p className="text-[10px] font-semibold text-main">Existing linked analysis sessions</p><div className="mt-1 flex flex-wrap gap-2">{linkedSessions.map((session) => session.source_ref?.run_id ? <Button key={session.id} variant="outline" size="sm" onClick={() => onOpenRun?.(session.id, session.source_ref!.run_id)}>Reopen RIGA trace · {session.id.slice(0, 12)}</Button> : null)}</div></div> : null}
        </section>
        {onCreateReviewDrafts ? <section className="mt-3 rounded border border-current/10 p-3" aria-label="NIP claims and entity review drafts" data-testid="nip-review-draft-handoff">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="eyebrow">Canonical NIP review drafts</p><p className="mt-1 text-[10px] text-muted">Separate from the RIGA JSON analysis. This explicit extraction action creates evidence-checked NIP claim and entity candidates; it does not accept claims or resolve entities.</p></div><Button size="sm" disabled={reviewDraftBusy || !reviewDraftAvailable} onClick={onCreateReviewDrafts}>{reviewDraftBusy ? 'Creating review drafts…' : 'Extract claims & entities for review'}</Button></div>
          {!reviewDraftAvailable ? <p className="mt-2 text-[10px] text-amber-700" role="status">NIP extraction is unavailable or awaiting provider consent. Check the Extraction provider status before running it.</p> : null}
          {reviewDraftStatus ? <p className={`mt-2 text-[10px] ${reviewDraftStatus.isError ? 'text-amber-700' : 'text-muted'}`} role={reviewDraftStatus.isError ? 'alert' : 'status'}>{reviewDraftStatus.message}</p> : null}
          {reviewDraftResult ? <div className="mt-2" data-testid="nip-review-draft-result"><p className="text-[10px] text-main">Extraction run <code>{reviewDraftResult.extractionRunId}</code> · {reviewDraftResult.model} · {reviewDraftResult.claimsCount} claim draft{reviewDraftResult.claimsCount === 1 ? '' : 's'} · {reviewDraftResult.entityCandidatesCount} entity candidate{reviewDraftResult.entityCandidatesCount === 1 ? '' : 's'} · no review decisions recorded</p><div className="mt-2 flex flex-wrap gap-2">{reviewDraftResult.claimsCount > 0 && onOpenClaims ? <Button variant="outline" size="sm" onClick={onOpenClaims}>Review claims</Button> : null}{reviewDraftResult.entityCandidatesCount > 0 && onOpenEntities ? <Button variant="outline" size="sm" onClick={onOpenEntities}>Resolve entity candidates</Button> : null}</div></div> : null}
        </section> : null}
        {status ? <p className={`narrative-dialog-status${statusIsError ? ' is-error' : ''}`} role={statusIsError ? 'alert' : 'status'}>{status}</p> : null}
      </div>
    </div>
  )
}

export function ClaimExplorer({ claims, events, selectedClaimId, onSelectClaim, onBack, onOpenVideoEpisode, onOpenEvent, asOf, onClaimsChanged }: { claims: NipClaim[]; events: NipEvent[]; selectedClaimId?: string; onSelectClaim: (claim: NipClaim) => void; onBack?: () => void; onOpenVideoEpisode?: (projectId: string, episodeId: string, claimId: string) => void; onOpenEvent?: (eventId: string) => void; asOf?: string | null; onClaimsChanged?: () => Promise<void> }) {
  const [createVideoOpen, setCreateVideoOpen] = useState(false)
  const [tierFilter, setTierFilter] = useState<string>('all')
  const [reviewFilter, setReviewFilter] = useState<string>('all')
  const [textFilter, setTextFilter] = useState('')
  const [sort, setSort] = useState<'corroboration' | 'confidence'>('corroboration')
  const [corroboration, setCorroboration] = useState<{ distinctSourceCount: number; contradicting: Array<Record<string, unknown>> } | null>(null)
  const [corroborationError, setCorroborationError] = useState<string | null>(null)
  const [reviewer, setReviewer] = useState('local-user')
  const [reviewReason, setReviewReason] = useState('Verified against the retained source evidence.')
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewMessage, setReviewMessage] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const eventById = useMemo(() => new Map(events.map((event) => [event.event_id, event])), [events])
  // Corroboration = distinct sources agreeing. NIP claims cite evidence
  // events, so the cited-source count is exact from the claim itself; the
  // scraper's query_claim_corroboration adds the contradicting-claims
  // section when the claim also exists in the lake.
  const citedSources = useCallback((claim: NipClaim) => [...new Set(claim.evidence.map((evidence) => eventById.get(evidence.event_id)?.source_id).filter((source): source is string => Boolean(source)))], [eventById])
  const visibleClaims = useMemo(() => [...claims]
    .filter((claim) => tierFilter === 'all' || claim.extraction_tier === tierFilter)
    .filter((claim) => reviewFilter === 'all' || claim.review_status === reviewFilter)
    .filter((claim) => matchesAllFilterWords(searchText(
      claim.claim_id,
      claim.claim_text,
      claim.speaker_or_author,
      claim.extraction_run_id,
      claim.evidence.map((evidence) => `${evidence.event_id} ${evidence.quote ?? ''}`).join(' '),
      claim.evidence.map((evidence) => eventById.get(evidence.event_id)?.source_id ?? '').join(' '),
    ), textFilter))
    .sort((a, b) => sort === 'confidence' ? b.confidence_millis - a.confidence_millis : citedSources(b).length - citedSources(a).length || b.confidence_millis - a.confidence_millis),
  [claims, tierFilter, reviewFilter, textFilter, sort, citedSources, eventById])
  const selected = claims.find((claim) => claim.claim_id === selectedClaimId) ?? visibleClaims[0] ?? claims[0]
  const selectedCorroborationId = selected?.claim_id
  useEffect(() => {
    setCorroboration(null)
    setCorroborationError(null)
    if (!selectedCorroborationId || !asOf) return
    let cancelled = false
    void scraperApi.queryClaimCorroboration({ asOf, claimId: selectedCorroborationId })
      .then((result) => { if (!cancelled) setCorroboration({ distinctSourceCount: result.distinct_source_count, contradicting: result.contradicting }) })
      .catch((reason: unknown) => { if (!cancelled) setCorroborationError(reason instanceof Error ? reason.message : 'Corroboration could not be loaded.') })
    return () => { cancelled = true }
  }, [selectedCorroborationId, asOf])
  if (!selected) return <div className="narrative-empty"><ShieldCheck size={25} /><p>No claims have been extracted yet.</p><span>Open a retained transcript and run Extract claims with the host-selected provider. Remote transcript processing requires explicit provider/model consent; only claims with exact source evidence are committed.</span></div>
  const reviewClaim = async (reviewStatus: 'accepted' | 'rejected' | 'correction_requested') => {
    if (!reviewer.trim() || !reviewReason.trim()) {
      setReviewError('Reviewer and review reason are required.')
      return
    }
    setReviewBusy(true)
    setReviewError(null)
    setReviewMessage(null)
    try {
      await narrativeApi.reviewNipClaim({ claimId: selected.claim_id, reviewStatus, reviewer: reviewer.trim(), reason: reviewReason.trim() })
      setReviewMessage(`Review appended: ${reviewStatus.replace('_', ' ')}.`)
      if (onClaimsChanged) await onClaimsChanged()
    } catch (cause) {
      setReviewError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setReviewBusy(false)
    }
  }
  const selectedSources = citedSources(selected)
  return (
    <>
    <div className="claim-explorer-grid">
      <div className="claim-list" aria-label="Claims">
        <div className="space-y-2 border-b border-line p-2" data-testid="claim-filters">
          <label className="block text-[10px] text-muted">Filter claims <input type="search" aria-label="Filter claims" placeholder="Claim, source, event, or quote…" value={textFilter} onChange={(event) => setTextFilter(event.target.value)} data-testid="claim-filter-text" className="mt-1 w-full" /></label>
          <label className="block text-[10px] text-muted">Tier <select aria-label="Filter claims by tier" value={tierFilter} onChange={(event) => setTierFilter(event.target.value)} data-testid="claim-filter-tier" className="w-full"><option value="all">All tiers</option><option value="tier0_lexicon">tier0 · fast glance (lexicon)</option><option value="tier1_onnx">tier1 · fast glance (FinBERT)</option><option value="tier2_llm">tier2 · LLM</option></select></label>
          <label className="block text-[10px] text-muted">Review status <select aria-label="Filter claims by review status" value={reviewFilter} onChange={(event) => setReviewFilter(event.target.value)} data-testid="claim-filter-review" className="w-full"><option value="all">All statuses</option><option value="fast_glance">fast_glance</option><option value="llm_verified">llm_verified</option><option value="llm_corrected">llm_corrected</option><option value="llm_rejected">llm_rejected</option><option value="llm_disputed">llm_disputed</option></select></label>
          <label className="block text-[10px] text-muted">Sort <select aria-label="Sort claims" value={sort} onChange={(event) => setSort(event.target.value as 'corroboration' | 'confidence')} data-testid="claim-sort" className="w-full"><option value="corroboration">Corroboration</option><option value="confidence">Confidence</option></select></label>
          <p className="text-[10px] text-muted">{visibleClaims.length} of {claims.length} claims</p>
        </div>
        {visibleClaims.map((claim) => <button type="button" key={claim.claim_id} className={`claim-list-item ${claim.claim_id === selected.claim_id ? 'is-selected' : ''}`} onClick={() => onSelectClaim(claim)} data-testid={`claim-row-${claim.claim_id}`}><span className="claim-confidence" aria-hidden style={{ '--confidence': `${Math.min(100, Math.max(0, claim.confidence_millis / 10))}%` } as CSSProperties} /><span className="min-w-0 flex-1 text-left"><strong className="line-clamp-2 text-xs text-main">{claim.claim_text}</strong><small>{confidenceLabel(claim.confidence_millis)} · {claim.evidence.length} evidence link{claim.evidence.length === 1 ? '' : 's'} · {citedSources(claim).length} source{citedSources(claim).length === 1 ? '' : 's'}</small><span className="mt-1 flex flex-wrap gap-1"><span className="narrative-chip">{tierLabel(claim.extraction_tier)}</span><span className="narrative-chip">{reviewStatusLabel(claim.review_status)}</span></span></span><ChevronRight size={14} className="shrink-0 text-muted" /></button>)}
      </div>
      <article className="claim-detail" aria-label="Claim details">
        <div className="flex items-start justify-between gap-4"><div><p className="eyebrow">Evidence-linked claim</p><h2 className="mt-1 text-base font-semibold text-main">{selected.claim_text}</h2></div><div className="flex flex-wrap items-center justify-end gap-2"><Button size="sm" onClick={() => setCreateVideoOpen(true)}><Clapperboard size={13} /> Create video episode</Button>{onBack ? <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={13} /> Events</Button> : null}</div></div>
        <div className="claim-meta-grid"><div><span>Confidence</span><b>{confidenceLabel(selected.confidence_millis)}</b></div><div><span>Speaker / author</span><b>{selected.speaker_or_author || 'Not specified'}</b></div><div><span>Extracted</span><b>{formatDate(selected.extracted_at)}</b></div><div><span>Run</span><b className="font-mono text-[10px]">{selected.extraction_run_id}</b></div></div>
        <div className="mt-3 flex flex-wrap gap-1" data-testid="claim-tier-badges">
          <span className="narrative-chip" data-testid={`claim-tier-${selected.claim_id}`}>{tierLabel(selected.extraction_tier)}</span>
          <span className="narrative-chip" data-testid={`claim-review-${selected.claim_id}`}>{reviewStatusLabel(selected.review_status)}</span>
          <span className="narrative-chip" data-testid={`claim-corroboration-${selected.claim_id}`}>{corroboration ? `${corroboration.distinctSourceCount} distinct source${corroboration.distinctSourceCount === 1 ? '' : 's'} agree` : `${selectedSources.length} source${selectedSources.length === 1 ? '' : 's'} cited`}</span>
        </div>
        <section className="mt-4 rounded border border-line p-3" aria-label="Claim review" data-testid={`claim-review-panel-${selected.claim_id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="eyebrow">Human claim review</p><p className="mt-1 text-[10px] text-muted">Claim ID: <code className="select-all">{selected.claim_id}</code></p></div><span className="narrative-chip">Current: {reviewStatusLabel(selected.review_status)}</span></div>
          <p className="mt-2 text-[10px] text-muted">Review decisions are appended separately and do not overwrite the original extraction tier or model provenance.</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2"><label className="text-[10px] text-muted">Reviewer<input className="narrative-input mt-1 w-full" value={reviewer} onChange={(event) => setReviewer(event.target.value)} /></label><label className="text-[10px] text-muted">Reason<input className="narrative-input mt-1 w-full" value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} /></label></div>
          {reviewError ? <p className="mt-2 text-[10px] text-amber-700" role="alert">{reviewError}</p> : null}
          {reviewMessage ? <p className="mt-2 text-[10px] text-muted" role="status">{reviewMessage}</p> : null}
          <div className="mt-2 flex flex-wrap gap-2"><Button size="sm" disabled={reviewBusy} onClick={() => void reviewClaim('accepted')}>{reviewBusy ? 'Saving…' : 'Accept claim'}</Button><Button size="sm" variant="outline" disabled={reviewBusy} onClick={() => void reviewClaim('correction_requested')}>Request correction</Button><Button size="sm" variant="outline" disabled={reviewBusy} onClick={() => void reviewClaim('rejected')}>Reject claim</Button></div>
        </section>
        {!selected.extraction_tier ? <p className="mt-2 text-[11px] text-red-600" role="alert" data-testid="claim-no-tier">Unlabelled claim: no extraction tier recorded. A claim without its tier is invalid — do not use it as evidence.</p> : null}
        {selected.review_status === 'llm_rejected' ? <p className="mt-2 text-[11px] text-red-600" role="alert">LLM-rejected claim — kept for the audit trail, never used as evidence.</p> : null}
        {corroboration?.contradicting.length ? <section className="mt-4"><h3 className="text-xs font-semibold uppercase tracking-wide text-main">Contradicting claims</h3><ul className="mt-2 space-y-1">{corroboration.contradicting.map((entry, index) => <li key={index} className="text-[11px] text-main">{(entry.claim_text as string | undefined) ?? (entry.object as string | undefined) ?? JSON.stringify(entry)}</li>)}</ul></section> : corroborationError ? <p className="mt-2 text-[10px] text-muted">Lake corroboration unavailable for this NIP-native claim ({corroborationError}); corroboration above counts the sources cited in its evidence.</p> : null}
        <section className="mt-5"><div className="flex items-center gap-2"><BookOpen size={14} className="text-primary" /><h3 className="text-xs font-semibold uppercase tracking-wide text-main">Source evidence</h3></div><div className="mt-2 space-y-2">{selected.evidence.map((evidence, index) => { const event = eventById.get(evidence.event_id); return <div className="evidence-card" key={`${evidence.event_id}-${index}`} data-testid={`claim-evidence-${evidence.event_id}`}><div className="flex flex-wrap items-center justify-between gap-2"><code className="break-all text-[10px] text-muted">Event ID: {evidence.event_id}</code>{onOpenEvent ? <Button variant="outline" size="sm" onClick={() => onOpenEvent(evidence.event_id)}>Open source event</Button> : null}</div><p className="mt-1 text-[10px] text-muted">{event ? `${event.source_id} · published ${formatDate(event.times.published_at)}` : 'Not in the currently loaded event page; use Open source event to fetch this canonical record.'}</p>{evidence.quote ? <blockquote>“{evidence.quote}”</blockquote> : <p className="mt-2 text-[11px] text-muted">No quote or span was provided by this source format.</p>}{event ? <p className="mt-2 text-[10px] text-muted">Ingested {formatDate(event.times.ingested_at)}</p> : null}</div> })}</div></section>
        <section className="mt-5 border-t border-line pt-4"><p className="eyebrow">Derivation provenance</p><dl className="narrative-provenance"><div><dt>Provider</dt><dd>{selected.provider}</dd></div>{selected.provider_kind ? <div><dt>Provider type</dt><dd>{selected.provider_kind}</dd></div> : null}{selected.provider_profile_id ? <div><dt>Profile</dt><dd>{selected.provider_profile_id}</dd></div> : null}<div><dt>Model</dt><dd>{selected.model}</dd></div>{selected.reasoning_effort ? <div><dt>Reasoning</dt><dd>{selected.reasoning_effort}</dd></div> : null}<div><dt>Prompt / schema</dt><dd>{selected.prompt_version}</dd></div></dl></section>
      </article>
    </div>
    {createVideoOpen ? <CreateVideoEpisodeDialog claim={selected} onClose={() => setCreateVideoOpen(false)} onOpenVideoEpisode={onOpenVideoEpisode} /> : null}
    </>
  )
}

function EtfMappingForm({ events, onSaved }: { events: NipEvent[]; onSaved: () => Promise<void> }) {
  const [ticker, setTicker] = useState('')
  const [narrativeId, setNarrativeId] = useState('')
  const [rationale, setRationale] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const submit = async (event: FormEvent) => {
    event.preventDefault(); const evidence = events[0]?.event_id; if (!evidence || !ticker.trim() || !narrativeId.trim() || !rationale.trim()) { setMessage('Add a narrative, ticker, rationale, and retain at least one event first.'); return }
    setSaving(true); setMessage(null)
    try { const now = new Date().toISOString(); await narrativeApi.saveEtfMapping({ mapping_id: `mapping-${Date.now()}`, narrative_id: narrativeId.trim(), ticker: ticker.trim().toUpperCase(), rationale: rationale.trim(), evidence_event_ids: [evidence], author: 'local-analyst', reviewer: null, version: 1, effective_from: now, effective_to: null, known_at: now, review_status: 'unreviewed', ticker_status: 'unknown', market_data_coverage: 'unavailable', mapping_validity: 'pending_review', supersedes_mapping_id: null, created_at: now }); setTicker(''); setNarrativeId(''); setRationale(''); setMessage('Mapping saved as an unreviewed research record.'); await onSaved() } catch (error) { setMessage(error instanceof Error ? error.message : 'Mapping could not be saved.') } finally { setSaving(false) }
  }
  return <form className="evidence-card space-y-2" onSubmit={submit}><p className="eyebrow">Add manual mapping revision</p><div className="grid gap-2 sm:grid-cols-2"><input aria-label="Narrative ID" placeholder="Narrative ID" value={narrativeId} onChange={(event) => setNarrativeId(event.target.value)} /><input aria-label="ETF ticker" placeholder="ETF ticker" value={ticker} onChange={(event) => setTicker(event.target.value)} /></div><textarea aria-label="Mapping rationale" placeholder="Why is this association worth researching?" value={rationale} onChange={(event) => setRationale(event.target.value)} /><p className="text-[10px] text-muted">Evidence defaults to the first retained event: {events[0]?.event_id ?? 'none available'}. Ticker existence and market-data coverage remain unknown/unavailable until separately verified.</p><Button type="submit" size="sm" disabled={saving}>{saving ? 'Saving…' : 'Save mapping revision'}</Button>{message ? <p className="text-[10px] text-muted">{message}</p> : null}</form>
}

export function NarrativeWorkspace({ view = 'overview', onOpenVideoEpisode, onNipEpisodeSelection, importRefreshSignal = 0, onOpenThesisVideo }: { view?: NarrativeView; onOpenVideoEpisode?: (projectId: string, episodeId: string, claimId: string) => void; onNipEpisodeSelection?: (episode: NipPodcastEpisode | null, event: NipEvent | null, status?: { loading: boolean; error: string | null }) => void; importRefreshSignal?: number; onOpenThesisVideo?: (thesisId: string, transcriptId: string) => void }) {
  const [confirm, confirmDialog] = useConfirm()
  const [health, setHealth] = useState<NipHealth | null>(null)
  const [events, setEvents] = useState<NipEvent[]>([])
  const [claims, setClaims] = useState<NipClaim[]>([])
  const [theses, setTheses] = useState<NipThesis[]>([])
  const [scraperStatus, setScraperStatus] = useState<ScraperStatus | null>(null)
  const [scraperError, setScraperError] = useState<string | null>(null)
  const [watchlist, setWatchlist] = useState<WatchlistChanges | null>(null)
  const [watchlistError, setWatchlistError] = useState<string | null>(null)
  /** Global point-in-time decision time (revamp §c.4): default is the last completed scrape, never wall-clock now. */
  const [asOf, setAsOf] = useState<string | null>(null)
  const [asOfDraft, setAsOfDraft] = useState('')
  const asOfUserSet = useRef(false)
  const [entitiesInitial, setEntitiesInitial] = useState<string | null>(null)
  const [triageTickersInitial, setTriageTickersInitial] = useState('')
  const [subscriptions, setSubscriptions] = useState<NipPodcastSubscription[]>([])
  const [sources, setSources] = useState<NipSource[]>([])
  const [episodes, setEpisodes] = useState<NipPodcastEpisode[]>([])
  const [episodeTotal, setEpisodeTotal] = useState(0)
  const [episodeNextOffset, setEpisodeNextOffset] = useState<number | null>(null)
  const [episodesLoading, setEpisodesLoading] = useState(true)
  const [episodeFilters, setEpisodeFilters] = useState<EpisodeFilters>({ sort: 'published_desc', sourceId: 'all', title: '' })
  const [selectedNotebookEpisodeKey, setSelectedNotebookEpisodeKey] = useState<string | null>(null)
  const [capabilities, setCapabilities] = useState<NipCapabilities | null>(null)
  const episodeRequest = useRef(0)
  const episodeSelectionRequest = useRef(0)
  const [transcribingKey, setTranscribingKey] = useState<string | null>(null)
  const [transcribeMessage, setTranscribeMessage] = useState<string | null>(null)
  const [transcribeError, setTranscribeError] = useState(false)
  const [jobs, setJobs] = useState<NipTranscriptionJob[]>([])
  const [asrStatus, setAsrStatus] = useState<NipAsrStatus | null>(null)
  const [asrPreparing, setAsrPreparing] = useState(false)
  const [asrMessage, setAsrMessage] = useState<string | null>(null)
  const [mediaArtifacts, setMediaArtifacts] = useState<NipMediaArtifact[]>([])
  const [mediaBase, setMediaBase] = useState<string | null>(null)
  const [mediaLoading, setMediaLoading] = useState(false)
  const [mediaMessage, setMediaMessage] = useState<string | null>(null)
  const [clusters, setClusters] = useState<NipNarrativeCluster[]>([])
  const [signalSnapshot, setSignalSnapshot] = useState<import('../types').NipNarrativeSignalSnapshot | null>(null)
  const [radarHourlyCount, setRadarHourlyCount] = useState(0)
  const [nipCanonicalEntityCount, setNipCanonicalEntityCount] = useState(0)
  const [nipUnresolvedMentionCount, setNipUnresolvedMentionCount] = useState(0)
  const [definedWorkerCount, setDefinedWorkerCount] = useState(0)
  const [workerProfileCount, setWorkerProfileCount] = useState(0)
  const [mappings, setMappings] = useState<NipEtfMapping[]>([])
  const [editorialCandidates, setEditorialCandidates] = useState<NipEditorialCandidate[]>([])
  const [resourceStatus, setResourceStatus] = useState<NipResourceStatus | null>(null)
  const [providerStatus, setProviderStatus] = useState<NipProviderStatus | null>(null)
  const [providerBusy, setProviderBusy] = useState(false)
  const [providerMessage, setProviderMessage] = useState<string | null>(null)
  const [providerMessageIsError, setProviderMessageIsError] = useState(false)
  const [extractElapsed, setExtractElapsed] = useState(0)
  const [extracting, setExtracting] = useState(false)
  const [graph, setGraph] = useState<NipNarrativeGraph | null>(null)
  const [clusterMessage, setClusterMessage] = useState<string | null>(null)
  const [rebuildingClusters, setRebuildingClusters] = useState(false)
  const [selectedEvent, setSelectedEvent] = useState<NipEvent | null>(null)
  const [eventDetailFrame, setEventDetailFrame] = useState({ left: 48, top: 48, width: 760, height: 680 })
  const eventDetailDrag = useRef<{ pointerX: number; pointerY: number; left: number; top: number } | null>(null)
  const [canonicalEventDetail, setCanonicalEventDetail] = useState<CanonicalEventDetail | null>(null)
  const [transcriptEvent, setTranscriptEvent] = useState<NipEvent | null>(null)
  const [eventTranscriptionMessage, setEventTranscriptionMessage] = useState<string | null>(null)
  const [transcriptAnalysis, setTranscriptAnalysis] = useState<TranscriptRunView | null>(null)
  const [linkedTranscriptSessions, setLinkedTranscriptSessions] = useState<TranscriptAnalysisSession[]>([])
  const [transcriptRigaProvider, setTranscriptRigaProvider] = useState<RigaProviderView | null>(null)
  const [transcriptAnalysisBusy, setTranscriptAnalysisBusy] = useState(false)
  const [transcriptSessionLookupBusy, setTranscriptSessionLookupBusy] = useState(false)
  const [transcriptReviewDraftBusy, setTranscriptReviewDraftBusy] = useState(false)
  const [transcriptReviewDraftResult, setTranscriptReviewDraftResult] = useState<TranscriptReviewDraftResult | null>(null)
  const [transcriptReviewDraftStatus, setTranscriptReviewDraftStatus] = useState<TranscriptReviewDraftStatus | null>(null)
  const transcriptRigaTransport = useRef<TranscriptAnalysisTransport | null>(null)
  const transcriptRigaConnecting = useRef<Promise<TranscriptAnalysisTransport> | null>(null)
  const activeTranscriptRun = useRef<{ eventId: string; runId: string; sessionId?: string } | null>(null)
  const transcriptRunEventHandler = useRef<(envelope: TranscriptRunEnvelope) => void>(() => undefined)
  const transcriptAnalysisOperation = useRef<TranscriptAnalysisOperation | null>(null)
  const [derivedMessage, setDerivedMessage] = useState<string | null>(null)
  const [derivedBusy, setDerivedBusy] = useState(false)
  const [selectedClaimId, setSelectedClaimId] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [unifiedRuntimeStatus, setUnifiedRuntimeStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking')
  const [evidencePage, setEvidencePage] = useState<NarrativeEvidencePage | null>(null)
  const [evidenceLoading, setEvidenceLoading] = useState(false)
  const [evidenceError, setEvidenceError] = useState<string | null>(null)
  const [scraperProfileBusy, setScraperProfileBusy] = useState<string | null>(null)
  const [scraperProfileMessage, setScraperProfileMessage] = useState<string | null>(null)
  const [activeView, setActiveView] = useState<NarrativeView>(view)
  const [eventReviewFilter, setEventReviewFilter] = useState('')
  const [viewSearch, setViewSearch] = useState('')
  const [eventReviewTab, setEventReviewTab] = useState<'evidence' | 'episodes' | 'events' | 'clusters' | 'transcription' | 'media'>('evidence')
  const [workerScheduleTab, setWorkerScheduleTab] = useState<'workers' | 'schedules' | 'diagnostics'>(view === 'schedules' ? 'schedules' : 'workers')
  const handleRadarRowsCountChange = useCallback((count: number) => setRadarHourlyCount(count), [])
  const handleNipEntityCountsChange = useCallback((counts: { canonicalEntities: number; unresolvedMentions: number }) => {
    setNipCanonicalEntityCount(counts.canonicalEntities)
    setNipUnresolvedMentionCount(counts.unresolvedMentions)
  }, [])
  const handleWorkerCountChange = useCallback((count: number) => setDefinedWorkerCount(count), [])
  const handleSourceCountsChange = useCallback((counts: { registeredSources: number; workerProfiles: number }) => setWorkerProfileCount(counts.workerProfiles), [])

  const ensureTranscriptRigaTransport = useCallback(async (): Promise<TranscriptAnalysisTransport> => {
    let transport = transcriptRigaTransport.current
    if (!transport) {
      const listeners = {
        onEvent: (envelope: TranscriptRunEnvelope) => transcriptRunEventHandler.current(envelope),
        onProviderConfigured: (_endpoint: string, model: string, _reasoning: string, _kind: string, _api: string, _subagent: string, providerId?: string) => {
          setTranscriptRigaProvider({ providerId: providerId ?? null, model })
        },
      }
      transport = (isTauriRuntime() ? createTauriTransport({ listeners }) : createHttpTransport('', listeners)) as unknown as TranscriptAnalysisTransport
      transcriptRigaTransport.current = transport
    }
    if (!transcriptRigaConnecting.current) {
      const connectedTransport = transport
      transcriptRigaConnecting.current = connectedTransport.connect().then(() => connectedTransport).catch((reason) => {
        connectedTransport.close()
        transcriptRigaTransport.current = null
        transcriptRigaConnecting.current = null
        throw reason
      })
    }
    return transcriptRigaConnecting.current
  }, [])

  transcriptRunEventHandler.current = (envelope) => {
    const active = activeTranscriptRun.current
    if (!active || envelope.run_id !== active.runId || (active.sessionId && envelope.session_id !== active.sessionId)) return
    const raw = envelope.event
    const pair = typeof raw === 'string' ? [raw, {}] : raw && typeof raw === 'object' ? Object.entries(raw as Record<string, unknown>)[0] ?? ['', {}] : ['', {}]
    const [kind, value] = pair
    const payload = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const appendActivity = (message: string) => setTranscriptAnalysis((current) => current?.runId === active.runId ? { ...current, activity: [...current.activity, message].slice(-8) } : current)
    if (kind === 'RunStarted') setTranscriptAnalysis((current) => current?.runId === active.runId ? { ...current, state: 'running' } : current)
    else if (kind === 'TextDelta' && typeof payload.delta === 'string') setTranscriptAnalysis((current) => current?.runId === active.runId ? { ...current, output: current.output + payload.delta } : current)
    else if (kind === 'RunCompleted') setTranscriptAnalysis((current) => current?.runId === active.runId ? { ...current, state: 'completed', output: typeof payload.output === 'string' ? payload.output : current.output } : current)
    else if (kind === 'RunFailed') setTranscriptAnalysis((current) => current?.runId === active.runId ? { ...current, state: 'failed', error: typeof payload.message === 'string' ? payload.message : 'RIGA run failed.' } : current)
    else if (kind === 'ProviderWarning' && typeof payload.message === 'string') appendActivity(`Provider warning: ${payload.message}`)
    else if (kind === 'ToolCallStarted') {
      const call = payload.call && typeof payload.call === 'object' ? payload.call as Record<string, unknown> : {}
      appendActivity(`Tool activity: ${String(call.name ?? call.tool ?? 'tool call')} started`)
    } else if (kind === 'ToolResult') appendActivity(`Tool activity: ${JSON.stringify(payload.result ?? payload).slice(0, 240)}`)
  }

  useEffect(() => () => {
    transcriptRigaTransport.current?.close()
    transcriptRigaTransport.current = null
    transcriptRigaConnecting.current = null
  }, [])

  useEffect(() => {
    if (!transcriptEvent) {
      setLinkedTranscriptSessions([])
      setTranscriptAnalysis(null)
      setTranscriptSessionLookupBusy(false)
      activeTranscriptRun.current = null
      transcriptAnalysisOperation.current = null
      return
    }
    let mounted = true
    setTranscriptSessionLookupBusy(true)
    void (async () => {
      try {
        const transport = await ensureTranscriptRigaTransport()
        const sessions = await findLinkedTranscriptSessions(transport, transcriptEvent.event_id)
        if (!mounted) return
        setLinkedTranscriptSessions(sessions)
        const linked = sessions[sessions.length - 1]
        const runId = linked?.source_ref?.run_id
        if (!linked || !runId) return
        const [history, activeRuns] = await Promise.all([transport.sessionHistory(linked.id), transport.listActiveRuns()])
        if (!mounted) return
        const active = activeRuns.some((run) => run.run_id === runId && run.session_id === linked.id)
        const assistantTurns = history.filter((turn) => turn.role === 'assistant')
        const output = assistantTurns[assistantTurns.length - 1]?.content ?? ''
        activeTranscriptRun.current = { eventId: transcriptEvent.event_id, sessionId: linked.id, runId }
        setTranscriptAnalysis({
          eventId: transcriptEvent.event_id,
          sessionId: linked.id,
          runId,
          state: active ? 'running' : output ? 'completed' : 'failed',
          output,
          error: !active && !output ? 'The linked RIGA session has no retained final response.' : null,
          activity: [],
        })
        if (active) await transport.resumeRun(runId, 0)
      } catch {
        if (mounted) setLinkedTranscriptSessions([])
      } finally {
        if (mounted) setTranscriptSessionLookupBusy(false)
      }
    })()
    return () => { mounted = false }
  }, [transcriptEvent?.event_id, ensureTranscriptRigaTransport])

  useEffect(() => {
    let mounted = true
    // Use the active NIP transport instead of probing the optional HTTP health
    // route directly. Tauri owns NIP through IPC, so `/api/v1/health` can return
    // a misleading Vite 502 even while the desktop service is reachable.
    void narrativeApi.health()
      .then(() => { if (mounted) setUnifiedRuntimeStatus('ready') })
      .catch(() => { if (mounted) setUnifiedRuntimeStatus('unavailable') })
    return () => { mounted = false }
  }, [])

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [nextHealth, page, nextClaims, nextSubscriptions, nextClusters, nextSignals, nextMappings, nextEditorial, nextResource, nextGraph, nextProvider, nextSources, nextCapabilities, nextTheses, nextScraper, nextWorkers, nextNipEntities, nextNipMentions] = await Promise.all([narrativeApi.health(), narrativeApi.searchEvents({ limit: 50, asOf: asOf ?? undefined }), narrativeApi.listClaims(), narrativeApi.listPodcastSubscriptions(), narrativeApi.listNarrativeClusters().catch(() => []), narrativeApi.signalSnapshot(asOf ?? undefined).catch(() => null), narrativeApi.listEtfMappings().catch(() => []), narrativeApi.listEditorialCandidates().catch(() => []), narrativeApi.resourceStatus().catch(() => null), narrativeApi.listNarrativeGraph().catch(() => null), narrativeApi.providerStatus().catch(() => null), narrativeApi.listSources(true).catch(() => []), narrativeApi.capabilities().catch(() => null), (narrativeApi.listTheses?.() ?? Promise.resolve([])).catch(() => []), scraperApi.scrapeStatus().catch((reason: unknown) => { setScraperError(reason instanceof Error ? reason.message : 'Sidecar unavailable'); return null }), scraperApi.listWorkers().catch(() => null), narrativeApi.listNipEntities(100).catch(() => []), narrativeApi.listNipEntityMentions({ unresolvedOnly: true, limit: 100 }).catch(() => [])])
      setHealth(nextHealth); setEvents(page.events); setClaims(nextClaims); setSubscriptions(nextSubscriptions); setClusters(nextClusters); setSignalSnapshot(nextSignals); setMappings(nextMappings); setEditorialCandidates(nextEditorial); setResourceStatus(nextResource); setGraph(nextGraph); setProviderStatus(nextProvider); setSources(nextSources); setCapabilities(nextCapabilities); setTheses(nextTheses); setScraperStatus(nextScraper); if (nextScraper) setScraperError(null); setDefinedWorkerCount(nextWorkers?.items.length ?? 0); setNipCanonicalEntityCount(nextNipEntities.length); setNipUnresolvedMentionCount(nextNipMentions.length); setWorkerProfileCount(nextScraper?.site_inventory?.length ?? 0)
      // Default as_of: last completed scrape, not wall-clock now.
      if (!asOfUserSet.current) {
        const scrapeFinishedAt = nextScraper?.last_run && typeof nextScraper.last_run.finished_at === 'string' ? nextScraper.last_run.finished_at : null
        const nextAsOf = nextScraper?.lake.max_ingested_at ?? scrapeFinishedAt ?? nextSignals?.as_of ?? null
        if (nextAsOf) { setAsOf(nextAsOf); setAsOfDraft(nextAsOf.slice(0, 16)) }
      }
      setSelectedClaimId((current) => current && nextClaims.some((claim) => claim.claim_id === current) ? current : nextClaims[0]?.claim_id)
    } catch (reason) { setHealth(null); setError(reason instanceof Error ? reason.message : typeof reason === 'string' && reason.trim() ? reason : 'The local NIP endpoint did not respond.') } finally { setLoading(false) }
  }, [asOf])

  const loadEvidence = useCallback(async () => {
    if (!asOf) { setEvidencePage(null); return }
    setEvidenceLoading(true)
    try {
      const page = await narrativeRepository.listEvidence({ asOf, limit: 50, includeBody: false })
      setEvidencePage(page)
      setEvidenceError(null)
    } catch (reason) {
      setEvidenceError(reason instanceof Error ? reason.message : 'Canonical evidence could not be loaded.')
    } finally { setEvidenceLoading(false) }
  }, [asOf])

  const runScraperProfile = async (siteId: string) => {
    setScraperProfileBusy(siteId)
    setScraperProfileMessage(null)
    try {
      const result = await scraperApi.scrapeTrigger({ sites: [siteId] })
      const status = typeof result.status === 'string' ? result.status : 'completed'
      const runIds = Array.isArray(result.run_ids) ? result.run_ids.filter((value): value is string => typeof value === 'string') : []
      const runId = runIds.length ? ` · run ${runIds.join(', ')}` : typeof result.run_id === 'string' ? ` · run ${result.run_id}` : ''
      const errorText = typeof result.error === 'string' ? ` · ${result.error}` : ''
      const summary = result.summary && typeof result.summary === 'object' ? result.summary as Record<string, unknown> : {}
      const count = (value: unknown) => typeof value === 'number' ? value : 0
      const outcomes = typeof result.outputs === 'number'
        ? ` · ${result.outputs} output items · ${count(result.entities)} entities · ${count(result.claims)} claims`
        : ''
      const itemCounts = ['new', 'duplicate', 'updated', 'skipped', 'needs_headless']
        .filter((key) => count(summary[key]) > 0)
        .map((key) => `${count(summary[key])} ${key.replace('_', ' ')}`)
      const diagnostics = itemCounts.length ? ` · ${itemCounts.join(', ')}` : ''
      setScraperProfileMessage(`fina-scraper site profile ${siteId}: ${status}${runId}${outcomes}${diagnostics}${errorText}. Same-site rows share this single site run. NIP's local transcription action is separate.`)
      await Promise.all([loadEvidence(), load()])
    } catch (reason) {
      setScraperProfileMessage(`fina-scraper profile ${siteId} could not run: ${reason instanceof Error ? reason.message : String(reason)}`)
    } finally {
      setScraperProfileBusy(null)
    }
  }

  // A claim extraction over a full transcript is a minutes-long request. Show
  // that it is running and how long it has been, instead of a frozen label.
  useEffect(() => {
    if (!extracting) { setExtractElapsed(0); return }
    const startedAt = Date.now()
    const timer = window.setInterval(() => setExtractElapsed(Math.round((Date.now() - startedAt) / 1000)), 1_000)
    return () => window.clearInterval(timer)
  }, [extracting])

  const loadEpisodePage = useCallback(async (filters: EpisodeFilters, offset: number, append: boolean) => {
    const requestId = ++episodeRequest.current
    setEpisodesLoading(true)
    try {
      const page = await narrativeApi.listEpisodePage({
        sourceId: filters.sourceId === 'all' ? undefined : filters.sourceId,
        // The API's titleContains parameter is a single substring selector;
        // use the first token as a candidate seed and apply the exact
        // case-insensitive all-word match in EpisodePanel.
        titleContains: filters.title.trim().split(/\s+/).filter(Boolean)[0] || undefined,
        sort: filters.sort,
        limit: 50,
        offset,
      })
      if (requestId !== episodeRequest.current) return
      setEpisodes((current) => append ? [...current, ...page.episodes] : page.episodes)
      setEpisodeTotal(page.total)
      setEpisodeNextOffset(page.next_offset)
    } catch (reason) {
      if (requestId === episodeRequest.current) setError(reason instanceof Error ? reason.message : 'Discovered episodes could not be loaded.')
    } finally {
      if (requestId === episodeRequest.current) setEpisodesLoading(false)
    }
  }, [])

  useEffect(() => {
    const delay = episodeFilters.title.trim() ? 250 : 0
    const handle = window.setTimeout(() => { void loadEpisodePage(episodeFilters, 0, false) }, delay)
    return () => window.clearTimeout(handle)
  }, [episodeFilters, loadEpisodePage])

  const loadMoreEpisodes = useCallback(() => {
    if (episodesLoading || episodeNextOffset === null) return
    void loadEpisodePage(episodeFilters, episodeNextOffset, true)
  }, [episodesLoading, episodeNextOffset, episodeFilters, loadEpisodePage])

  const reloadAll = useCallback(async () => {
    await load()
    await loadEpisodePage(episodeFilters, 0, false)
  }, [load, loadEpisodePage, episodeFilters])

  useEffect(() => { void load() }, [load])
  useEffect(() => { void loadEvidence() }, [loadEvidence])
  useEffect(() => { if (importRefreshSignal > 0) void reloadAll() }, [importRefreshSignal, reloadAll])
  const startEventDetailDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!(event.target as HTMLElement).closest('.tile-header') || (event.target as HTMLElement).closest('button, a, input, textarea, select')) return
    event.preventDefault()
    eventDetailDrag.current = { pointerX: event.clientX, pointerY: event.clientY, left: eventDetailFrame.left, top: eventDetailFrame.top }
  }
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const drag = eventDetailDrag.current
      if (!drag) return
      setEventDetailFrame((frame) => ({ ...frame, left: Math.max(12, Math.min(window.innerWidth - 120, drag.left + event.clientX - drag.pointerX)), top: Math.max(12, Math.min(window.innerHeight - 80, drag.top + event.clientY - drag.pointerY)) }))
    }
    const stop = () => { eventDetailDrag.current = null }
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelectedEvent(null) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('keydown', closeOnEscape)
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('keydown', closeOnEscape) }
  }, [])

  const refreshDue = async () => {
    setRefreshing(true); setError(null)
    try { await narrativeApi.refreshDuePodcastFeeds(); await load(); await loadEpisodePage(episodeFilters, 0, false) } catch (reason) { setError(reason instanceof Error ? reason.message : 'The refresh cycle failed.') } finally { setRefreshing(false) }
  }

  const transcribeEpisode = async (episode: NipPodcastEpisode) => {
    const key = `${episode.source_id}:${episode.source_native_id ?? episode.canonical_url ?? episode.title ?? 'episode'}`
    setTranscribingKey(key); setTranscribeMessage(null); setTranscribeError(false)
    try {
      const job = await narrativeApi.startPodcastTranscription({ sourceId: episode.source_id, sourceNativeId: episode.source_native_id, canonicalUrl: episode.canonical_url })
      setJobs((current) => [job, ...current.filter((candidate) => candidate.job_id !== job.job_id)])
      setTranscribeMessage(`Started ${job.job_id}. Progress, cached audio and any failing step appear below this episode.`)
    } catch (reason) {
      setTranscribeError(true)
      setTranscribeMessage(reason instanceof Error ? reason.message : 'Local transcription could not start; no remote ASR fallback was attempted.')
    } finally { setTranscribingKey(null) }
  }
  const retryTranscriptionDownload = async (job: NipTranscriptionJob) => {
    setTranscribeMessage(null); setTranscribeError(false)
    try {
      const replacement = await narrativeApi.startPodcastTranscription({ sourceId: job.source_id, sourceNativeId: job.source_native_id, canonicalUrl: job.canonical_url })
      setJobs((current) => [replacement, ...current.filter((candidate) => candidate.job_id !== replacement.job_id)])
      setTranscribeMessage(`Started ${replacement.job_id}. The episode audio is being downloaded again.`)
    } catch (reason) {
      setTranscribeError(true)
      setTranscribeMessage(reason instanceof Error ? reason.message : 'The episode audio could not be downloaded again.')
    }
  }

  const loadJobs = useCallback(async () => {
    try { setJobs(await narrativeApi.listPodcastTranscriptionJobs(undefined, 30)); jobsLoaded.current = true } catch { /* the next poll retries */ }
  }, [])

  const loadAsrStatus = useCallback(async () => {
    try { setAsrStatus(await narrativeApi.asrStatus()) } catch { setAsrStatus(null) }
  }, [])

  const loadMedia = useCallback(async () => {
    setMediaLoading(true)
    try {
      setMediaArtifacts(await narrativeApi.listMediaArtifacts(50))
      setMediaMessage(null)
    } catch (reason) {
      setMediaMessage(reason instanceof Error ? reason.message : 'Cached media could not be listed.')
    } finally { setMediaLoading(false) }
  }, [])

  useEffect(() => { void loadJobs(); void loadAsrStatus(); void loadMedia() }, [loadJobs, loadAsrStatus, loadMedia])

  // Watchlist rail (§c.1): the user's tickers are the ETF-mapping tickers.
  // Delta between two as_ofs, via the scraper — best-effort, like the rest
  // of the sidecar data; the rail degrades to an empty state without it.
  const watchlistTickers = useMemo(() => [...new Set(mappings.map((mapping) => mapping.ticker))], [mappings])
  useEffect(() => {
    if (!asOf || !watchlistTickers.length) { setWatchlist(null); return }
    let cancelled = false
    const prev = new Date(new Date(asOf).getTime() - 24 * 60 * 60 * 1000).toISOString()
    void scraperApi.queryWatchlistChanges({ tickers: watchlistTickers, asOfPrev: prev, asOfNow: asOf })
      .then((result) => { if (!cancelled) { setWatchlist(result); setWatchlistError(null) } })
      .catch((reason: unknown) => { if (!cancelled) { setWatchlist(null); setWatchlistError(reason instanceof Error ? reason.message : 'Watchlist unavailable') } })
    return () => { cancelled = true }
  }, [asOf, watchlistTickers])

  const applyAsOf = () => {
    if (!asOfDraft.trim()) return
    const parsed = new Date(asOfDraft)
    if (Number.isNaN(parsed.getTime())) return
    asOfUserSet.current = true
    setAsOf(parsed.toISOString())
  }
  const resetAsOf = () => {
    asOfUserSet.current = false
    const scrapeFinishedAt = scraperStatus?.last_run && typeof scraperStatus.last_run.finished_at === 'string' ? scraperStatus.last_run.finished_at : null
    const next = scraperStatus?.lake.max_ingested_at ?? scrapeFinishedAt ?? signalSnapshot?.as_of ?? null
    if (next) { setAsOf(next); setAsOfDraft(next.slice(0, 16)) }
  }
  useEffect(() => { void nipMediaBaseUrl().then(setMediaBase).catch(() => setMediaBase(null)) }, [])

  const activeJobCount = jobs.filter((job) => jobIsActive(job)).length
  useEffect(() => {
    if (!activeJobCount) return
    const handle = window.setInterval(() => { void loadJobs() }, 1500)
    return () => window.clearInterval(handle)
  }, [activeJobCount, loadJobs])

  const settledJobs = useRef<Set<string> | null>(null)
  const jobsLoaded = useRef(false)

  /**
   * A new transcript changes every derived projection. Rebuild them in the
   * order the service requires — clusters, then the graph that cites them —
   * and reload only after both have committed, so Radar, Timeline, Graph and
   * the cluster panel never read the previous run.
   */
  const refreshDerived = useCallback(async () => {
    setDerivedBusy(true)
    setDerivedMessage('New transcript committed. Rebuilding narrative clusters, radar signals, and the graph…')
    try {
      const nextClusters = await narrativeApi.rebuildNarrativeClusters()
      setClusters(nextClusters)
      const nextGraph = await narrativeApi.rebuildNarrativeGraph()
      setGraph(nextGraph)
      await load()
      await loadEpisodePage(episodeFilters, 0, false)
      await loadMedia()
      setDerivedMessage(`Rebuilt ${nextClusters.length} narrative cluster${nextClusters.length === 1 ? '' : 's'} and the graph. Radar, Timeline, Graph and clusters now read the fresh projection.`)
    } catch (reason) {
      setDerivedMessage(reason instanceof Error ? reason.message : 'The narrative clusters and graph could not be rebuilt from the new transcript.')
      await load()
    } finally { setDerivedBusy(false) }
  }, [load, loadEpisodePage, episodeFilters, loadMedia])

  useEffect(() => {
    const settled = jobs.filter((job) => job.state === 'transcribed' || job.state === 'failed')
    if (settledJobs.current === null) {
      // Seed from the first authoritative list: jobs that finished before this
      // view opened are history, not work this session should re-derive.
      if (!jobsLoaded.current) return
      settledJobs.current = new Set(settled.map((job) => `${job.job_id}:${job.state}`))
      return
    }
    const fresh = settled.filter((job) => !settledJobs.current?.has(`${job.job_id}:${job.state}`))
    if (!fresh.length) return
    for (const job of fresh) settledJobs.current.add(`${job.job_id}:${job.state}`)
    if (fresh.some((job) => job.state === 'transcribed')) { void refreshDerived(); return }
    // A failed run still changes episode state and the cached audio list.
    void load()
    void loadEpisodePage(episodeFilters, 0, false)
    void loadMedia()
  }, [jobs, refreshDerived, load, loadEpisodePage, episodeFilters, loadMedia])

  const cancelTranscription = async (job: NipTranscriptionJob) => {
    try {
      const next = await narrativeApi.cancelPodcastTranscription(job.job_id)
      setJobs((current) => current.map((candidate) => candidate.job_id === next.job_id ? next : candidate))
      // Cancellation changes both the job row and the episode projection. Read
      // both back so a cancelled job cannot hide an already retained transcript
      // or leave the episode stuck in its pre-cancel state.
      await loadJobs()
      await loadEpisodePage(episodeFilters, 0, false)
    } catch (reason) {
      setTranscribeError(true)
      setTranscribeMessage(reason instanceof Error ? reason.message : 'The transcription job could not be cancelled.')
    }
  }

  const openRetainedTranscript = async (episode: { sourceId: string; sourceNativeId?: string | null; canonicalUrl?: string | null }) => {
    try {
      const lookup = await narrativeApi.findPodcastEpisodeEvent({ sourceId: episode.sourceId, sourceNativeId: episode.sourceNativeId, canonicalUrl: episode.sourceNativeId ? undefined : episode.canonicalUrl })
      if (!lookup.event) {
        setTranscribeError(true)
        setTranscribeMessage('No retained event was found for this episode yet. Wait for the job to finish or retry the transcription.')
        return
      }
      setActiveView('overview')
      setTranscribeError(false)
      setTranscribeMessage(null)
      // Show the transcript in a card over the page. Scrolling the event list
      // to the newest row loses the text again as soon as infinite scroll
      // appends the next page of episodes.
      setTranscriptEvent(lookup.event)
    } catch (reason) {
      setTranscribeError(true)
      setTranscribeMessage(reason instanceof Error ? reason.message : 'The retained transcript could not be opened.')
    }
  }

  const selectEpisodeForNotebook = async (episode: NipPodcastEpisode) => {
    const key = `${episode.source_id}:${episode.source_native_id ?? episode.canonical_url ?? episode.title ?? 'episode'}`
    const request = ++episodeSelectionRequest.current
    setSelectedNotebookEpisodeKey(key)
    onNipEpisodeSelection?.(episode, null, { loading: true, error: null })
    try {
      const lookup = await narrativeApi.findPodcastEpisodeEvent({ sourceId: episode.source_id, sourceNativeId: episode.source_native_id, canonicalUrl: episode.source_native_id ? undefined : episode.canonical_url })
      if (request === episodeSelectionRequest.current) onNipEpisodeSelection?.(episode, lookup.event, { loading: false, error: lookup.event ? null : 'No retained transcript was found for this episode. Transcribe it first, then select it again.' })
    } catch (reason) {
      if (request === episodeSelectionRequest.current) onNipEpisodeSelection?.(episode, null, { loading: false, error: reason instanceof Error ? `Transcript lookup failed: ${reason.message}` : 'Transcript lookup failed. Check that the NIP service is available, then select the episode again.' })
    }
  }

  const prepareComfyWorkspace = async () => {
    setAsrPreparing(true); setAsrMessage(null)
    try {
      const report = await narrativeApi.ensureComfyWorkspace()
      setAsrMessage(report.message)
      await loadAsrStatus()
      await load()
    } catch (reason) {
      setAsrMessage(reason instanceof Error ? reason.message : 'The comfy workspace could not be prepared.')
    } finally { setAsrPreparing(false) }
  }

  const deleteMedia = async (artifact: NipMediaArtifact) => {
    if (!(await confirm({ title: 'Delete cached file?', message: `Delete the cached file ${artifact.name}?`, confirmLabel: 'Delete file' }))) return
    try {
      await narrativeApi.deleteMediaArtifact(artifact.job_id, artifact.name)
      await loadMedia()
    } catch (reason) {
      setMediaMessage(reason instanceof Error ? reason.message : 'The cached file could not be deleted.')
    }
  }

  const grantProviderConsent = async () => {
    setProviderBusy(true); setProviderMessage(null)
    try { await narrativeApi.grantRemoteConsent({ actor: 'local-user', reason: 'Confirmed the NIP remote extraction disclosure.' }); setProviderMessage('Remote extraction consent recorded for this provider/model.'); await load() } catch (reason) { setProviderMessage(reason instanceof Error ? reason.message : 'Remote consent could not be recorded.') } finally { setProviderBusy(false) }
  }

  const revokeProviderConsent = async () => {
    setProviderBusy(true); setProviderMessage(null)
    try { await narrativeApi.revokeRemoteConsent({ actor: 'local-user', reason: 'Revoked remote transcript extraction consent.' }); setProviderMessage('Remote extraction consent revoked; transcript text stays local.'); await load() } catch (reason) { setProviderMessage(reason instanceof Error ? reason.message : 'Remote consent could not be revoked.') } finally { setProviderBusy(false) }
  }

  const rebuildClusters = async () => {
    setRebuildingClusters(true); setClusterMessage(null)
    try {
      const next = await narrativeApi.rebuildNarrativeClusters()
      setClusters(next)
      // The graph cites clusters, so it is stale the moment they change.
      const nextGraph = await narrativeApi.rebuildNarrativeGraph()
      setGraph(nextGraph)
      setClusterMessage(`${next.length} narrative cluster${next.length === 1 ? '' : 's'} rebuilt from canonical events; the graph and radar now read them.`)
      await load()
    } catch (reason) {
      setClusterMessage(reason instanceof Error ? reason.message : 'The cluster projection could not be rebuilt.')
    } finally { setRebuildingClusters(false) }
  }

  const rebuildGraph = async () => {
    setClusterMessage(null)
    try {
      const next = await narrativeApi.rebuildNarrativeGraph()
      setGraph(next)
      setClusterMessage(`Graph rebuilt from ${next?.nodes.length ?? 0} nodes and ${next?.edges.length ?? 0} evidence-linked edges.`)
      await load()
    } catch (reason) {
      setClusterMessage(reason instanceof Error ? `Graph rebuild failed: ${reason.message}` : 'The graph projection could not be rebuilt.')
    }
  }

  const extractClaims = async (event: NipEvent) => {
    setExtracting(true); setTranscriptAnalysisBusy(true); setProviderMessage(null); setProviderMessageIsError(false)
    const operation = transcriptAnalysisOperation.current ?? createTranscriptAnalysisOperation()
    transcriptAnalysisOperation.current = operation
    activeTranscriptRun.current = { eventId: event.event_id, runId: operation.runId }
    setTranscriptAnalysis({ eventId: event.event_id, sessionId: '', runId: operation.runId, state: 'starting', output: '', error: null, activity: [] })
    try {
      const source: TranscriptAnalysisSource = {
        eventId: event.event_id,
        sourceId: event.source_id,
        sourceNativeId: event.source_native_id ?? null,
        contentHash: event.content_hash ?? '',
        title: event.source_native_id || event.event_id,
        publishedAt: event.times.published_at,
        text: readableEventText(event.content_text),
      }
      const transport = await ensureTranscriptRigaTransport()
      const result = await startTranscriptAnalysis(transport, source, operation)
      activeTranscriptRun.current = { eventId: event.event_id, runId: result.runId, sessionId: result.session.id }
      setLinkedTranscriptSessions(await findLinkedTranscriptSessions(transport, event.event_id))
      setTranscriptAnalysis((current) => current?.runId === result.runId
        ? { ...current, sessionId: result.session.id }
        : { eventId: event.event_id, sessionId: result.session.id, runId: result.runId, state: 'starting', output: '', error: null, activity: [] })
      if (result.started) {
        transcriptAnalysisOperation.current = null
      } else {
        const activeRuns = await transport.listActiveRuns()
        if (activeRuns.some((run) => run.run_id === result.runId && run.session_id === result.session.id)) {
          setTranscriptAnalysis((current) => current?.runId === result.runId ? { ...current, state: 'running' } : current)
          await transport.resumeRun(result.runId, 0)
        } else {
          const history = await transport.sessionHistory(result.session.id)
          const assistantTurns = history.filter((turn) => turn.role === 'assistant')
          const output = assistantTurns[assistantTurns.length - 1]?.content
          setTranscriptAnalysis((current) => current?.runId === result.runId ? {
            ...current,
            state: output ? 'completed' : 'failed',
            output: output ?? '',
            error: output ? null : 'The linked RIGA run has no retained final response. Open its trace or start a new analysis.',
          } : current)
        }
      }
    } catch (reason) {
      setProviderMessageIsError(true)
      const message = extractionFailureMessage(reason)
      setProviderMessage(message)
      setTranscriptAnalysis((current) => current?.runId === operation.runId ? { ...current, state: 'failed', error: message } : current)
    } finally { setExtracting(false); setTranscriptAnalysisBusy(false) }
  }

  const extractNipReviewDrafts = async (event: NipEvent) => {
    if (transcriptReviewDraftBusy) return
    setTranscriptReviewDraftBusy(true)
    setTranscriptReviewDraftResult(null)
    setTranscriptReviewDraftStatus(null)
    try {
      const extraction = await narrativeApi.extractClaimsFromEvent(event.event_id)
      const result: TranscriptReviewDraftResult = {
        eventId: event.event_id,
        extractionRunId: extraction.extraction_run_id,
        model: extraction.model,
        claimsCount: extraction.claims_count,
        entityCandidatesCount: extraction.entity_candidates_count,
      }
      setTranscriptReviewDraftResult(result)
      setTranscriptReviewDraftStatus({
        eventId: event.event_id,
        message: `Created ${result.claimsCount} claim draft${result.claimsCount === 1 ? '' : 's'} and ${result.entityCandidatesCount} entity candidate${result.entityCandidatesCount === 1 ? '' : 's'} for human review. Nothing was accepted or resolved.`,
        isError: false,
      })
      void load()
    } catch (reason) {
      setTranscriptReviewDraftStatus({ eventId: event.event_id, message: extractionFailureMessage(reason), isError: true })
    } finally {
      setTranscriptReviewDraftBusy(false)
    }
  }

  const cancelTranscriptAnalysis = async () => {
    if (!transcriptAnalysis || transcriptAnalysis.state !== 'running') return
    try {
      const transport = await ensureTranscriptRigaTransport()
      await transport.cancelRun(transcriptAnalysis.runId)
      setTranscriptAnalysis((current) => current?.runId === transcriptAnalysis.runId ? { ...current, state: 'cancelled' } : current)
    } catch (reason) {
      const message = extractionFailureMessage(reason)
      setTranscriptAnalysis((current) => current?.runId === transcriptAnalysis.runId ? { ...current, error: message } : current)
    }
  }

  const extractSelectedEvent = async () => {
    if (!selectedEvent) return
    setTranscriptEvent(selectedEvent)
  }
  const openEventById = async (eventId: string) => {
    try {
      const response = await fetch(`/api/v1/events/${encodeURIComponent(eventId)}`)
      if (response.ok) {
        const payload = await response.json() as { data?: { event?: NipEvent } & CanonicalEventDetail }
        if (payload.data?.event) {
          setSelectedEvent(payload.data.event)
          setCanonicalEventDetail({ title: payload.data.title ?? null, transcript: payload.data.transcript ?? null })
          setActiveView('overview')
          return
        }
      }
      const event = events.find((candidate) => candidate.event_id === eventId) ?? await narrativeApi.getEvent(eventId)
      setSelectedEvent(event)
      setCanonicalEventDetail(null)
      setActiveView('overview')
    } catch (reason) {
      setError(reason instanceof Error ? `Could not open source event ${eventId}: ${reason.message}` : `Could not open source event ${eventId}.`)
    }
  }
  const selectEvent = (event: NipEvent) => {
    setSelectedEvent(event)
    setCanonicalEventDetail(null)
  }
  const transcribeRetainedPodcastEvent = async (event: NipEvent) => {
    setEventTranscriptionMessage(null)
    try {
      const job = await narrativeApi.startPodcastTranscription({ sourceId: event.source_id, sourceNativeId: event.source_native_id, canonicalUrl: event.canonical_url })
      setJobs((current) => [job, ...current.filter((candidate) => candidate.job_id !== job.job_id)])
      setEventTranscriptionMessage(`Started local transcription job ${job.job_id}. The acquired feed excerpt is not itself a full episode transcript.`)
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason)
      setEventTranscriptionMessage(detail.includes('owned by fina-scraper')
        ? 'This podcast feed is processed by fina-scraper, so the canonical service will not fetch it again for local transcription. Return to Canonical evidence and choose Run scraper profile; transcript, claims and entities depend on that worker profile’s configured pipeline.'
        : `Local transcription could not start: ${detail}`)
    }
  }
  const selectedClaim = claims.find((claim) => claim.claim_id === selectedClaimId)
  const evidenceEvents = selectedClaim ? selectedClaim.evidence.map((evidence) => events.find((event) => event.event_id === evidence.event_id)).filter((event): event is NipEvent => Boolean(event)) : events
  const visibleReviewEvents = useMemo(() => events.filter((event) => matchesAllFilterWords(searchText(event.source_id, event.source_native_id, event.event_id, event.content_text), eventReviewFilter)), [events, eventReviewFilter])

  return <div className="narrative-page">
    <header className="narrative-hero"><div><div className="flex items-center gap-2"><span className="narrative-mark"><Sparkles size={16} /></span><p className="eyebrow">Local-first research workspace</p><span className={`narrative-chip ${unifiedRuntimeStatus === 'ready' ? '' : 'opacity-60'}`} data-testid="unified-runtime-badge" data-status={unifiedRuntimeStatus} role="status">{unifiedRuntimeStatus === 'ready' ? 'fina-scraper · unified runtime ready' : unifiedRuntimeStatus === 'checking' ? 'Checking fina-scraper runtime…' : 'fina-scraper runtime unavailable'}</span></div><h1 className="mt-2 text-2xl font-semibold text-main">Narrative Intelligence</h1><p className="mt-2 max-w-2xl text-sm text-muted">Trace retained observations into claims without losing the source, time, or derivation that makes them reviewable.</p>
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="as-of-picker">
      <label className="flex items-center gap-2 text-[11px] text-muted">as_of <input type="datetime-local" aria-label="Decision as_of" value={asOfDraft} onChange={(event) => setAsOfDraft(event.target.value)} data-testid="as-of-input" /></label>
      <Button variant="outline" size="sm" onClick={applyAsOf} data-testid="as-of-apply">Apply as_of</Button>
      <Button variant="ghost" size="sm" onClick={resetAsOf} data-testid="as-of-reset">Last scrape</Button>
      <span className="text-[10px] text-muted" data-testid="as-of-echo">Decision time {asOf ? formatDate(asOf) : 'not set — views are implicitly “now” until you pick one'} · every query passes it.</span>
    </div></div><div className="flex flex-col gap-2"><Button variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh</Button><Button variant="outline" size="sm" onClick={() => void refreshDue()} disabled={refreshing} title="Refresh due podcast feeds now, ignoring the six-hour window"><RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} /> Refresh due feeds</Button></div></header>
    {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
    <SetupChecklist health={health} provider={providerStatus} subscriptions={subscriptions} events={events} claims={claims} />
    <div className="narrative-content">
      <aside className="narrative-sidebar">
        <PanelCard title="Service health" subtitle="NIP ledger + fina-scraper sidecar · one row, not seven panels" collapsible defaultCollapsed bodyClassName="narrative-card-body">
          <dl className="narrative-provenance">
            <div><dt>DuckDB</dt><dd>{health ? `schema v${health.schema_version} · API v${health.api_version}` : 'not connected'}</dd></div>
            <div><dt>Ledger</dt><dd>{resourceStatus ? `${resourceStatus.event_count} events · ${resourceStatus.claim_count} claims · ${resourceStatus.graph_edge_count} edges` : 'checking…'}</dd></div>
            <div><dt>Scheduler</dt><dd>{resourceStatus ? `every ${resourceStatus.scheduler_interval_seconds / 3600}h · ${resourceStatus.scheduler_state}` : 'checking…'}</dd></div>
            <div><dt>fina-scraper</dt><dd>{scraperStatus ? `lake ${scraperStatus.lake.items} items · ${scraperStatus.lake.entities} entities · ${scraperStatus.lake.claims} claims · max ingested ${formatDate(scraperStatus.lake.max_ingested_at)}` : scraperError ?? 'checking…'}</dd></div>
            <div><dt>Extraction gate</dt><dd>{providerStatus ? `${providerStatus.model ?? 'no model'} · ${providerStatus.extraction_state.replace('_', ' ')}` : 'checking…'}</dd></div>
          </dl>
        </PanelCard>
        <PanelCard title="Views" bodyClassName="narrative-card-body" subtitle="One view, one question · deep-linkable" collapsible={false}>
          <nav className="narrative-nav" aria-label="Narrative workspace" data-testid="narrative-nav">
            <button type="button" className={activeView === 'overview' ? 'is-active' : ''} onClick={() => setActiveView('overview')} data-testid="nav-overview" title={`Canonical evidence: ${evidencePage?.records.length ?? 0}; discovered episodes: ${episodeTotal}; retained events: ${events.length}; narrative clusters: ${clusters.length}; transcription jobs: ${jobs.length}; cached media: ${mediaArtifacts.length}`}><FileText size={14} /> Events <span>{events.length}</span></button>
            <button type="button" className={activeView === 'radar' ? 'is-active' : ''} onClick={() => setActiveView('radar')} data-testid="nav-radar" title={`Hourly entity rows: ${radarHourlyCount}; weekly narrative signals: ${signalSnapshot?.signals.length ?? 0}`}><BarChart3 size={14} /> Radar <span>{radarHourlyCount}</span></button>
            <button type="button" className={activeView === 'timeline' ? 'is-active' : ''} onClick={() => setActiveView('timeline')} data-testid="nav-timeline"><Clock3 size={14} /> Timeline <span>{events.length}</span></button>
            <button type="button" className={activeView === 'graph' ? 'is-active' : ''} onClick={() => setActiveView('graph')} data-testid="nav-graph"><Network size={14} /> Graph <span>{resourceStatus?.graph_edge_count ?? 0}</span></button>
            <button type="button" className={activeView === 'entities' ? 'is-active' : ''} onClick={() => setActiveView('entities')} data-testid="nav-entities" title={`Canonical NIP entities: ${nipCanonicalEntityCount}; unresolved mentions: ${nipUnresolvedMentionCount}; scraper entity rows: ${scraperStatus?.lake.entities ?? 0}; NIP claims: ${claims.length}`}><Database size={14} /> Entities <span>{nipCanonicalEntityCount}</span></button>
            <button type="button" className={activeView === 'sources' ? 'is-active' : ''} onClick={() => setActiveView('sources')} data-testid="nav-sources" title={`Registered sources: ${sources.length}; worker profiles: ${workerProfileCount}`}><ListChecks size={14} /> Sources <span>{sources.length}</span></button>
            <button type="button" className={activeView === 'workers' || activeView === 'schedules' ? 'is-active' : ''} onClick={() => setActiveView('workers')} data-testid="nav-workers-schedules" title={`Defined workers: ${definedWorkerCount}; NIP subscriptions: ${subscriptions.length}; legacy schedule diagnostics: ${scraperStatus?.schedules.length ?? 0}`}><Database size={14} /> Workers &amp; schedules <span>{definedWorkerCount}</span></button>
            <button type="button" className={activeView === 'claims' ? 'is-active' : ''} onClick={() => setActiveView('claims')} data-testid="nav-claims"><ShieldCheck size={14} /> Claim Explorer <span>{claims.length}</span></button>
            <button type="button" className={activeView === 'themes' ? 'is-active' : ''} onClick={() => setActiveView('themes')} data-testid="nav-themes"><ShieldCheck size={14} /> ETF Themes <span>{mappings.length}</span></button>
            <button type="button" className={activeView === 'editorial' ? 'is-active' : ''} onClick={() => setActiveView('editorial')} data-testid="nav-editorial"><Sparkles size={14} /> Editorial <span>{editorialCandidates.length}</span></button>
            <button type="button" className={activeView === 'thesis' ? 'is-active' : ''} onClick={() => setActiveView('thesis')} data-testid="nav-thesis"><BookOpen size={14} /> Thesis <span>{theses.length}</span></button>
          </nav>
        </PanelCard>
        <PanelCard title="Watchlist" subtitle="Latest sentiment delta per mapped ticker · click opens Entities" collapsible={false} bodyClassName="narrative-card-body">
          {watchlist?.tickers.length ? <ul className="space-y-1">{watchlist.tickers.map((change) => <li key={change.ticker}><button type="button" className="flex w-full items-center gap-2 text-left text-[11px]" onClick={() => { setEntitiesInitial(change.ticker); setActiveView('entities') }} data-testid={`watchlist-${change.ticker}`}><strong className="text-main">{change.ticker}</strong><span className="text-muted">Δ sentiment {change.sentiment_delta === null ? '—' : change.sentiment_delta.toFixed(2)}</span><span className="text-muted">mentions {change.mentions_now} ({change.mention_delta >= 0 ? '+' : ''}{change.mention_delta})</span>{change.mention_delta > 0 && change.mentions_prev > 0 && change.mentions_now >= change.mentions_prev * 2 ? <span className="narrative-chip">burst</span> : null}</button></li>)}</ul> : <p className="text-[11px] text-muted">{watchlistError ?? 'No tickers on the watchlist yet — add an ETF mapping or wait for the sidecar.'}</p>}
        </PanelCard>
        <PanelCard title="Jobs" subtitle="Active work, one line each" collapsible={false} bodyClassName="narrative-card-body">
          {jobs.filter((job) => jobIsActive(job)).length ? <ul className="space-y-1">{jobs.filter((job) => jobIsActive(job)).map((job) => <li key={job.job_id} className="text-[11px] text-main">{job.title ?? job.source_native_id ?? job.job_id} · {job.state} — {job.step}</li>)}</ul> : <p className="text-[11px] text-muted">No active transcription jobs.</p>}
          <p className="mt-2 text-[10px] text-muted">Latest scrape: {scraperStatus?.last_run ? `${String((scraperStatus.last_run as Record<string, unknown>).run_id ?? '')} · finished ${formatDate(String((scraperStatus.last_run as Record<string, unknown>).finished_at ?? '') || null)}` : scraperError ?? 'no run recorded yet'}</p>
        </PanelCard>
        <details className="narrative-provider-disclosure">
          <summary className="text-xs font-semibold text-main">Provider</summary>
          {providerStatus?.provider_id !== 'direct-local' ? <ProviderStatusPanel status={providerStatus} busy={providerBusy} onGrant={grantProviderConsent} onRevoke={revokeProviderConsent} /> : null}
          <DirectLocalSettingsPanel status={providerStatus} />
        </details>
        {providerMessage ? <p className={providerMessageIsError ? 'narrative-sidebar-note text-amber-700' : 'narrative-sidebar-note'} role={providerMessageIsError ? 'alert' : 'status'}>{providerMessage}</p> : null}
        <div className="narrative-sidebar-note"><ShieldCheck size={14} /><span>Raw events remain immutable. Derived claims always link back to evidence.</span></div>
      </aside>
      <main className="narrative-main">
        {derivedMessage ? <div className={`narrative-notice ${derivedBusy ? 'narrative-notice-info' : 'narrative-notice-success'}`} role="status" data-testid="derived-refresh"><RefreshCw size={15} className={derivedBusy ? 'animate-spin' : ''} /><div className="min-w-0 flex-1"><strong>{derivedBusy ? 'Updating derived views' : 'Derived views updated'}</strong><p>{derivedMessage}</p></div>{derivedBusy ? null : <Button variant="ghost" size="sm" onClick={() => setDerivedMessage(null)}>Dismiss</Button>}</div> : null}
        {activeView === 'overview' ? <NarrativeWorkflowGuide onOpen={setActiveView} /> : null}
        <div className="narrative-tabs" role="tablist" aria-label="Narrative views">
          <button type="button" role="tab" aria-selected={activeView === 'overview'} className={activeView === 'overview' ? 'is-active' : ''} onClick={() => setActiveView('overview')} data-testid="tab-overview">Events</button>
          <button type="button" role="tab" aria-selected={activeView === 'radar'} className={activeView === 'radar' ? 'is-active' : ''} onClick={() => setActiveView('radar')} data-testid="tab-radar">Radar</button>
          <button type="button" role="tab" aria-selected={activeView === 'timeline'} className={activeView === 'timeline' ? 'is-active' : ''} onClick={() => setActiveView('timeline')} data-testid="tab-timeline">Timeline</button>
          <button type="button" role="tab" aria-selected={activeView === 'graph'} className={activeView === 'graph' ? 'is-active' : ''} onClick={() => setActiveView('graph')} data-testid="tab-graph">Graph</button>
          <button type="button" role="tab" aria-selected={activeView === 'entities'} className={activeView === 'entities' ? 'is-active' : ''} onClick={() => setActiveView('entities')} data-testid="tab-entities">Entities</button>
          <button type="button" role="tab" aria-selected={activeView === 'sources'} className={activeView === 'sources' ? 'is-active' : ''} onClick={() => setActiveView('sources')} data-testid="tab-sources">Sources</button>
          <button type="button" role="tab" aria-selected={activeView === 'workers' || activeView === 'schedules'} className={activeView === 'workers' || activeView === 'schedules' ? 'is-active' : ''} onClick={() => setActiveView('workers')} data-testid="tab-workers-schedules">Workers &amp; schedules</button>
          <button type="button" role="tab" aria-selected={activeView === 'features'} className={activeView === 'features' ? 'is-active' : ''} onClick={() => setActiveView('features')} data-testid="tab-narrative-features">Feature builder</button>
          <button type="button" role="tab" aria-selected={activeView === 'feature-sets'} className={activeView === 'feature-sets' ? 'is-active' : ''} onClick={() => setActiveView('feature-sets')} data-testid="tab-feature-sets">Feature sets</button>
          <button type="button" role="tab" aria-selected={activeView === 'claims'} className={activeView === 'claims' ? 'is-active' : ''} onClick={() => setActiveView('claims')} data-testid="tab-claims">Claim Explorer</button>
          <button type="button" role="tab" aria-selected={activeView === 'themes'} className={activeView === 'themes' ? 'is-active' : ''} onClick={() => setActiveView('themes')} data-testid="tab-themes">ETF Themes</button>
          <button type="button" role="tab" aria-selected={activeView === 'editorial'} className={activeView === 'editorial' ? 'is-active' : ''} onClick={() => setActiveView('editorial')} data-testid="tab-editorial">Editorial</button>
          <button type="button" role="tab" aria-selected={activeView === 'thesis'} className={activeView === 'thesis' ? 'is-active' : ''} onClick={() => setActiveView('thesis')} data-testid="tab-thesis">Thesis</button>
        </div>
        {['graph', 'entities', 'sources', 'workers', 'schedules'].includes(activeView) ? <label className="narrative-unified-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Search current view" placeholder="Search records (all words)…" value={viewSearch} onChange={(event) => setViewSearch(event.target.value)} data-testid="narrative-view-search" /><span>Every word must match</span></label> : null}
        {activeView === 'feature-sets' ? <NarrativeFeatureSets /> : null}
        {activeView === 'features' ? <NarrativeFeatureBuilder /> : activeView === 'workers' || activeView === 'schedules' ? <div className="space-y-4" data-testid="workers-schedules-view"><div className="narrative-subtabs" role="tablist" aria-label="Workers and schedules sections">{([['workers', `Workers · ${definedWorkerCount}`], ['schedules', `NIP schedules & acquisition · ${subscriptions.length}`], ['diagnostics', `Legacy diagnostics · ${scraperStatus?.schedules.length ?? 0}`]] as const).map(([tab, label]) => <button type="button" role="tab" aria-selected={workerScheduleTab === tab} className={workerScheduleTab === tab ? 'is-active' : ''} onClick={() => setWorkerScheduleTab(tab)} key={tab} data-testid={`workers-schedules-tab-${tab}`} title={tab === 'workers' ? `${definedWorkerCount} defined workers` : tab === 'schedules' ? `${subscriptions.length} NIP subscriptions across ${sources.length} registered sources` : `${scraperStatus?.schedules.length ?? 0} legacy scraper schedule records`}>{label}</button>)}</div>{workerScheduleTab === 'workers' ? <UnifiedWorkersView siteInventory={scraperStatus?.site_inventory ?? []} onOpenEvent={(eventId) => void openEventById(eventId)} onWorkerCountChange={handleWorkerCountChange} filter={viewSearch} /> : workerScheduleTab === 'schedules' ? <SchedulesView status={scraperStatus} sidecarError={scraperError} resource={resourceStatus} subscriptions={subscriptions} sources={sources} section="schedules" filter={viewSearch} /> : <SchedulesView status={scraperStatus} sidecarError={scraperError} resource={resourceStatus} subscriptions={subscriptions} sources={sources} section="diagnostics" filter={viewSearch} />}</div> : activeView === 'graph' ? <PanelCard title="Narrative Graph" subtitle={`Versioned derived projection · ${graph?.nodes.length ?? 0} nodes · ${graph?.edges.length ?? 0} evidence edges · ${claims.length} claims · ${clusters.length} clusters`} bodyClassName="narrative-card-body" collapsible={false} actions={<><Button variant="outline" size="sm" disabled={rebuildingClusters} onClick={() => void rebuildClusters()}><Sparkles size={13} /> {rebuildingClusters ? 'Rebuilding clusters…' : 'Rebuild clusters'}</Button><Button variant="outline" size="sm" onClick={() => void rebuildGraph()}><Network size={13} /> Rebuild graph</Button></>}><GraphExplorer graph={graph} events={events} filter={viewSearch} onOpenEvent={(eventId) => void openEventById(eventId)} onBackToEvents={() => setActiveView('overview')} />{clusterMessage ? <p className="mt-2 text-[10px] text-muted" role="status">{clusterMessage}</p> : null}</PanelCard> : activeView === 'themes' ? <PanelCard title="ETF Themes" bodyClassName="narrative-card-body" subtitle="Manual, dated research mappings · not investment recommendations" collapsible={false}><div className="space-y-3"><EtfMappingForm events={events} onSaved={load} />{mappings.length ? mappings.map((mapping) => <article className="evidence-card" key={mapping.mapping_id}><div className="flex items-center justify-between gap-2"><strong className="text-sm text-main">{mapping.ticker}</strong><span className="narrative-chip">v{mapping.version} · {mapping.review_status}</span></div><p className="mt-1 text-xs text-main">{mapping.rationale}</p><p className="mt-2 text-[10px] text-muted">Narrative {mapping.narrative_id} · effective {formatDate(mapping.effective_from)} · known {formatDate(mapping.known_at)}</p><div className="mt-2 flex flex-wrap gap-1"><span className="narrative-chip">Ticker: {mapping.ticker_status}</span><span className="narrative-chip">Market data: {mapping.market_data_coverage}</span><span className="narrative-chip">Validity: {mapping.mapping_validity}</span></div><p className="mt-2 text-[10px] text-amber-700">Backtest state: no narrative features ingested for this mapping yet — run export_symbol_features → ingest_narrative_features first (via the agent), then run the A/B ablation. The Thesis tab shows the Run A vs B delta once it is recorded; until then there is no backtest to show, and this tab does not pretend otherwise.</p></article>) : <div className="narrative-empty"><ShieldCheck size={22} /><p>No manual ETF mappings yet.</p><span>Mappings are manual by design: choose a ticker, a dated rationale and the source event, then save. Nothing is inferred from market data. Backtest state for a mapping is: no features → ingest narrative features first; features ingested, no backtest → run the ablation; backtest done → the Thesis tab shows the A-vs-B delta.</span></div>}</div></PanelCard> : activeView === 'editorial' ? <PanelCard title="Editorial Planning" bodyClassName="narrative-card-body" subtitle="Ranked topic candidates for human review · no finished content or CTR prediction" collapsible={false}><div className="space-y-3">{editorialCandidates.length ? editorialCandidates.map((candidate) => <article className="evidence-card" key={candidate.candidate_id}><div className="flex items-center justify-between gap-2"><strong className="text-sm text-main">#{candidate.rank} · {candidate.title_angle}</strong><span className="narrative-chip">{candidate.review_status}</span></div><p className="mt-2 text-[10px] text-muted">Run {candidate.derivation_run_id} · {candidate.evidence_event_ids.length} evidence events</p><div className="mt-2 flex flex-wrap gap-1">{Object.entries(candidate.component_values).map(([key, value]) => <span className="narrative-chip" key={key}>{key}: {value}</span>)}</div>{candidate.review_reason ? <p className="mt-2 text-xs text-main">Review: {candidate.review_reason} · {candidate.reviewer}</p> : <p className="mt-2 text-[10px] text-amber-700">Awaiting human review. Novelty and CTR components are not available.</p>}{candidate.review_status === 'unreviewed' ? <div className="mt-3 flex gap-2"><Button size="sm" variant="outline" onClick={async () => { const reason = window.prompt('Review reason', 'Needs additional source review.') || 'Needs additional source review.'; await narrativeApi.reviewEditorialCandidate({ candidateId: candidate.candidate_id, status: 'deferred', reason, reviewer: 'local-editor', reviewedAt: new Date().toISOString() }); await load() }}>Defer for review</Button><Button size="sm" onClick={async () => { await narrativeApi.reviewEditorialCandidate({ candidateId: candidate.candidate_id, status: 'relevant', reason: 'Relevant for editorial review.', reviewer: 'local-editor', reviewedAt: new Date().toISOString() }); await load() }}>Mark relevant</Button></div> : null}<div className="mt-2"><Button size="sm" variant="outline" onClick={() => { setTriageTickersInitial(watchlistTickers.join(', ')); setActiveView('thesis') }} data-testid={`editorial-open-triage-${candidate.candidate_id}`}>Open triage</Button></div></article>) : <div className="narrative-empty"><Sparkles size={22} /><p>No editorial candidates yet.</p><span>A derivation run composes candidates from committed claims and narrative clusters; there is no automatic generator. Extract claims from a retained transcript first, then write a candidate run. This is a review queue, not finished content.</span></div>}</div></PanelCard> : activeView === 'claims' ? <PanelCard title="Claim Explorer" subtitle="Every interpretation stays connected to the source event" collapsible={false} bodyClassName="overflow-auto" actions={<Button variant="outline" size="sm" onClick={() => void reloadAll()} disabled={loading}><RefreshCw size={12} className={loading ? 'animate-spin' : ''} /> Refresh claims</Button>}><p className="mb-3 text-[10px] text-muted">Fast-glance (tier0) claims are lexical cues, not entity extraction or model verification. Graph and narrative clusters require a rebuild; Radar and Entities read the fina-scraper entity lake; theses are created only after a separate review/gating workflow.</p><ClaimExplorer claims={claims} events={evidenceEvents} selectedClaimId={selectedClaimId} onSelectClaim={(claim) => setSelectedClaimId(claim.claim_id)} onBack={() => setActiveView('overview')} onOpenEvent={(eventId) => void openEventById(eventId)} onOpenVideoEpisode={onOpenVideoEpisode} asOf={asOf} onClaimsChanged={reloadAll} /></PanelCard> : activeView === 'radar' ? <RadarView asOf={asOf} signals={signalSnapshot?.signals ?? []} signalWeek={signalSnapshot ? `${formatDate(signalSnapshot.current_week_start)} – ${formatDate(signalSnapshot.current_week_end)}` : null} onRowsCountChange={handleRadarRowsCountChange} onOpenEntity={(entity) => { setEntitiesInitial(entity); setActiveView('entities') }} /> : activeView === 'timeline' ? <TimelineView events={events} claims={claims} asOf={asOf} onOpenEvent={(event) => selectEvent(event)} /> : activeView === 'sources' ? <SourcesView sources={sources} subscriptions={subscriptions} events={events} scraperSchedules={scraperStatus?.schedules ?? []} siteInventory={scraperStatus?.site_inventory ?? []} scraperInventoryKnown={scraperStatus?.site_inventory !== undefined} storage={scraperStatus?.storage ?? null} searchFilter={viewSearch} onChanged={reloadAll} onCountsChange={handleSourceCountsChange} /> : activeView === 'entities' ? <EntitiesView asOf={asOf} initialEntity={entitiesInitial} filter={viewSearch} onNipEntityCountsChange={handleNipEntityCountsChange} /> : activeView === 'thesis' ? <ThesisView theses={theses} claims={claims} events={events} graph={graph} asOf={asOf} initialTriageTickers={triageTickersInitial} onChanged={load} onSendToVideo={(thesis, transcript) => { if (transcript && onOpenThesisVideo) onOpenThesisVideo(thesis.thesis_id, transcript.transcript_id) }} /> : <div className="space-y-4" data-testid="event-review-workspace">
          <div className="narrative-review-shell">
            <div className="narrative-review-toolbar">
              <div className="narrative-review-tabs" role="tablist" aria-label="Event Review sections">
                {([
                  ['evidence', 'Canonical evidence', evidencePage?.records.length ?? 0],
                  ['episodes', 'Discovered episodes', episodeTotal],
                  ['events', 'Retained events', events.length],
                  ['clusters', 'Narrative clusters', clusters.length],
                  ['transcription', 'Transcription activity', jobs.length],
                  ['media', 'Cached media', mediaArtifacts.length],
                ] as const).map(([tab, label, count]) => <button type="button" role="tab" aria-selected={eventReviewTab === tab} className={eventReviewTab === tab ? 'is-active' : ''} onClick={() => setEventReviewTab(tab)} key={tab} data-testid={`event-review-tab-${tab}`} title={`${label}: ${count} records`}><span>{label}</span><span className="narrative-review-tab-count">{count.toLocaleString()}</span></button>)}
              </div>
              <label className="narrative-review-search"><Search size={14} className="text-muted" /><span className="sr-only">Search the active Event Review tab</span><input type="search" aria-label="Search active Event Review tab" placeholder="Filter active tab · all words" value={eventReviewFilter} onChange={(event) => setEventReviewFilter(event.target.value)} data-testid="event-review-filter" /></label>
            </div>
            <p className="narrative-review-hint">Showing records containing every word in the filter. Search covers IDs, titles, source names, URLs, and retained text where available.</p>
            {eventReviewTab === 'evidence' ? <EvidencePanel page={evidencePage} loading={evidenceLoading} error={evidenceError} onRetry={() => void loadEvidence()} onOpenNipEvent={(event) => selectEvent(event)} onRunScraperProfile={(siteId) => void runScraperProfile(siteId)} busySiteId={scraperProfileBusy} profileMessage={scraperProfileMessage} filter={eventReviewFilter} /> : null}
            {eventReviewTab === 'episodes' ? <EpisodePanel subscriptions={subscriptions} episodes={episodes} total={episodeTotal} loading={episodesLoading} hasMore={episodeNextOffset !== null} filters={episodeFilters} onFiltersChange={setEpisodeFilters} onLoadMore={loadMoreEpisodes} busyKey={transcribingKey} message={transcribeMessage} messageIsError={transcribeError} onTranscribe={transcribeEpisode} transcriptionAvailable={capabilities?.features?.local_audio_transcription ?? false} jobs={jobs} asrStatus={asrStatus} mediaBase={mediaBase} asrBusy={asrPreparing} asrMessage={asrMessage} onPrepareWorkspace={() => void prepareComfyWorkspace()} onRefreshAsr={() => void loadAsrStatus()} reviewFilter={eventReviewFilter} selectedEpisodeKey={selectedNotebookEpisodeKey} onSelectEpisode={(episode) => void selectEpisodeForNotebook(episode)} onOpenTranscript={(episode) => void openRetainedTranscript({ sourceId: episode.source_id, sourceNativeId: episode.source_native_id, canonicalUrl: episode.canonical_url })} onOpenJobEvent={(job) => void openRetainedTranscript({ sourceId: job.source_id, sourceNativeId: job.source_native_id, canonicalUrl: job.canonical_url })} onCancelJob={(job) => void cancelTranscription(job)} onRetryDownload={(job) => void retryTranscriptionDownload(job)} /> : null}
            {eventReviewTab === 'events' ? <>
              <PanelCard title="Retained events" subtitle={`${visibleReviewEvents.length} of ${events.length} events in the current page · origins for transcripts and graph edges`} collapsible={false} bodyClassName="overflow-auto">
                <div className="narrative-event-list">{loading ? <div className="narrative-empty"><RefreshCw size={20} className="animate-spin" /><p>Loading the local event ledger…</p></div> : visibleReviewEvents.length ? visibleReviewEvents.map((event) => <EventRow key={event.event_id} event={event} onOpen={() => selectEvent(event)} />) : <div className="narrative-empty"><WifiOff size={22} /><p>No retained events match this filter.</p><span>Clear the all-words filter or try another event search.</span></div>}</div>
              </PanelCard>
            </> : null}
            {eventReviewTab === 'clusters' ? <PanelCard title="Narrative clusters" bodyClassName="narrative-card-body" subtitle="Versioned derived projection · not an investment score" collapsible={false}>{clusters.length ? <div className="grid gap-2 sm:grid-cols-2">{clusters.filter((cluster) => matchesAllFilterWords(searchText(cluster.label, cluster.algorithm_version, cluster.derivation_run_id, cluster.member_count), eventReviewFilter)).map((cluster) => <div className="evidence-card" key={`${cluster.derivation_run_id}-${cluster.cluster_id}`}><div className="flex items-center justify-between gap-2"><strong className="text-xs text-main">{cluster.label}</strong><span className="narrative-chip">{cluster.member_count} events</span></div><p className="mt-1 text-[10px] text-muted">{cluster.algorithm_version} · {cluster.derivation_run_id}</p></div>)}</div> : <div className="narrative-empty"><Network size={20} /><p>No narrative clusters yet.</p><span>Rebuild clusters after retained events exist.</span></div>}</PanelCard> : null}
            {eventReviewTab === 'transcription' ? <PanelCard title="Transcription activity" bodyClassName="narrative-card-body" subtitle="Every local run, its cached audio, warnings and the exact step that failed" collapsible={false} actions={<Button variant="outline" size="sm" onClick={() => void loadJobs()}><RefreshCw size={12} /> Refresh</Button>}><TranscriptionActivity jobs={jobs.filter((job) => matchesAllFilterWords(searchText(job.job_id, job.title, job.source_id, job.source_native_id, job.state, job.step), eventReviewFilter))} mediaBase={mediaBase} onCancel={(job) => void cancelTranscription(job)} onOpenEvent={(job) => void openRetainedTranscript({ sourceId: job.source_id, sourceNativeId: job.source_native_id, canonicalUrl: job.canonical_url })} onRetryDownload={(job) => void retryTranscriptionDownload(job)} /></PanelCard> : null}
            {eventReviewTab === 'media' ? <PanelCard title="Cached media" bodyClassName="narrative-card-body" subtitle="Local audio/video artifacts · replayed from the NIP cache, nothing leaves this device" collapsible={false}><CachedMediaPanel artifacts={mediaArtifacts} mediaBase={mediaBase} loading={mediaLoading} message={mediaMessage} onRefresh={() => void loadMedia()} onDelete={(artifact) => void deleteMedia(artifact)} /></PanelCard> : null}
          </div>
{selectedEvent ? <div className="event-detail-popup" role="dialog" aria-modal="false" aria-label="Event detail" data-testid="event-details" data-event-id={selectedEvent.event_id} onPointerDown={startEventDetailDrag} style={{ left: eventDetailFrame.left, top: eventDetailFrame.top, width: eventDetailFrame.width, height: eventDetailFrame.height }}><PanelCard className="h-full" title="Event detail" subtitle="Immutable source observation · drag the header · resize from the lower-right corner" collapsible={false} bodyClassName="event-detail-popup-body" actions={<>{sources.find((source) => source.source_id === selectedEvent.source_id)?.kind === 'podcast' ? <Button variant="outline" size="sm" onClick={() => void transcribeRetainedPodcastEvent(selectedEvent)}><Sparkles size={12} /> Transcribe podcast locally</Button> : null}<Button variant="outline" size="sm" aria-expanded={Boolean(transcriptEvent)} aria-controls="retained-transcript-panel" onClick={() => void extractSelectedEvent()} disabled={extracting}>{extracting ? 'Opening analysis…' : 'Analyze retained transcript with RIGA'}</Button><Button variant="ghost" size="sm" onClick={() => setSelectedEvent(null)}>Close</Button></>}><div className="event-detail">{eventTranscriptionMessage ? <p className="text-[10px] text-muted" role="status" data-testid="event-transcription-status">{eventTranscriptionMessage}</p> : null}<p className="narrative-extraction-hint">Feed acquisition stores the source item or excerpt. A full podcast transcript is a separate local transcription job; transcript text does not appear just because a claim was created.</p>{extracting ? <p className="narrative-extraction-hint" role="status" data-testid="extraction-waiting">Opening transcript-only RIGA analysis — {extractElapsed}s elapsed.</p> : null}{providerMessage ? <div className={`narrative-notice ${providerMessageIsError ? 'narrative-notice-error' : 'narrative-notice-success'}`} role={providerMessageIsError ? 'alert' : 'status'} data-testid="extraction-status"><div className="min-w-0 flex-1">{providerMessage}</div></div> : null}<div className="event-detail-banner"><CheckCircle2 size={16} /><span>Source-linked record · content hash <code>{formatContentHashPreview(selectedEvent.content_hash, 18)}…</code></span></div><h2 className="mt-3 text-base font-semibold text-main">{canonicalEventDetail?.title || selectedEvent.source_native_id || selectedEvent.event_id}</h2><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-main">{readableEventText(selectedEvent.content_text)}</p><div className="mt-3 evidence-card" data-testid="event-transcript"><div data-testid="event-transcript-state" data-state={canonicalEventDetail?.transcript ? 'native' : 'missing'}>{canonicalEventDetail?.transcript ? 'Native transcript retained' : 'No native transcript stored'}</div><p className="mt-1 whitespace-pre-wrap text-xs text-main" data-testid="event-transcript-content">{canonicalEventDetail?.transcript?.transcript_text || 'No retained native transcript.'}</p>{canonicalEventDetail?.transcript ? <p className="mt-2 text-[10px] text-muted" data-testid="event-transcript-provenance">{canonicalEventDetail.transcript.method} · {canonicalEventDetail.transcript.language || 'language not recorded'} · SHA-256 {canonicalEventDetail.transcript.content_hash} · retained {formatDate(canonicalEventDetail.transcript.transcribed_at)}</p> : null}</div><dl className="narrative-provenance mt-4"><div><dt>Source</dt><dd><a href={selectedEvent.canonical_url || undefined} data-testid="event-source-link">{selectedEvent.source_id}</a></dd></div><div><dt>Canonical event ID</dt><dd><code data-testid="canonical-event-id" className="select-all break-all" title="Select and copy this ID into Video Workspace">{selectedEvent.event_id}</code></dd></div><div><dt>Published</dt><dd>{formatDate(selectedEvent.times.published_at)}</dd></div><div><dt>Captured</dt><dd>{formatDate(selectedEvent.times.captured_at)}</dd></div><div><dt>Ingested</dt><dd>{formatDate(selectedEvent.times.ingested_at)}</dd></div></dl></div>{transcriptEvent && transcriptEvent.event_id === selectedEvent.event_id ? <TranscriptDialog embedded event={transcriptEvent} busy={transcriptAnalysisBusy} lookupBusy={transcriptSessionLookupBusy} status={providerMessage} statusIsError={providerMessageIsError} extractionAvailable onClose={() => setTranscriptEvent(null)} onExtract={() => void extractClaims(transcriptEvent)} onOpenInList={() => { selectEvent(transcriptEvent); setTranscriptEvent(null); setActiveView('overview') }} analysis={transcriptAnalysis?.eventId === transcriptEvent.event_id ? transcriptAnalysis : null} linkedSessions={linkedTranscriptSessions} provider={transcriptRigaProvider} onOpenRun={rigaOpenSession} onCancelRun={() => void cancelTranscriptAnalysis()} reviewDraftBusy={transcriptReviewDraftBusy} reviewDraftAvailable={providerStatus?.extraction_state === 'available'} reviewDraftStatus={transcriptReviewDraftStatus?.eventId === transcriptEvent.event_id ? transcriptReviewDraftStatus : null} reviewDraftResult={transcriptReviewDraftResult?.eventId === transcriptEvent.event_id ? transcriptReviewDraftResult : null} onCreateReviewDrafts={() => void extractNipReviewDrafts(transcriptEvent)} onOpenClaims={() => { setActiveView('claims'); setTranscriptEvent(null) }} onOpenEntities={() => { setActiveView('entities'); setTranscriptEvent(null) }} /> : null}</PanelCard><Button size="sm" variant="outline" data-testid="event-back-to-feature-builder" onClick={() => { setSelectedEvent(null); setCanonicalEventDetail(null); setActiveView('workers') }}>Back to feature builder</Button></div> : null}</div>}
      </main>
    </div>

    {confirmDialog}
  </div>
}
