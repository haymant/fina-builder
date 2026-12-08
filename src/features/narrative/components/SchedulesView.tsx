import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import { narrativeApi } from '../api'
import { BUNDLED_SITE_INVENTORY } from '../bundledSiteInventory'
import { matchesAllFilterWords, searchText } from '../filtering'
import type { ScraperSiteInventory, ScraperStatus } from '../scraperTypes'
import type { NipAcquisitionJob, NipPodcastSubscription, NipResourceStatus, NipSource } from '../types'

function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function derivedNipPath(lakeDir: string | undefined): string {
  if (!lakeDir) return 'Not reported'
  const separator = lakeDir.includes('\\') && !lakeDir.includes('/') ? '\\' : '/'
  return `${lakeDir.replace(/[\\/]+$/, '')}${separator}_nip`
}

function canonicalFeedUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase()
}

function runSummary(run: NonNullable<import('../scraperTypes').ScraperSchedule['last_run']>): string {
  const summary = run.summary as Record<string, unknown> | null
  const counts = summary ? Object.entries(summary).map(([key, value]) => `${key} ${String(value)}`).join(' · ') : ''
  return `${run.status} · started ${formatDate(run.started_at)} · finished ${formatDate(run.finished_at)}${counts ? ` · ${counts}` : ''}${run.error ? ` · error: ${run.error}` : ''}`
}

function BudgetBar({ label, used, budget, testId }: { label: string; used: number; budget: number; testId: string }) {
  const pct = budget > 0 ? Math.min(100, Math.round((used / budget) * 100)) : 0
  return <div data-testid={testId}>
    <div className="flex items-center justify-between gap-2 text-[11px]"><span className="text-main">{label}</span><strong className="text-main">{used}/{budget}</strong></div>
    <div className="mt-1 h-2 overflow-hidden rounded" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={budget} aria-label={label} style={{ background: 'color-mix(in srgb, var(--theme-muted) 18%, transparent)' }}>
      <div className="h-full rounded" style={{ width: `${pct}%`, background: 'var(--theme-primary)' }} />
    </div>
  </div>
}

