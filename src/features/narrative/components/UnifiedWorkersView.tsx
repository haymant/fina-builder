import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import type { ScraperSiteInventory } from '../scraperTypes'

type Worker = {
  worker_id: string
  display_name: string
  enabled: boolean
  schedule: { kind: 'manual' | 'interval' | 'cron'; timezone: string; interval_minutes: number | null; cron_expression: string | null }
  source_ids: string[]
  max_items_per_source: number
  per_source_overrides?: Record<string, unknown>
  revision: string
  archived_at: string | null
}
type Profile = { source_id: string; enabled: boolean; archived_at: string | null; profile: Record<string, unknown> }
type JobItem = { source_id: string; state: string; event_id: string | null; safe_error_message?: string | null; error_code?: string | null }
type Job = { job_id: string; worker_id: string | null; trigger_kind: string; state: string; items: JobItem[]; safe_error_message?: string | null; error_code?: string | null }
type Page<T> = { items: T[]; next_cursor: string | null }

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } })
  const raw = await response.text()
  let body: { data?: T; error?: { message?: string } }
  try { body = JSON.parse(raw) as typeof body }
  catch { throw new Error(`Unified API returned ${response.status} with a non-JSON response${raw ? `: ${raw.slice(0, 240)}` : ''}`) }
  if (!response.ok || body.data === undefined) throw new Error(body.error?.message ?? `Unified API returned ${response.status}`)
  return body.data
}

function idempotencyKey(action: string, workerId: string) {
  return `${action}-${workerId}-${crypto.randomUUID()}`
}

