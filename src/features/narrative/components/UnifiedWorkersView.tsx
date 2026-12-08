import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { scraperApi, type FinaJob, type FinaWorker } from '../scraperApi'
import { BUNDLED_SITE_INVENTORY, bundledSiteProfileJson } from '../bundledSiteInventory'
import { matchesAllFilterWords, searchText } from '../filtering'
import type { ScraperSiteInventory } from '../scraperTypes'

type Worker = FinaWorker
type Job = FinaJob
type Profile = { source_id: string; enabled: boolean; archived_at: string | null; profile: Record<string, unknown> }

function errorMessage(reason: unknown): string {
  const detail = reason instanceof Error ? reason.message : String(reason)
  if (/fetch|ECONNREFUSED|connection|network/i.test(detail)) {
    return `Cannot reach fina-scraper. The desktop app manages this service through Tauri; for browser development, run \`npm run dev:http\` (\`npm run dev:web\` starts only Vite). ${detail}`
  }
  return detail
}

function idempotencyKey(action: string, workerId: string) {
  return `${action}-${workerId}-${crypto.randomUUID()}`
}

function profileLabel(profile: Profile): string {
  const config = profile.profile
  const edgar = config.edgar as { ciks?: Array<{ cik?: string; ticker?: string }>; forms?: string[] } | undefined
  const first = edgar?.ciks?.[0]
  if (first) return `${String(config.name ?? profile.source_id)} · ${first.ticker ?? 'EDGAR'} · CIK ${first.cik ?? '—'} · ${(edgar.forms ?? []).join('/')}`
  return `${String(config.name ?? profile.source_id)} · ${profile.source_id}`
}