export function SchedulesView({
  status,
  sidecarError,
  resource,
  subscriptions,
  sources,
  section = 'all',
  filter = '',
}: {
  status: ScraperStatus | null
  sidecarError: string | null
  resource: NipResourceStatus | null
  subscriptions: NipPodcastSubscription[]
  sources: NipSource[]
  section?: 'all' | 'schedules' | 'diagnostics'
  filter?: string
}) {
  const schedules = status?.schedules ?? []
  const storage = status?.storage
  const inventoryBySiteId = new Map(BUNDLED_SITE_INVENTORY.map((profile) => [profile.site_id, profile]))
  for (const profile of status?.site_inventory ?? []) inventoryBySiteId.set(profile.site_id, profile)
  const siteInventory: ScraperSiteInventory[] = [...inventoryBySiteId.values()]
  const sourceById = new Map(sources.map((source) => [source.source_id, source]))
  const [jobs, setJobs] = useState<NipAcquisitionJob[]>([])
  const [acquisitionError, setAcquisitionError] = useState<string | null>(null)
  const [acquisitionNotice, setAcquisitionNotice] = useState<string | null>(null)
  const [loadingAcquisitions, setLoadingAcquisitions] = useState(false)
  const [busySource, setBusySource] = useState<string | null>(null)
  const [showRemovedSubscriptions, setShowRemovedSubscriptions] = useState(false)
  const fetchAcquisitions = useCallback(() => narrativeApi.listAcquisitionJobs(undefined, 25), [])
  const refreshAcquisitions = useCallback(async (showIndicator = true) => {
    if (showIndicator) {
      setLoadingAcquisitions(true)
      setAcquisitionError(null)
    }
    try {
      const nextJobs = await fetchAcquisitions()
      setAcquisitionError(null)
      setJobs(nextJobs)
    } catch (reason) {
      setAcquisitionError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (showIndicator) setLoadingAcquisitions(false)
    }
  }, [fetchAcquisitions])
  useEffect(() => {
    let cancelled = false
    void fetchAcquisitions().then((nextJobs) => {
      if (cancelled) return
      setAcquisitionError(null)
      setJobs(nextJobs)
    }).catch((reason: unknown) => {
      if (!cancelled) setAcquisitionError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => { cancelled = true }
  }, [fetchAcquisitions])
  useEffect(() => {
    if (!jobs.some((job) => job.state === 'queued' || job.state === 'running')) return
    const timer = window.setInterval(() => void refreshAcquisitions(false), 2500)
    return () => window.clearInterval(timer)
  }, [jobs, refreshAcquisitions])
  const podcastSources = sources.filter((source) => source.kind === 'podcast')
  const matchingProfileFor = (source: NipSource) => {
    if (!source.locator) return undefined
    const locator = canonicalFeedUrl(source.locator)
    const matchingSources = sources.filter((candidate) => candidate.kind === 'podcast' && candidate.state === 'active' && candidate.rights_status === 'approved' && candidate.locator && canonicalFeedUrl(candidate.locator) === locator)
    if (matchingSources.length !== 1) return undefined
    const matches = siteInventory.filter((profile) => profile.enabled && profile.kind === 'podcast' && profile.feed_url && canonicalFeedUrl(profile.feed_url) === locator)
    return matches.length === 1 ? matches[0] : undefined
  }
  const ineligibleReason = (source: NipSource): string | null => {
    if (source.state !== 'active') return `Source is ${source.state}; resume it in Sources first.`
    if (source.rights_status !== 'approved') return `Rights are ${source.rights_status}; approve the source in Sources first.`
    if (!source.locator) return 'Feed URL is missing; edit the source in Sources first.'
    if (!matchingProfileFor(source)) return 'No unique enabled podcast profile matches this feed URL; check the profile is enabled and its feed URL matches this source.'
    return null
  }
  const visibleSubscriptions = subscriptions.filter((subscription) =>
    (showRemovedSubscriptions || subscription.state !== 'removed') && matchesAllFilterWords(searchText(
      subscription.show_name, subscription.source_id, subscription.feed_url, subscription.state,
      subscription.last_error_code, subscription.consecutive_failures, subscription.last_checked_at, subscription.next_poll_at,
      sourceById.get(subscription.source_id)?.state, sourceById.get(subscription.source_id)?.poll_interval_minutes,
    ), filter))
  const visiblePodcastSources = podcastSources.filter((source) => matchesAllFilterWords(searchText(source.display_name, source.source_id, source.locator, source.state, source.rights_status, source.poll_interval_minutes, matchingProfileFor(source)?.site_id, ineligibleReason(source)), filter))
  const visibleJobs = jobs.filter((job) => matchesAllFilterWords(searchText(JSON.stringify(job), sourceById.get(job.source_id)?.display_name), filter))
  const visibleSchedules = schedules.filter((schedule) => matchesAllFilterWords(searchText(
    schedule.site_id, schedule.enabled, schedule.poll_interval_min, schedule.next_run, schedule.llm_daily_budget,
    schedule.thesis_daily_budget, schedule.last_run?.run_id, schedule.last_run?.status, schedule.last_run?.started_at,
    schedule.last_run?.finished_at, JSON.stringify(schedule.last_run?.summary), schedule.last_run?.error,
  ), filter))
  const removedSubscriptionCount = subscriptions.filter((subscription) => subscription.state === 'removed').length
  const runNow = async (source: NipSource) => {
    setBusySource(source.source_id)
    setAcquisitionError(null)
    setAcquisitionNotice(null)
    try {
      const submission = await narrativeApi.triggerNipAcquisition(source.source_id)
      setAcquisitionNotice(`Submitted NIP acquisition job ${submission.job_id} for ${source.display_name}.`)
      await refreshAcquisitions()
    } catch (reason) {
      setAcquisitionError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusySource(null)
    }
  }
  const storageUnavailable = !storage
    ? sidecarError ? 'Unavailable — compatibility sidecar did not respond.' : status ? 'Not reported by this legacy status response.' : 'Waiting for compatibility status…'
    : null

  return <div className="space-y-3" data-testid="schedules-view">
    {section !== 'diagnostics' ? <>
    <PanelCard title="NIP podcast subscriptions" subtitle="NIP owns source identity, lifecycle, and polling intent; subscription state below is read directly from NIP" collapsible={false} bodyClassName="narrative-card-body">
      <p className="text-[11px] text-muted">NIP owns the schedule intent and acquisition record. Manual runs require an active podcast source, approved rights, and one enabled podcast profile with the same canonical feed URL.</p>
      {resource ? <p className="mt-2 text-[10px] text-muted" data-testid="nip-scheduler-status">NIP scheduler: every {resource.scheduler_interval_seconds / 3600}h · {resource.scheduler_state}</p> : <p className="mt-2 text-[10px] text-muted" data-testid="nip-scheduler-status">NIP scheduler status unavailable.</p>}
      {removedSubscriptionCount ? <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] text-muted">{removedSubscriptionCount} removed subscription{removedSubscriptionCount === 1 ? '' : 's'} retained for audit, not scheduled for polling.</p><Button size="sm" variant="ghost" onClick={() => setShowRemovedSubscriptions((shown) => !shown)} data-testid="toggle-removed-subscriptions">{showRemovedSubscriptions ? 'Hide removed subscriptions' : 'Show removed subscriptions'}</Button></div> : null}
      {visibleSubscriptions.length ? <div className="mt-3 overflow-x-auto">
        <table className="narrative-table" data-testid="nip-subscriptions-table">
          <thead><tr><th>Podcast source</th><th>Source state</th><th>Subscription state</th><th>Poll interval</th><th>Last checked</th><th>Next poll</th><th>Health</th></tr></thead>
          <tbody>{visibleSubscriptions.map((subscription) => {
            const source = sourceById.get(subscription.source_id)
            const health = subscription.last_error_code
              ? `${subscription.last_error_code} · ${subscription.consecutive_failures} failure${subscription.consecutive_failures === 1 ? '' : 's'}`
              : 'ok'
            return <tr key={subscription.source_id} data-testid={`nip-subscription-row-${subscription.source_id}`}>
              <td><strong>{subscription.show_name}</strong><span className="block text-[10px] text-muted">{subscription.source_id} · {subscription.feed_url}</span></td>
              <td>{source?.state ?? 'source row unavailable'}</td>
              <td><span className="narrative-chip">{subscription.state}</span></td>
              <td>{source ? `${source.poll_interval_minutes} min` : '—'}</td>
              <td>{formatDate(subscription.last_checked_at)}</td>
              <td>{formatDate(subscription.next_poll_at)}</td>
              <td className={subscription.last_error_code ? 'text-red-600' : undefined}>{health}</td>
            </tr>
      })}</tbody>
        </table>
      </div> : <p className="mt-3 text-[11px] text-muted" data-testid="nip-subscriptions-empty">{removedSubscriptionCount && !showRemovedSubscriptions ? 'No active NIP podcast subscriptions. Removed subscriptions are archived above and are not scheduled.' : 'No NIP podcast subscriptions. Add an active podcast source and match it to one enabled podcast profile to make it available for acquisition.'}</p>}
    </PanelCard>

    <PanelCard title="NIP acquisition runs" subtitle="Manual Run now submits a NIP-owned job; scheduled polling continues independently" collapsible={false} bodyClassName="narrative-card-body" actions={<Button size="sm" variant="outline" disabled={loadingAcquisitions} onClick={() => void refreshAcquisitions()} data-testid="refresh-acquisition-jobs">{loadingAcquisitions ? 'Refreshing…' : 'Refresh jobs'}</Button>}>
      <p className="text-[10px] text-muted">Run now does not edit a schedule or invoke the legacy scraper trigger. NIP rechecks the unique profile/feed match, source state and rights before dispatch. Active jobs refresh automatically.</p>
      {acquisitionError ? <p className="mt-2 text-[11px] text-red-600" role="alert" data-testid="acquisition-run-error">NIP acquisition operation failed: {acquisitionError}</p> : null}
      {acquisitionNotice ? <p className="mt-2 text-[11px] text-muted" role="status" data-testid="acquisition-run-notice">{acquisitionNotice}</p> : null}
      {visiblePodcastSources.length ? <div className="mt-3 space-y-2" data-testid="eligible-acquisition-sources">{visiblePodcastSources.map((source) => {
        const matchingProfile = matchingProfileFor(source)
        const reason = ineligibleReason(source)
        const active = jobs.some((job) => job.source_id === source.source_id && (job.state === 'queued' || job.state === 'running'))
        return <article className="evidence-card flex flex-wrap items-center justify-between gap-2" key={source.source_id} data-testid={`acquisition-source-${source.source_id}`}>
          <div className="min-w-0"><strong className="text-xs text-main">{source.display_name}</strong><p className="text-[10px] text-muted">{source.source_id} · {matchingProfile ? `profile ${matchingProfile.site_id}` : 'no matching enabled profile'} · every {source.poll_interval_minutes} min</p><p className="truncate text-[10px] text-muted" title={source.locator ?? 'Feed URL missing'}>{source.locator ?? 'Feed URL missing'}</p>{reason ? <p className="text-[10px] text-amber-700" data-testid={`acquisition-run-reason-${source.source_id}`}>{reason}</p> : null}</div>
          <Button size="sm" variant="outline" disabled={Boolean(reason) || Boolean(busySource) || active || loadingAcquisitions} title={reason ?? (active ? 'An acquisition job is already running for this source.' : 'Run this NIP source now')} onClick={() => void runNow(source)} data-testid={`acquisition-run-now-${source.source_id}`}>{busySource === source.source_id ? 'Submitting…' : active ? 'Acquisition running…' : 'Run now'}</Button>
        </article>
      })}</div> : <div className="mt-3 rounded border border-line bg-panel p-2" data-testid="no-eligible-acquisition-sources"><p className="text-[11px] text-main">No podcast NIP source is available to run yet.</p><p className="mt-1 text-[10px] text-muted">Add an active podcast source, approve its rights, and ensure an enabled podcast profile has the same feed URL. NIP resolves the unique match automatically.</p></div>}
      {visibleJobs.length ? <div className="mt-4 overflow-x-auto"><h3 className="mb-2 text-xs font-semibold text-main">Recent acquisition jobs</h3><table className="narrative-table" data-testid="acquisition-jobs-table"><thead><tr><th>Started</th><th>Source / worker</th><th>Trigger</th><th>State</th><th>Ingested / rejected</th><th>Outcomes / diagnostics</th></tr></thead><tbody>{visibleJobs.map((job) => <tr key={job.job_id} data-testid={`acquisition-job-${job.job_id}`}><td>{formatDate(job.started_at)}<span className="block text-[10px] text-muted">{job.job_id}</span></td><td>{sourceById.get(job.source_id)?.display_name ?? job.source_id}<span className="block text-[10px] text-muted">{job.worker_site_id}</span></td><td>{job.trigger_origin}</td><td><span className="narrative-chip">{job.state}</span>{job.completed_at ? <span className="block text-[10px] text-muted">finished {formatDate(job.completed_at)}</span> : null}</td><td>{job.accepted_items} accepted · {job.rejected_items} rejected</td><td>{job.item_outcomes?.length ? job.item_outcomes.map((outcome, index) => <span className="block text-[10px]" key={`${outcome.worker_item_id ?? 'item'}-${index}`}>{outcome.status}{outcome.detail ? ` · ${outcome.detail}` : ''}</span>) : null}{job.diagnostics?.map((diagnostic, index) => <span className="block text-[10px] text-amber-700" key={`${job.job_id}-diagnostic-${index}`}>{diagnostic}</span>) || '—'}</td></tr>)}</tbody></table></div> : <p className="mt-3 text-[10px] text-muted" data-testid="acquisition-jobs-empty">No NIP acquisition jobs reported yet.</p>}
    </PanelCard></> : null}
    {section !== 'schedules' ? <>
    <PanelCard title="Legacy worker schedule diagnostics" subtitle="Read-only compatibility snapshot · not the NIP product scheduler" collapsible={false} bodyClassName="narrative-card-body">
      {sidecarError ? <p className="text-[11px] text-amber-700" role="status" data-testid="legacy-schedule-sidecar-error">Compatibility worker unavailable: {sidecarError}. No worker schedule can be edited or triggered here.</p> : null}
      {status?.budgets ? <div className="mt-2 grid gap-3 sm:grid-cols-2" data-testid="legacy-schedule-budgets">
        <BudgetBar label="Worker LLM deep-dives used today" used={status.budgets.llm_reviews_today} budget={status.budgets.llm_daily_budget} testId="budget-llm" />
        <BudgetBar label="Worker theses used today" used={status.budgets.theses_today} budget={status.budgets.thesis_daily_budget} testId="budget-thesis" />
        <p className="text-[10px] text-muted sm:col-span-2">Compatibility budget date {status.budgets.date}; values are displayed as reported and do not control NIP.</p>
      </div> : null}
      {visibleSchedules.length ? <div className="mt-3 space-y-2">
        {visibleSchedules.map((schedule) => <article className="evidence-card" key={schedule.site_id} data-testid={`legacy-schedule-row-${schedule.site_id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs text-main">{schedule.site_id}</strong><span className="flex flex-wrap gap-1"><span className="narrative-chip">legacy snapshot</span><span className="narrative-chip">{schedule.enabled ? 'enabled' : 'paused'}</span><span className="narrative-chip">every {schedule.poll_interval_min} min</span></span></div>
          <dl className="narrative-provenance mt-2">
            <div><dt>Reported next run</dt><dd>{schedule.enabled ? formatDate(schedule.next_run) : 'paused — no next run'}</dd></div>
            <div><dt>Last worker run</dt><dd>{schedule.last_run ? runSummary(schedule.last_run) : 'no run recorded'}</dd></div>
            <div><dt>Reported budgets</dt><dd>LLM {schedule.llm_daily_budget}/day · theses {schedule.thesis_daily_budget}/day</dd></div>
          </dl>
        </article>)}
      </div> : <p className="mt-3 text-[11px] text-muted" data-testid="legacy-schedules-empty">No compatibility schedules were reported.</p>}
      <p className="mt-3 text-[10px] text-muted">Legacy worker schedule CRUD, trigger and backload operations remain unavailable. Configure worker cadence in its YAML/site profile; this snapshot is retained only for compatibility diagnosis. NIP scheduled polling and profile-matched Run now are the product-facing acquisition operations.</p>
    </PanelCard>

    <PanelCard title="Compatibility storage diagnostics" subtitle="Read-only paths reported by the legacy worker" collapsible={false} bodyClassName="narrative-card-body">
      {storage ? <dl className="narrative-provenance" data-testid="scraper-storage-details">
        <div><dt>Lake root</dt><dd data-testid="scraper-storage-lake-dir">{storage.lake_dir || 'Not reported'}</dd></div>
        <div><dt>Derived _nip path</dt><dd data-testid="scraper-storage-nip-path">{derivedNipPath(storage.lake_dir)}</dd></div>
        <div><dt>Data directory</dt><dd>{storage.data_dir || 'Not reported'}</dd></div>
        <div><dt>Config directory</dt><dd>{storage.config_dir || 'Not reported'}</dd></div>
        <div><dt>Schedules directory</dt><dd>{storage.schedules_dir || 'Not reported'}</dd></div>
        <div><dt>State path</dt><dd>{storage.state_path || 'Not reported'}</dd></div>
        <div><dt>Output directory</dt><dd>{storage.output_dir || 'Not reported'}</dd></div>
        <div><dt>Initialization marker / status</dt><dd data-testid="scraper-storage-initialized">{storage.initialization_status ?? (storage.initialized ? 'initialized' : 'not initialized')} · schema {storage.schema_version ? `v${storage.schema_version}` : 'unknown'}</dd></div>
      </dl> : <p className="text-[11px] text-muted" data-testid="scraper-storage-unavailable">{storageUnavailable}</p>}
      <p className="mt-2 text-[10px] text-muted">Legacy lake Parquet is not imported as NIP DuckDB event rows; no migration or reconciliation runs here.</p>
    </PanelCard></> : null}
  </div>
}
