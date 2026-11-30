import { PanelCard } from '../../shared/components/PanelCard'
import type { ScraperStatus } from '../scraperTypes'
import type { NipPodcastSubscription, NipResourceStatus, NipSource } from '../types'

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
}: {
  status: ScraperStatus | null
  sidecarError: string | null
  resource: NipResourceStatus | null
  subscriptions: NipPodcastSubscription[]
  sources: NipSource[]
}) {
  const schedules = status?.schedules ?? []
  const storage = status?.storage
  const sourceById = new Map(sources.map((source) => [source.source_id, source]))
  const storageUnavailable = !storage
    ? sidecarError ? 'Unavailable — compatibility sidecar did not respond.' : status ? 'Not reported by this legacy status response.' : 'Waiting for compatibility status…'
    : null

  return <div className="space-y-3" data-testid="schedules-view">
    <PanelCard title="NIP podcast subscriptions" subtitle="NIP owns source identity, lifecycle, and polling intent; subscription state below is read directly from NIP" collapsible={false} bodyClassName="narrative-card-body">
      <p className="text-[11px] text-muted">This view is diagnostic only. Use the NIP source registry for source metadata and lifecycle. Legacy worker schedules never establish a binding or trigger acquisition from this product surface.</p>
      {resource ? <p className="mt-2 text-[10px] text-muted" data-testid="nip-scheduler-status">NIP scheduler: every {resource.scheduler_interval_seconds / 3600}h · {resource.scheduler_state}</p> : <p className="mt-2 text-[10px] text-muted" data-testid="nip-scheduler-status">NIP scheduler status unavailable.</p>}
      {subscriptions.length ? <div className="mt-3 overflow-x-auto">
        <table className="narrative-table" data-testid="nip-subscriptions-table">
          <thead><tr><th>Podcast source</th><th>Source state</th><th>Subscription state</th><th>Poll interval</th><th>Last checked</th><th>Next poll</th><th>Health</th></tr></thead>
          <tbody>{subscriptions.map((subscription) => {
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
      </div> : <p className="mt-3 text-[11px] text-muted" data-testid="nip-subscriptions-empty">No NIP podcast subscriptions. Worker profiles remain unbound unless a reviewer explicitly binds them.</p>}
    </PanelCard>

    <PanelCard title="Legacy worker schedule diagnostics" subtitle="Read-only compatibility snapshot · not the NIP product scheduler" collapsible={false} bodyClassName="narrative-card-body">
      {sidecarError ? <p className="text-[11px] text-amber-700" role="status" data-testid="legacy-schedule-sidecar-error">Compatibility worker unavailable: {sidecarError}. No worker schedule can be edited or triggered here.</p> : null}
      {status?.budgets ? <div className="mt-2 grid gap-3 sm:grid-cols-2" data-testid="legacy-schedule-budgets">
        <BudgetBar label="Worker LLM deep-dives used today" used={status.budgets.llm_reviews_today} budget={status.budgets.llm_daily_budget} testId="budget-llm" />
        <BudgetBar label="Worker theses used today" used={status.budgets.theses_today} budget={status.budgets.thesis_daily_budget} testId="budget-thesis" />
        <p className="text-[10px] text-muted sm:col-span-2">Compatibility budget date {status.budgets.date}; values are displayed as reported and do not control NIP.</p>
      </div> : null}
      {schedules.length ? <div className="mt-3 space-y-2">
        {schedules.map((schedule) => <article className="evidence-card" key={schedule.site_id} data-testid={`legacy-schedule-row-${schedule.site_id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs text-main">{schedule.site_id}</strong><span className="flex flex-wrap gap-1"><span className="narrative-chip">legacy snapshot</span><span className="narrative-chip">{schedule.enabled ? 'enabled' : 'paused'}</span><span className="narrative-chip">every {schedule.poll_interval_min} min</span></span></div>
          <dl className="narrative-provenance mt-2">
            <div><dt>Reported next run</dt><dd>{schedule.enabled ? formatDate(schedule.next_run) : 'paused — no next run'}</dd></div>
            <div><dt>Last worker run</dt><dd>{schedule.last_run ? runSummary(schedule.last_run) : 'no run recorded'}</dd></div>
            <div><dt>Reported budgets</dt><dd>LLM {schedule.llm_daily_budget}/day · theses {schedule.thesis_daily_budget}/day</dd></div>
          </dl>
        </article>)}
      </div> : <p className="mt-3 text-[11px] text-muted" data-testid="legacy-schedules-empty">No compatibility schedules were reported.</p>}
      <p className="mt-3 text-[10px] text-muted">No create, edit, pause, trigger, or backload operations are exposed. NIP subscription state above is the product-facing schedule record; this snapshot is retained only for compatibility diagnosis.</p>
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
    </PanelCard>
  </div>
}