export function UnifiedWorkersView({ onOpenEvent, siteInventory = [], filter = '', onWorkerCountChange }: { onOpenEvent: (eventId: string) => void; siteInventory?: ScraperSiteInventory[]; filter?: string; onWorkerCountChange?: (count: number) => void }) {
  // The parent may pass a freshly allocated [] during unrelated renders.
  // Depend on the inventory's content so that this does not restart API loads.
  const inventorySignature = JSON.stringify(siteInventory)
  const [workers, setWorkers] = useState<Worker[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [canonicalProfileIds, setCanonicalProfileIds] = useState<Set<string>>(new Set())
  const [jobs, setJobs] = useState<Job[]>([])
  const [editing, setEditing] = useState<Worker | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [workerId, setWorkerId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [scheduleKind, setScheduleKind] = useState<'manual' | 'interval' | 'cron'>('manual')
  const [cron, setCron] = useState('* * * * *')
  const [interval, setInterval] = useState('60')
  const [timezone, setTimezone] = useState('UTC')
  const [maxItems, setMaxItems] = useState('10')
  const [sourceIds, setSourceIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [pendingDelete, setPendingDelete] = useState<Worker | null>(null)
  const [backfillSince, setBackfillSince] = useState('2026-01-01T00:00')
  const [backfillAsOf, setBackfillAsOf] = useState('')
  const refreshDelayMs = useRef(15_000)

  const reload = useCallback(async (preserveMessage = false) => {
    try {
      const profileRows = await scraperApi.listCanonicalSiteProfiles().catch(() => [])
      const canonicalProfiles = profileRows.filter((profile) => profile.enabled && !profile.archived_at)
      const canonicalIds = new Set(profileRows.map((profile) => profile.source_id))
      setCanonicalProfileIds(canonicalIds)
      const inventoryById = new Map(BUNDLED_SITE_INVENTORY.map((profile) => [profile.site_id, profile]))
      for (const profile of siteInventory) inventoryById.set(profile.site_id, profile)
      const inventory = [...inventoryById.values()]
      const yamlProfiles: Profile[] = inventory
        .filter((profile) => profile.enabled && !canonicalIds.has(profile.site_id))
        .map((profile) => ({ source_id: profile.site_id, enabled: true, archived_at: null, profile: { id: profile.site_id, name: profile.display_name, kind: profile.kind } }))
      setProfiles([...canonicalProfiles, ...yamlProfiles])
      const [workerPage, jobPage] = await Promise.all([
        scraperApi.listWorkers(),
        scraperApi.listJobs(),
      ])
      setWorkers(workerPage.items)
      onWorkerCountChange?.(workerPage.items.length)
      setJobs(jobPage.items)
      if (!preserveMessage) setMessage('')
      refreshDelayMs.current = 15_000
      return true
    } catch (reason) {
      if (!preserveMessage) setMessage(errorMessage(reason))
      refreshDelayMs.current = Math.min(60_000, Math.max(15_000, refreshDelayMs.current * 2))
      return false
    }
  }, [inventorySignature, onWorkerCountChange])
  useEffect(() => {
    // Refresh scheduled jobs without flooding Vite's proxy log when the local
    // backend is down. Failed requests back off to one retry per minute.
    let cancelled = false
    let timer: number | undefined
    const refresh = async () => {
      await reload()
      if (!cancelled) timer = window.setTimeout(() => void refresh(), refreshDelayMs.current)
    }
    void refresh()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [reload])

  const beginCreate = () => {
    setEditing(null); setWorkerId(''); setDisplayName(''); setScheduleKind('manual'); setCron('* * * * *'); setInterval('60'); setTimezone('UTC'); setMaxItems('10'); setSourceIds([]); setMessage(''); setShowForm(true)
  }
  const beginEdit = (worker: Worker) => {
    setEditing(worker); setWorkerId(worker.worker_id); setDisplayName(worker.display_name); setScheduleKind(worker.schedule.kind); setCron(worker.schedule.cron_expression ?? '* * * * *'); setInterval(String(worker.schedule.interval_minutes ?? 60)); setTimezone(worker.schedule.timezone || 'UTC'); setMaxItems(String(worker.max_items_per_source)); setSourceIds(worker.source_ids); setMessage(''); setShowForm(true)
  }
  const ensureCanonicalProfile = async (sourceId: string) => {
    if (canonicalProfileIds.has(sourceId)) return
    const profileJson = bundledSiteProfileJson(sourceId)
    if (!profileJson) throw new Error(`No complete bundled SiteConfig is available for ${sourceId}; add it to the canonical site-profile catalog first.`)
    const profile = JSON.parse(profileJson) as Record<string, unknown>
    const siteKind = String(profile.kind ?? '')
    const enabled = profile.enabled === true
    try {
      await scraperApi.createCanonicalSiteProfile(profileJson)
    } catch (createReason) {
      const createDetail = createReason instanceof Error ? createReason.message : String(createReason)
      if (!/revision conflict|already exists/i.test(createDetail)) throw createReason
      // The source may have been registered separately (for example, after
      // explicit rights confirmation). Attach the YAML-derived profile rather
      // than attempting to create a duplicate source row.
      try {
        await scraperApi.saveCanonicalSiteProfile({
          sourceId,
          siteKind,
          profileSchemaVersion: 1,
          enabled,
          profileJson,
        })
      } catch (saveReason) {
        const saveDetail = saveReason instanceof Error ? saveReason.message : String(saveReason)
        throw new Error(`Could not register ${sourceId} as a canonical source profile. Create failed: ${createDetail}; attach to existing source failed: ${saveDetail}`)
      }
    }
  }
  const save = async () => {
    setBusy(true); setMessage('')
    const worker: Omit<Worker, 'revision' | 'archived_at'> = {
      worker_id: workerId.trim(), display_name: displayName.trim(), enabled: true,
      schedule: { kind: scheduleKind, timezone, interval_minutes: scheduleKind === 'interval' ? Number(interval) : null, cron_expression: scheduleKind === 'cron' ? cron : null },
      source_ids: sourceIds, max_items_per_source: Number(maxItems), per_source_overrides: {},
    }
    try {
      for (const sourceId of sourceIds) await ensureCanonicalProfile(sourceId)
      if (editing) await scraperApi.updateWorker({ workerId: editing.worker_id, expectedRevision: editing.revision, idempotencyKey: idempotencyKey('update', workerId), worker })
      else await scraperApi.createWorker({ idempotencyKey: idempotencyKey('create', workerId), worker })
      setShowForm(false); setMessage(editing ? 'Worker updated.' : 'Worker created.'); await reload(true)
    } catch (reason) { setMessage(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  const runNow = async (worker: Worker) => {
    setBusy(true); setMessage('')
    try { await scraperApi.runWorkerNow({ workerId: worker.worker_id, expectedRevision: worker.revision, idempotencyKey: idempotencyKey('manual', worker.worker_id) }); setMessage(`Manual run queued for ${worker.worker_id}.`); await reload() }
    catch (reason) { setMessage(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  const runBackfill = async (worker: Worker) => {
    if (!backfillSince) return
    setBusy(true); setMessage('')
    try {
      await scraperApi.runWorkerNow({
        workerId: worker.worker_id,
        expectedRevision: worker.revision,
        idempotencyKey: idempotencyKey('backfill', worker.worker_id),
        since: new Date(backfillSince).toISOString(),
        asOf: backfillAsOf ? new Date(backfillAsOf).toISOString() : undefined,
      })
      setMessage(`Backfill queued for ${worker.worker_id}.`); await reload()
    } catch (reason) { setMessage(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  const archive = async () => {
    if (!pendingDelete) return
    setBusy(true)
    try { await scraperApi.archiveWorker({ workerId: pendingDelete.worker_id, expectedRevision: pendingDelete.revision, confirm: true }); setPendingDelete(null); setMessage('Worker archived. Source profiles and evidence remain unchanged.'); await reload() }
    catch (reason) { setMessage(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  const workerJobs = (id: string) => jobs.filter((job) => job.worker_id === id)
  const matchingWorkerJobs = (id: string) => workerJobs(id).filter((job) => matchesAllFilterWords(searchText(JSON.stringify(job)), filter))
  const visibleWorkers = workers.filter((worker) => matchesAllFilterWords(searchText(
    worker.worker_id, worker.display_name, worker.enabled, worker.source_ids.join(' '), worker.max_items_per_source,
    worker.schedule.kind, worker.schedule.timezone, worker.schedule.interval_minutes, worker.schedule.cron_expression,
    JSON.stringify(workerJobs(worker.worker_id)),
  ), filter))
  const visibleProfiles = profiles.filter((profile) => matchesAllFilterWords(searchText(profile.source_id, profile.enabled, profileLabel(profile), JSON.stringify(profile.profile)), filter))
  const stateLabel = (state: string) => state.replaceAll('_', ' ')
  const outcomeSummary = (item: Job['items'][number]) => {
    const outcome = item.outcome
    if (!outcome || (typeof outcome.acquired !== 'number' && typeof outcome.event_written !== 'boolean')) return null
    return `${typeof outcome.acquired === 'number' ? `${outcome.acquired} acquired` : ''}${typeof outcome.event_written === 'boolean' ? ` · event ${outcome.event_written ? 'written' : 'not written'}` : ''}`
  }
  const authorizationDiagnostic = (item: Job['items'][number]) => {
    const outcome = item.outcome
    if (item.error_code !== 'acquisition_not_authorized' || !outcome) return null
    const kind = typeof outcome.actual_kind === 'string' && typeof outcome.expected_kind === 'string' ? `kind ${outcome.actual_kind} / expected ${outcome.expected_kind}` : null
    const rights = typeof outcome.actual_rights_status === 'string' ? `rights ${outcome.actual_rights_status}` : null
    const state = typeof outcome.actual_state === 'string' ? `state ${outcome.actual_state}` : null
    const locator = typeof outcome.locator_match === 'boolean' ? `locator ${outcome.locator_match ? 'matched' : 'mismatch'}` : null
    const details = [kind, state, rights, locator].filter(Boolean).join(' · ')
    return details || null
  }

  return <section className="space-y-3" data-testid="unified-workers-view">
    <header className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold text-main">Workers &amp; schedules</h2><p className="text-[10px] text-muted">Choose source profiles, define the worker, set manual or scheduled execution, and inspect job history in one place.</p></div><Button type="button" size="sm" onClick={beginCreate} data-testid="worker-create">Create worker</Button></header>
    {message && <p role="status" className="text-xs text-muted">{message}</p>}
    {showForm && <div className="evidence-card space-y-2" data-testid="worker-form">
      <p className="text-[10px] text-muted">A selected YAML template is added to NIP's canonical source/profile catalog before the worker is saved. Saving the worker records your intent to acquire from its selected profiles; no separate rights-approval step is required.</p>
      <label className="block text-xs">Worker ID<input className="narrative-input mt-1 w-full" aria-label="Worker ID" value={workerId} disabled={Boolean(editing)} onChange={(event) => setWorkerId(event.target.value)} /></label>
      <label className="block text-xs">Display name<input className="narrative-input mt-1 w-full" aria-label="Display name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label>
      <label className="block text-xs">Schedule type<select className="narrative-input mt-1 w-full" aria-label="Schedule type" value={scheduleKind} onChange={(event) => setScheduleKind(event.target.value as typeof scheduleKind)}><option value="manual">Manual</option><option value="interval">Interval</option><option value="cron">Cron</option></select></label>
      {scheduleKind === 'cron' ? <label className="block text-xs">Cron expression<input className="narrative-input mt-1 w-full" aria-label="Cron expression" value={cron} onChange={(event) => setCron(event.target.value)} /></label> : null}
      {scheduleKind === 'interval' ? <label className="block text-xs">Interval minutes<input className="narrative-input mt-1 w-full" aria-label="Interval minutes" type="number" min="1" max="1440" value={interval} onChange={(event) => setInterval(event.target.value)} /></label> : null}
      <label className="block text-xs">Timezone<input className="narrative-input mt-1 w-full" aria-label="Timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} /></label>
      <label className="block text-xs">Max items per source<input className="narrative-input mt-1 w-full" aria-label="Max items per source" type="number" min="1" max="50" value={maxItems} onChange={(event) => setMaxItems(event.target.value)} /></label>
      <fieldset className="space-y-1"><legend className="text-xs">Enabled source profiles</legend>{visibleProfiles.length ? visibleProfiles.map((profile) => <label key={profile.source_id} className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid={`worker-source-${profile.source_id}`} checked={sourceIds.includes(profile.source_id)} onChange={(event) => setSourceIds((current) => event.target.checked ? [...current, profile.source_id] : current.filter((id) => id !== profile.source_id))} /><span>{profileLabel(profile)}</span></label>) : <p className="text-[10px] text-muted" data-testid="worker-profiles-empty">No enabled profiles are available in the canonical catalog or bundled site templates.</p>}</fieldset>
      <div className="flex gap-2"><Button size="sm" disabled={busy || !workerId.trim() || !displayName.trim() || sourceIds.length === 0 || !Number(maxItems)} onClick={() => void save()}>{editing ? 'Save changes' : 'Create worker'}</Button><Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button></div>
    </div>}
    {visibleWorkers.length ? <div className="space-y-3">{visibleWorkers.map((worker) => {
      const relatedJobs = matchingWorkerJobs(worker.worker_id)
      return <article key={worker.worker_id} className="evidence-card space-y-2" data-testid={`worker-row-${worker.worker_id}`}>
        <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted"><label>Backfill since <input type="datetime-local" value={backfillSince} onChange={(event) => setBackfillSince(event.target.value)} /></label><label>as of <input type="datetime-local" value={backfillAsOf} onChange={(event) => setBackfillAsOf(event.target.value)} /></label><span>SEC historical submissions are used when the range is older than the recent block.</span></div>
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-semibold text-main">{worker.display_name}</h3><p className="text-[10px] text-muted">{worker.worker_id} · {worker.enabled ? 'enabled' : 'disabled'} · {worker.source_ids.length} sites · top {worker.max_items_per_source} · {worker.schedule.kind}{worker.schedule.cron_expression ? ` ${worker.schedule.cron_expression}` : ''}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" data-testid="worker-edit" disabled={busy} onClick={() => beginEdit(worker)}>Edit</Button><Button size="sm" variant="outline" data-testid="worker-run-now" disabled={busy || !worker.enabled} onClick={() => void runNow(worker)}>Run now</Button><Button size="sm" variant="outline" data-testid="worker-backfill" disabled={busy || !worker.enabled || !backfillSince} onClick={() => void runBackfill(worker)}>Backfill EDGAR</Button><Button size="sm" variant="ghost" data-testid="worker-delete" disabled={busy} onClick={() => setPendingDelete(worker)}>Delete</Button></div></div>
         {relatedJobs.map((job) => <section key={job.job_id} className="border-t pt-2 text-xs" data-testid={`worker-job-${worker.worker_id}-${job.trigger_kind === 'scheduled' ? 'scheduled' : 'manual'}`}><div className="flex items-center gap-2"><strong>{job.trigger_kind === 'scheduled' ? 'Scheduled run' : 'Manual run'}</strong><span>{stateLabel(job.state)}</span>{job.error_code && <span>{job.error_code}</span>}</div>{job.items.length ? <div className="mt-1 space-y-1" data-testid={`worker-job-sites-${worker.worker_id}`}><p>{Object.entries(job.items.reduce<Record<string, number>>((counts, item) => { counts[item.state] = (counts[item.state] ?? 0) + 1; return counts }, {})).map(([state, count]) => `${count} ${stateLabel(state)}`).join(' · ')}</p>{job.items.map((item) => <div className="flex flex-wrap items-center gap-2" key={`${job.job_id}:${item.source_id}`}><span>{item.source_id}</span><span>{stateLabel(item.state)}</span>{outcomeSummary(item) ? <span data-testid={`worker-outcome-${worker.worker_id}-${item.source_id}`}>{outcomeSummary(item)}</span> : null}{item.error_code ? <span>{item.error_code}</span> : null}{authorizationDiagnostic(item) ? <span data-testid={`worker-authorization-${worker.worker_id}-${item.source_id}`}>{authorizationDiagnostic(item)}</span> : null}{item.safe_error_message ? <span>{item.safe_error_message}</span> : null}{item.event_id ? <button type="button" className="underline" data-testid={`worker-event-${worker.worker_id}-${item.source_id}`} data-event-id={item.event_id} onClick={() => onOpenEvent(item.event_id!)}>Open canonical event</button> : null}</div>)}</div> : null}{job.safe_error_message ? <p className="mt-1 text-amber-700">{job.safe_error_message}</p> : null}</section>)}
      </article>
    })}</div> : <div className="narrative-empty" data-testid="workers-empty"><p>{workers.length ? 'No workers match this search.' : 'No workers yet.'}</p><span>{workers.length ? 'Try different words or clear the shared search.' : 'Create a worker to manage selected canonical source profiles, schedules and acquisition jobs.'}</span></div>}
    {pendingDelete && <div role="dialog" aria-modal="true" className="evidence-card flex flex-wrap items-center gap-2"><span>Archive worker {pendingDelete.worker_id}? Jobs, source profiles and retained evidence are preserved.</span><Button size="sm" disabled={busy} data-testid="confirm-delete-worker" onClick={() => void archive()}>Confirm delete</Button><Button size="sm" variant="ghost" onClick={() => setPendingDelete(null)}>Cancel</Button></div>}
    <Button size="sm" variant="outline" data-testid="worker-refresh" onClick={() => void reload()}>Refresh workers and jobs</Button>
  </section>
}