export function UnifiedWorkersView({ onOpenEvent, siteInventory = [] }: { onOpenEvent: (eventId: string) => void; siteInventory?: ScraperSiteInventory[] }) {
  const [workers, setWorkers] = useState<Worker[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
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

  const reload = useCallback(async () => {
    try {
      const [workerPage, profileRows, jobPage] = await Promise.all([
        api<Page<Worker>>('/api/v1/workers?limit=200'),
        api<Profile[]>('/api/v1/site-profiles'),
        api<Page<Job>>('/api/v1/jobs?limit=200'),
      ])
      setWorkers(workerPage.items)
      const canonicalProfiles = profileRows.filter((profile) => profile.enabled && !profile.archived_at)
      const canonicalIds = new Set(canonicalProfiles.map((profile) => profile.source_id))
      const yamlProfiles: Profile[] = siteInventory
        .filter((profile) => profile.enabled && !canonicalIds.has(profile.site_id))
        .map((profile) => ({ source_id: profile.site_id, enabled: true, archived_at: null, profile: { id: profile.site_id, name: profile.display_name, kind: profile.kind } }))
      setProfiles([...canonicalProfiles, ...yamlProfiles])
      setJobs(jobPage.items)
      setMessage('')
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)) }
  }, [siteInventory])
  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    // Cron jobs may be inserted after this view's initial fetch, including
    // when no previously observed job is active. Keep the bounded list fresh.
    const timer = window.setInterval(() => { void reload() }, 1500)
    return () => window.clearInterval(timer)
  }, [reload])

  const beginCreate = () => {
    setEditing(null); setWorkerId(''); setDisplayName(''); setScheduleKind('manual'); setCron('* * * * *'); setInterval('60'); setTimezone('UTC'); setMaxItems('10'); setSourceIds([]); setMessage(''); setShowForm(true)
  }
  const beginEdit = (worker: Worker) => {
    setEditing(worker); setWorkerId(worker.worker_id); setDisplayName(worker.display_name); setScheduleKind(worker.schedule.kind); setCron(worker.schedule.cron_expression ?? '* * * * *'); setInterval(String(worker.schedule.interval_minutes ?? 60)); setTimezone(worker.schedule.timezone || 'UTC'); setMaxItems(String(worker.max_items_per_source)); setSourceIds(worker.source_ids); setMessage(''); setShowForm(true)
  }
  const save = async () => {
    setBusy(true); setMessage('')
    const worker: Omit<Worker, 'revision' | 'archived_at'> = {
      worker_id: workerId.trim(), display_name: displayName.trim(), enabled: true,
      schedule: { kind: scheduleKind, timezone, interval_minutes: scheduleKind === 'interval' ? Number(interval) : null, cron_expression: scheduleKind === 'cron' ? cron : null },
      source_ids: sourceIds, max_items_per_source: Number(maxItems), per_source_overrides: {},
    }
    try {
      if (editing) await api(`/api/v1/workers/${encodeURIComponent(editing.worker_id)}`, { method: 'PATCH', body: JSON.stringify({ expected_revision: editing.revision, idempotency_key: idempotencyKey('update', workerId), worker }) })
      else await api('/api/v1/workers', { method: 'POST', body: JSON.stringify({ idempotency_key: idempotencyKey('create', workerId), worker }) })
      setShowForm(false); setMessage(editing ? 'Worker updated.' : 'Worker created.'); await reload()
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const runNow = async (worker: Worker) => {
    setBusy(true); setMessage('')
    try { await api(`/api/v1/workers/${encodeURIComponent(worker.worker_id)}:run`, { method: 'POST', body: JSON.stringify({ expected_revision: worker.revision, idempotency_key: idempotencyKey('manual', worker.worker_id) }) }); setMessage(`Manual run queued for ${worker.worker_id}.`); await reload() }
    catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const archive = async () => {
    if (!pendingDelete) return
    setBusy(true)
    try { await api(`/api/v1/workers/${encodeURIComponent(pendingDelete.worker_id)}`, { method: 'DELETE', body: JSON.stringify({ expected_revision: pendingDelete.revision, confirm: true }) }); setPendingDelete(null); setMessage('Worker archived. Source profiles and evidence remain unchanged.'); await reload() }
    catch (reason) { setMessage(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const workerJobs = (id: string) => jobs.filter((job) => job.worker_id === id)
  const stateLabel = (state: string) => state.replaceAll('_', ' ')

  return <section className="space-y-3" data-testid="unified-workers-view">
    <header className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold text-main">Workers &amp; schedules</h2><p className="text-[10px] text-muted">Choose source profiles, define the worker, set manual or scheduled execution, and inspect job history in one place.</p></div><Button type="button" size="sm" onClick={beginCreate} data-testid="worker-create">Create worker</Button></header>
    {message && <p role="status" className="text-xs text-muted">{message}</p>}
    {showForm && <div className="evidence-card space-y-2" data-testid="worker-form">
      <label className="block text-xs">Worker ID<input className="narrative-input mt-1 w-full" aria-label="Worker ID" value={workerId} disabled={Boolean(editing)} onChange={(event) => setWorkerId(event.target.value)} /></label>
      <label className="block text-xs">Display name<input className="narrative-input mt-1 w-full" aria-label="Display name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label>
      <label className="block text-xs">Schedule type<select className="narrative-input mt-1 w-full" aria-label="Schedule type" value={scheduleKind} onChange={(event) => setScheduleKind(event.target.value as typeof scheduleKind)}><option value="manual">Manual</option><option value="interval">Interval</option><option value="cron">Cron</option></select></label>
      {scheduleKind === 'cron' ? <label className="block text-xs">Cron expression<input className="narrative-input mt-1 w-full" aria-label="Cron expression" value={cron} onChange={(event) => setCron(event.target.value)} /></label> : null}
      {scheduleKind === 'interval' ? <label className="block text-xs">Interval minutes<input className="narrative-input mt-1 w-full" aria-label="Interval minutes" type="number" min="1" max="1440" value={interval} onChange={(event) => setInterval(event.target.value)} /></label> : null}
      <label className="block text-xs">Timezone<input className="narrative-input mt-1 w-full" aria-label="Timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} /></label>
      <label className="block text-xs">Max items per source<input className="narrative-input mt-1 w-full" aria-label="Max items per source" type="number" min="1" max="50" value={maxItems} onChange={(event) => setMaxItems(event.target.value)} /></label>
      <fieldset className="space-y-1"><legend className="text-xs">Enabled source profiles</legend>{profiles.map((profile) => <label key={profile.source_id} className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid={`worker-source-${profile.source_id}`} checked={sourceIds.includes(profile.source_id)} onChange={(event) => setSourceIds((current) => event.target.checked ? [...current, profile.source_id] : current.filter((id) => id !== profile.source_id))} /><span>{String(profile.profile.name ?? profile.source_id)} · {profile.source_id}</span></label>)}</fieldset>
      <div className="flex gap-2"><Button size="sm" disabled={busy || !workerId.trim() || !displayName.trim() || sourceIds.length === 0 || !Number(maxItems)} onClick={() => void save()}>{editing ? 'Save changes' : 'Create worker'}</Button><Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button></div>
    </div>}
    {workers.length ? <div className="space-y-3">{workers.map((worker) => {
      const relatedJobs = workerJobs(worker.worker_id)
      return <article key={worker.worker_id} className="evidence-card space-y-2" data-testid={`worker-row-${worker.worker_id}`}>
        <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="text-sm font-semibold text-main">{worker.display_name}</h3><p className="text-[10px] text-muted">{worker.worker_id} · {worker.enabled ? 'enabled' : 'disabled'} · {worker.source_ids.length} sites · top {worker.max_items_per_source} · {worker.schedule.kind}{worker.schedule.cron_expression ? ` ${worker.schedule.cron_expression}` : ''}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" data-testid="worker-edit" disabled={busy} onClick={() => beginEdit(worker)}>Edit</Button><Button size="sm" variant="outline" data-testid="worker-run-now" disabled={busy || !worker.enabled} onClick={() => void runNow(worker)}>Run now</Button><Button size="sm" variant="ghost" data-testid="worker-delete" disabled={busy} onClick={() => setPendingDelete(worker)}>Delete</Button></div></div>
        {relatedJobs.map((job) => <section key={job.job_id} className="border-t pt-2 text-xs" data-testid={`worker-job-${worker.worker_id}-${job.trigger_kind === 'scheduled' ? 'scheduled' : 'manual'}`}><div className="flex items-center gap-2"><strong>{job.trigger_kind === 'scheduled' ? 'Scheduled run' : 'Manual run'}</strong><span>{stateLabel(job.state)}</span>{job.error_code && <span>{job.error_code}</span>}</div>{job.items.length ? <div className="mt-1 space-y-1" data-testid={`worker-job-sites-${worker.worker_id}`}><p>{Object.entries(job.items.reduce<Record<string, number>>((counts, item) => { counts[item.state] = (counts[item.state] ?? 0) + 1; return counts }, {})).map(([state, count]) => `${count} ${stateLabel(state)}`).join(' · ')}</p>{job.items.map((item) => <div className="flex flex-wrap items-center gap-2" key={`${job.job_id}:${item.source_id}`}><span>{item.source_id}</span><span>{stateLabel(item.state)}</span>{item.error_code ? <span>{item.error_code}</span> : null}{item.safe_error_message ? <span>{item.safe_error_message}</span> : null}{item.event_id ? <button type="button" className="underline" data-testid={`worker-event-${worker.worker_id}-${item.source_id}`} data-event-id={item.event_id} onClick={() => onOpenEvent(item.event_id!)}>Open canonical event</button> : null}</div>)}</div> : null}{job.safe_error_message ? <p className="mt-1 text-amber-700">{job.safe_error_message}</p> : null}</section>)}
      </article>
    })}</div> : <div className="narrative-empty" data-testid="workers-empty"><p>No workers yet.</p><span>Create a worker to manage selected canonical source profiles, schedules and acquisition jobs.</span></div>}
    {pendingDelete && <div role="dialog" aria-modal="true" className="evidence-card flex flex-wrap items-center gap-2"><span>Archive worker {pendingDelete.worker_id}? Jobs, source profiles and retained evidence are preserved.</span><Button size="sm" disabled={busy} data-testid="confirm-delete-worker" onClick={() => void archive()}>Confirm delete</Button><Button size="sm" variant="ghost" onClick={() => setPendingDelete(null)}>Cancel</Button></div>}
    <Button size="sm" variant="outline" data-testid="worker-refresh" onClick={() => void reload()}>Refresh workers and jobs</Button>
  </section>
}
