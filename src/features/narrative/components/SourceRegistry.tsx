import { useState } from 'react'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import { narrativeRepository } from '../repository'
import { scraperApi } from '../scraperApi'
import { bundledSiteProfileJson } from '../bundledSiteInventory'
import type { ScraperSchedule, ScraperSiteInventory } from '../scraperTypes'
import type { NipPodcastSubscription, NipSource, NipSourceKind } from '../types'

export const KIND_LABELS: Record<NipSourceKind, string> = {
  podcast: 'Podcast',
  company_meeting: 'Company meeting',
  filing: 'Filing',
  reddit: 'Reddit',
  x: 'X / Twitter',
  web: 'Web',
  local_document: 'Local document',
  other: 'Other',
}

const KIND_OPTIONS: NipSourceKind[] = ['podcast', 'company_meeting', 'filing', 'web', 'reddit', 'x', 'local_document', 'other']
const EDGAR_FORMS = ['8-K', '10-Q', '10-K'] as const

type EdgarDraft = { cik: string; ticker: string; forms: string[]; apiUrl: string }

function normalizeCik(value: string): string {
  return value.replace(/\D/g, '').padStart(10, '0')
}

function defaultEdgarDraft(): EdgarDraft {
  return { cik: '1045810', ticker: 'NVDA', forms: [...EDGAR_FORMS], apiUrl: 'https://data.sec.gov/submissions/' }
}

function edgarProfileJson(sourceId: string, draft: EdgarDraft): string {
  const raw = bundledSiteProfileJson('edgar')
  if (!raw) throw new Error('The bundled SEC EDGAR profile template is unavailable.')
  const profile = JSON.parse(raw) as Record<string, unknown>
  const discovery = { ...(profile.discovery as Record<string, unknown>), api_url: draft.apiUrl }
  profile.id = sourceId
  profile.name = `SEC EDGAR ${draft.ticker}`
  profile.discovery = discovery
  profile.edgar = { ciks: [{ cik: normalizeCik(draft.cik), ticker: draft.ticker.trim().toUpperCase() }], forms: draft.forms }
  return JSON.stringify(profile)
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

export function kindLabel(kind: NipSourceKind): string {
  return KIND_LABELS[kind]
}

export function AddSourceForm({ onSubmitted, scraperSites = [] }: { onSubmitted: () => Promise<void>; scraperSites?: ScraperSiteInventory[] }) {
  const [kind, setKind] = useState<NipSourceKind>('podcast')
  const [sourceId, setSourceId] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [locator, setLocator] = useState('')
  const [pollIntervalMinutes, setPollIntervalMinutes] = useState('')
  const [selectedProfileId, setSelectedProfileId] = useState('')
  const [rightsStatement, setRightsStatement] = useState('')
  const [topics, setTopics] = useState('')
  const [perScanLimit, setPerScanLimit] = useState('3')
  const [confirmed, setConfirmed] = useState(false)
  const [edgar, setEdgar] = useState<EdgarDraft>(defaultEdgarDraft)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const needsLocator = kind !== 'local_document' && kind !== 'other'
  const isPodcast = kind === 'podcast'
  const isEdgar = selectedProfileId === 'edgar'
  const prefillProfiles = scraperSites.filter((site) => site.enabled && site.kind.toLowerCase() === 'podcast' && site.feed_url)
  const cikValid = /^\d{10}$/.test(normalizeCik(edgar.cik))
  const formsValid = edgar.forms.length > 0 && edgar.forms.every((form) => EDGAR_FORMS.includes(form as typeof EDGAR_FORMS[number]))

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setMessage(null)
    try {
      if (isEdgar && (!cikValid || !formsValid)) throw new Error('EDGAR requires a 10-digit CIK and at least one supported form: 8-K, 10-Q, or 10-K.')
      const id = sourceId.trim()
      const profileJson = isEdgar ? edgarProfileJson(id, edgar) : null
      await narrativeRepository.createSource({ sourceId: id, kind: isEdgar ? 'other' : kind, displayName: displayName.trim(), locator: isEdgar ? edgar.apiUrl : locator.trim() || null, pollIntervalMinutes: Number(pollIntervalMinutes) || undefined, rightsStatement, userConfirmedRights: confirmed, topics: topics.split(',').map((topic) => topic.trim()).filter(Boolean), perScanLimit: Number(perScanLimit) || undefined })
      if (profileJson) {
        try { await scraperApi.createCanonicalSiteProfile(profileJson) } catch (createReason) {
          const detail = messageOf(createReason)
          if (!/already exists|revision conflict|duplicate/i.test(detail)) throw createReason
          const profile = JSON.parse(profileJson) as Record<string, unknown>
          await scraperApi.saveCanonicalSiteProfile({ sourceId: id, siteKind: 'api', profileSchemaVersion: 1, enabled: profile.enabled === true, profileJson })
        }
      }
      setMessage(isEdgar
        ? `SEC EDGAR source ${id} created: ${edgar.ticker.toUpperCase()} · CIK ${normalizeCik(edgar.cik)} · forms ${edgar.forms.join(', ')} · profile revision created. Open Workers & schedules to attach and run it.`
        : isPodcast && selectedProfileId ? `Approved source ${id} created from profile ${selectedProfileId}.` : isPodcast ? 'Podcast source registered through NIP.' : 'Source registered through NIP. No fetch ran for this kind yet.')
      setSourceId(''); setDisplayName(''); setLocator(''); setPollIntervalMinutes(''); setSelectedProfileId(''); setRightsStatement(''); setTopics(''); setConfirmed(false); setEdgar(defaultEdgarDraft())
      await onSubmitted()
    } catch (reason) { setMessage(messageOf(reason)) } finally { setSubmitting(false) }
  }

  return <PanelCard title="Add source and worker profile" subtitle="Choose a predefined profile to create the approved source and connect it to the canonical worker catalog" collapsible={false} bodyClassName="narrative-card-body">
    <form className="space-y-2" onSubmit={submit} data-testid="add-source-form">
      <label className="block text-[10px] text-muted">Source kind<select className="w-full" aria-label="Source kind" value={kind} onChange={(event) => { setKind(event.target.value as NipSourceKind); setSelectedProfileId('') }} data-testid="source-kind">{KIND_OPTIONS.map((option) => <option key={option} value={option}>{kindLabel(option)}</option>)}</select></label>
      {isPodcast && prefillProfiles.length ? <label className="block text-[10px] text-muted">Start from enabled worker profile<select className="w-full" aria-label="Start from worker profile" value={selectedProfileId} onChange={(event) => { const profileId = event.target.value; setSelectedProfileId(profileId); const profile = prefillProfiles.find((site) => site.site_id === profileId); if (profile?.feed_url) { setSourceId(profile.site_id); setDisplayName(profile.display_name); setLocator(profile.feed_url); setPollIntervalMinutes(String(profile.poll_interval_min)) } }} data-testid="source-profile-prefill"><option value="">Choose a profile to copy its metadata…</option>{prefillProfiles.map((profile) => <option key={profile.site_id} value={profile.site_id}>{profile.display_name} · {profile.site_id}</option>)}</select></label> : null}
      {kind === 'other' ? <label className="block text-[10px] text-muted">Predefined source profile<select className="w-full" aria-label="Predefined source profile" value={selectedProfileId} onChange={(event) => { const profileId = event.target.value; setSelectedProfileId(profileId); if (profileId === 'edgar') { setSourceId('edgar-nvda'); setDisplayName('SEC EDGAR NVDA filings'); setPollIntervalMinutes('60'); setEdgar(defaultEdgarDraft()) } }}><option value="">Choose a profile…</option><option value="edgar">SEC EDGAR</option></select></label> : null}
      {isEdgar ? <div className="space-y-2 rounded border p-2" data-testid="edgar-fields"><label className="block text-[10px] text-muted">Ticker<input className="w-full" aria-label="EDGAR ticker" value={edgar.ticker} onChange={(event) => setEdgar({ ...edgar, ticker: event.target.value.toUpperCase() })} required /></label><label className="block text-[10px] text-muted">CIK (normalized to 10 digits)<input className="w-full" aria-label="EDGAR CIK" inputMode="numeric" value={edgar.cik} onChange={(event) => setEdgar({ ...edgar, cik: event.target.value })} required /><span>{cikValid ? 'Valid CIK' : 'CIK must contain 10 digits after normalization.'}</span></label><fieldset><legend className="text-[10px] text-muted">Allowed filing forms</legend>{EDGAR_FORMS.map((form) => <label key={form} className="mr-2 text-[10px]"><input type="checkbox" checked={edgar.forms.includes(form)} onChange={(event) => setEdgar({ ...edgar, forms: event.target.checked ? [...edgar.forms, form] : edgar.forms.filter((current) => current !== form) })} /> {form}</label>)}</fieldset><label className="block text-[10px] text-muted">SEC submissions API endpoint<input className="w-full" aria-label="EDGAR API endpoint" type="url" value={edgar.apiUrl} onChange={(event) => setEdgar({ ...edgar, apiUrl: event.target.value })} required /></label><p className="text-[10px] text-muted">Acquisition reads this submissions endpoint, then fetches each filing's SEC Archives primary document URL. SEC-compliant User-Agent behavior is managed by fina-scraper.</p></div> : null}
      <input className="w-full" aria-label="Source ID" value={sourceId} onChange={(event) => setSourceId(event.target.value)} placeholder="Source ID" required />
      <input className="w-full" aria-label={isPodcast ? 'Show name' : 'Display name'} value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder={isPodcast ? 'Show name' : 'Source name'} required />
      {!isEdgar ? <input className="w-full" aria-label={isPodcast ? 'Podcast feed URL' : 'Source locator'} type="url" value={locator} onChange={(event) => setLocator(event.target.value)} placeholder={isPodcast ? 'https://example.com/feed.xml' : 'https://example.com/source'} required={needsLocator} /> : null}
      <input className="w-full" aria-label="Poll interval (minutes)" type="number" min={1} value={pollIntervalMinutes} onChange={(event) => setPollIntervalMinutes(event.target.value)} placeholder="Poll interval (minutes)" />
      <textarea className="w-full" aria-label="Rights statement" value={rightsStatement} onChange={(event) => setRightsStatement(event.target.value)} placeholder="Describe your rights to access and retain this source." rows={2} required />
      <input className="w-full" aria-label="Topics" value={topics} onChange={(event) => setTopics(event.target.value)} placeholder="Topics (comma separated)" />
      <input className="w-full" aria-label="Per-scan limit" type="number" min={1} max={10} value={perScanLimit} onChange={(event) => setPerScanLimit(event.target.value)} />
      <label className="flex items-start gap-2 text-[11px] text-muted"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} required /><span>I confirm access and retention rights for this source.</span></label>
      <Button type="submit" size="sm" disabled={submitting || !confirmed || (isEdgar && (!cikValid || !formsValid))}>{submitting ? 'Saving…' : isEdgar ? 'Create SEC EDGAR source' : isPodcast && selectedProfileId ? 'Approve source and connect profile' : isPodcast ? 'Approve and sync' : 'Register source'}</Button>
      {message ? <p className="text-[10px] text-muted" role="status">{message}</p> : null}
    </form>
  </PanelCard>
}

export function EditSourceForm({ source, onDone, onChanged }: { source: NipSource; onDone: () => void; onChanged: () => Promise<void> }) {
  const [displayName, setDisplayName] = useState(source.display_name)
  const [locator, setLocator] = useState(source.locator ?? '')
  const [rightsStatement, setRightsStatement] = useState(source.rights_statement ?? '')
  const [topics, setTopics] = useState(source.topics.join(', '))
  const [perScanLimit, setPerScanLimit] = useState(String(source.per_scan_limit))
  const [pollIntervalMinutes, setPollIntervalMinutes] = useState(String(source.poll_interval_minutes))
  const [sync, setSync] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setMessage(null)
    try {
      await narrativeRepository.nip.updateSource({
        sourceId: source.source_id,
        displayName: displayName.trim(),
        locator: locator.trim(),
        rightsStatement,
        topics: topics.split(',').map((topic) => topic.trim()).filter(Boolean),
        perScanLimit: Number(perScanLimit) || undefined,
        pollIntervalMinutes: Number(pollIntervalMinutes) || undefined,
        sync,
      })
      await onChanged()
      onDone()
    } catch (reason) {
      setMessage(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="mt-2 space-y-2 border-t border-line pt-2" onSubmit={save} data-testid={`edit-source-${source.source_id}`}>
      <input className="w-full" aria-label="Display name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} required />
      <input className="w-full" aria-label="Source locator" type="url" value={locator} onChange={(event) => setLocator(event.target.value)} />
      <textarea className="w-full" aria-label="Rights statement" value={rightsStatement} onChange={(event) => setRightsStatement(event.target.value)} rows={2} />
      <input className="w-full" aria-label="Topics" value={topics} onChange={(event) => setTopics(event.target.value)} />
      <input className="w-full" aria-label="Per-scan limit" type="number" min={1} max={10} value={perScanLimit} onChange={(event) => setPerScanLimit(event.target.value)} />
      <input className="w-full" aria-label="Poll interval (minutes)" type="number" min={0} value={pollIntervalMinutes} onChange={(event) => setPollIntervalMinutes(event.target.value)} />
      {source.kind === 'podcast' ? <label className="flex items-center gap-2 text-[10px] text-muted"><input type="checkbox" checked={sync} onChange={(event) => setSync(event.target.checked)} /> Refresh the corrected feed now</label> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      {message ? <p className="text-[10px] text-red-600" role="alert">{message}</p> : null}
    </form>
  )
}

export function SourceRegistry({ sources, subscriptions = [], scraperSites = [], scraperSchedules = [], scraperInventoryKnown = false, onChanged }: { sources: NipSource[]; subscriptions?: NipPodcastSubscription[]; scraperSites?: ScraperSiteInventory[]; scraperSchedules?: ScraperSchedule[]; scraperInventoryKnown?: boolean; onChanged: () => Promise<void> }) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showRemoved, setShowRemoved] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const visible = sources.filter((source) => showRemoved || source.state !== 'removed')
  const subscriptionBySource = new Map(subscriptions.map((subscription) => [subscription.source_id, subscription]))
  const ownershipFor = (source: NipSource) => narrativeRepository.resolveSourceOwnership({
    source,
    subscription: subscriptionBySource.get(source.source_id),
    scraperSchedules,
    scraperSites,
    scraperInventoryKnown,
  })

  const change = async (source: NipSource, state: 'active' | 'paused' | 'removed') => {
    setBusyId(source.source_id)
    setMessage(null)
    try {
      const ownership = ownershipFor(source)
      await narrativeRepository.setSourceLifecycle({ ownership, subscription: subscriptionBySource.get(source.source_id) }, state)
      await onChanged()
    } catch (reason) {
      setMessage(messageOf(reason))
    } finally {
      setBusyId(null)
    }
  }

  const remove = async (source: NipSource) => {
    setBusyId(source.source_id)
    setMessage(null)
    try {
      const ownership = ownershipFor(source)
      await narrativeRepository.deleteSource({ ownership })
      await onChanged()
    } catch (reason) {
      setMessage(messageOf(reason))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <PanelCard
      title="Sources"
      subtitle="Every approved source kind · rights, lifecycle and bounded scan caps"
      collapsible={false}
      actions={<label className="flex items-center gap-1 text-[10px] text-muted"><input type="checkbox" checked={showRemoved} onChange={(event) => setShowRemoved(event.target.checked)} data-testid="show-removed" /> Removed</label>}
      bodyClassName="narrative-card-body"
    >
      <div className="space-y-2" data-testid="source-registry">
        {visible.length ? visible.map((source) => (
          <div className="evidence-card" key={source.source_id} data-testid={`source-row-${source.source_id}`}>
            {(() => {
              const ownership = ownershipFor(source)
              const canEdit = ownership.owner === 'nip-engine' && ownership.writable
              return <>
            <div className="flex items-center justify-between gap-2">
              <strong className="min-w-0 truncate text-xs text-main">{source.display_name}</strong>
              <span className="flex gap-1"><span className="narrative-chip">{kindLabel(source.kind)}</span><span className="narrative-chip" data-testid={`source-owner-${source.source_id}`}>{ownership.owner}</span></span>
            </div>
            <p className="mt-1 truncate text-[10px] text-muted" title={source.locator ?? undefined}>{source.locator ?? 'No locator (local reference)'}</p>
            <div className="mt-1 flex flex-wrap items-center gap-1 text-[10px] text-muted">
              <span className="narrative-chip" data-testid={`source-state-${source.source_id}`}>{source.state}</span>
              <span className="narrative-chip">rights {source.rights_status}</span>
              <span className="narrative-chip">{source.per_scan_limit}/scan</span>
              <span>{source.event_count} events · {source.episode_count} episodes</span>
            </div>
            {source.topics.length ? <p className="mt-1 text-[10px] text-muted">Topics: {source.topics.join(' · ')}</p> : null}
            <div className="mt-2 flex flex-wrap gap-1">
              <Button size="sm" variant="outline" disabled={busyId === source.source_id || source.state === 'removed' || !canEdit} onClick={() => setEditingId(editingId === source.source_id ? null : source.source_id)}>Edit</Button>
              {source.state === 'active'
                ? <Button size="sm" variant="outline" disabled={busyId === source.source_id || !ownership.writable} onClick={() => void change(source, 'paused')}>Pause</Button>
                : source.state === 'paused'
                  ? <Button size="sm" variant="outline" disabled={busyId === source.source_id || !ownership.writable} onClick={() => void change(source, 'active')}>Resume</Button>
                  : <Button size="sm" variant="outline" disabled={busyId === source.source_id || !ownership.writable} onClick={() => void change(source, 'active')}>Restore</Button>}
              {source.state !== 'removed' ? <Button size="sm" variant="ghost" disabled={busyId === source.source_id || !ownership.writable} onClick={() => void change(source, 'removed')}>Remove</Button> : null}
              <Button size="sm" variant="ghost" disabled={busyId === source.source_id || source.event_count > 0 || !canEdit} title={source.event_count > 0 ? 'Sources with retained events must be marked removed' : !canEdit ? 'Source owner is not verified as NIP' : 'Delete source'} onClick={() => void remove(source)}>Delete</Button>
            </div>
            {editingId === source.source_id && canEdit ? <EditSourceForm source={source} onDone={() => setEditingId(null)} onChanged={onChanged} /> : null}
              </>
            })()}
          </div>
        )) : <p className="text-[11px] text-muted">No sources registered. Add a podcast, company meeting, filing, Reddit/X reference or local document after reviewing access and retention rights.</p>}
        {message ? <p className="text-[10px] text-red-600" role="alert">{message}</p> : null}
      </div>
    </PanelCard>
  )
}
