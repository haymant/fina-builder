import { useEffect, useMemo, useState } from 'react'
import { Star } from 'lucide-react'
import { safeLoad } from 'js-yaml'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import type { NipPodcastSubscription, NipEvent, NipSource, NipSourceKind } from '../types'
import type { ScraperSchedule, ScraperSiteInventory, ScraperStorage } from '../scraperTypes'
import { narrativeRepository } from '../repository'
import { matchesAllFilterWords, searchText } from '../filtering'
import { AddSourceForm, EditSourceForm, KIND_LABELS, kindLabel } from './SourceRegistry'
import { scraperApi } from '../scraperApi'

const FAVOURITES_KEY = 'fina.nip.source-favourites.v1'
const SOURCE_FILTER_KEY = 'fina.nip.source-filter.v1'
const BUNDLED_SITE_CONFIGS = import.meta.glob<string>('../../../../modules/fina-scraper/sites/*.{yaml,yml}', {
  eager: true,
  query: '?raw',
  import: 'default',
})

function parseCompleteSiteConfig(text: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (jsonReason) {
    try {
      parsed = safeLoad(text)
    } catch (yamlReason) {
      const detail = yamlReason instanceof Error ? yamlReason.message : String(jsonReason)
      throw new Error(`Invalid JSON or YAML: ${detail}`)
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Profile must be a complete object, not a scalar or array.')
  }
  return JSON.stringify(parsed, null, 2)
}

function loadFavourites(): Set<string> {
  try {
    const raw = localStorage.getItem(FAVOURITES_KEY)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}

function saveFavourites(favourites: Set<string>): void {
  try {
    localStorage.setItem(FAVOURITES_KEY, JSON.stringify([...favourites]))
  } catch {
    /* favourites are a convenience; losing them is not an error */
  }
}

const KIND_GROUPS: Array<{ id: string; label: string; kinds: NipSourceKind[] }> = [
  { id: 'podcast', label: 'Podcast', kinds: ['podcast'] },
  { id: 'meeting', label: 'Company meeting', kinds: ['company_meeting'] },
  { id: 'filing', label: 'Filing', kinds: ['filing'] },
  { id: 'news-api', label: 'News + API', kinds: ['reddit', 'x', 'web'] },
  { id: 'other', label: 'Other', kinds: ['local_document', 'other'] },
]

function kindGroupOf(kind: NipSourceKind): string {
  return KIND_GROUPS.find((group) => group.kinds.includes(kind))?.id ?? 'other'
}

type SourceFilter = 'all' | 'active' | 'paused' | 'errors' | 'removed'
type SourceSort = 'name' | 'last-checked' | 'errors'

function loadSourceFilter(): SourceFilter {
  try {
    const saved = localStorage.getItem(SOURCE_FILTER_KEY)
    return saved === 'all' || saved === 'active' || saved === 'paused' || saved === 'errors' || saved === 'removed' ? saved : 'all'
  } catch {
    return 'all'
  }
}

function bundledSiteInventory(): ScraperSiteInventory[] {
  return Object.values(BUNDLED_SITE_CONFIGS).flatMap((yaml) => {
    try {
      const config = safeLoad(yaml)
      if (!config || typeof config !== 'object' || Array.isArray(config)) return []
      const values = config as Record<string, unknown>
      const discovery = values.discovery && typeof values.discovery === 'object' && !Array.isArray(values.discovery)
        ? values.discovery as Record<string, unknown>
        : {}
      if (typeof values.id !== 'string' || typeof values.name !== 'string' || typeof values.kind !== 'string') return []
      const feedUrl = discovery.feed_url ?? discovery.rss
      return [{
        site_id: values.id,
        display_name: values.name,
        kind: values.kind,
        enabled: values.enabled === true,
        poll_interval_min: typeof discovery.poll_interval_min === 'number' ? discovery.poll_interval_min : 60,
        feed_url: typeof feedUrl === 'string' ? feedUrl : null,
        source_seed_status: 'bundled_template',
        schedule_seed_status: 'not_reported',
        credential_status: 'not_reported',
      }]
    } catch {
      return []
    }
  }).sort((a, b) => a.site_id.localeCompare(b.site_id))
}

const BUNDLED_SITE_INVENTORY = bundledSiteInventory()

function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function inventoryStatus(value: string | null | undefined): string {
  return value ? value.replaceAll('_', ' ') : 'not reported'
}

export function SourcesView({
  sources,
  subscriptions,
  events,
  scraperSchedules,
  siteInventory = [],
  scraperInventoryKnown = false,
  storage = null,
  searchFilter = '',
  onChanged,
  onCountsChange,
}: {
  sources: NipSource[]
  subscriptions: NipPodcastSubscription[]
  events: NipEvent[]
  scraperSchedules: ScraperSchedule[]
  siteInventory?: ScraperSiteInventory[]
  scraperInventoryKnown?: boolean
  storage?: ScraperStorage | null
  searchFilter?: string
  onChanged: () => Promise<void>
  onCountsChange?: (counts: { registeredSources: number; workerProfiles: number }) => void
}) {
  const [filter, setFilter] = useState<SourceFilter>(loadSourceFilter)
  const [sort, setSort] = useState<SourceSort>('name')
  const [favourites, setFavourites] = useState<Set<string>>(loadFavourites)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [drawerId, setDrawerId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [messageIsError, setMessageIsError] = useState(false)
  const [profileEditId, setProfileEditId] = useState<string | null>(null)
  const [profileRevision, setProfileRevision] = useState<string | null>(null)
  const [profileDraft, setProfileDraft] = useState<string | null>(null)
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileMessage, setProfileMessage] = useState<string | null>(null)
  const [profileMessageIsError, setProfileMessageIsError] = useState(false)
  const [sourceTab, setSourceTab] = useState<'sources' | 'profiles'>('sources')
  const displayedSiteInventory = useMemo(
    () => siteInventory.length > 0 ? siteInventory : BUNDLED_SITE_INVENTORY,
    [siteInventory],
  )
  useEffect(() => {
    onCountsChange?.({ registeredSources: sources.length, workerProfiles: displayedSiteInventory.length })
  }, [sources.length, displayedSiteInventory.length, onCountsChange])

  const startCreateProfile = () => {
    setProfileEditId('__new__')
    setProfileRevision(null)
    setProfileMessage(null)
    setProfileMessageIsError(false)
    setProfileDraft(JSON.stringify({
      id: 'new-site', name: 'New site', kind: 'rss', base_url: 'https://example.com/', enabled: false,
      notes: null, full_text: false,
      discovery: { rss: 'https://example.com/feed.xml', sitemap: null, feed_url: null, article_url: null, api_url: null, poll_interval_min: 60 },
      politeness: { delay_ms: 1000, max_concurrency: 2, respect_robots_txt: true, user_agent: null },
      extraction: { strategy_order: ['rss', 'json_ld', 'html', 'headless', 'transcript', 'asr'], list_selector: null, title_selector: null, audio_selector: null, transcript_selector: null, transcript_url_pattern: null, drop_selectors: [], keep_links: false },
      asr: null, nlp: null, alpaca: null, bars: null, edgar: null,
    }, null, 2))
  }

  const subscriptionBySource = useMemo(
    () => new Map(subscriptions.map((subscription) => [subscription.source_id, subscription])),
    [subscriptions],
  )
  useEffect(() => {
    try { localStorage.setItem(SOURCE_FILTER_KEY, filter) } catch { /* filter preference is optional */ }
  }, [filter])
  const ownershipBySource = useMemo(() => new Map(sources.map((source) => [source.source_id, narrativeRepository.resolveSourceOwnership({
    source,
    subscription: subscriptionBySource.get(source.source_id),
    scraperSchedules,
    scraperSites: displayedSiteInventory,
    scraperInventoryKnown,
  })])), [sources, subscriptionBySource, scraperSchedules, displayedSiteInventory, scraperInventoryKnown])
  const bindingCandidateSiteCount = displayedSiteInventory.filter((site) => site.kind.toLowerCase() === 'podcast' && site.enabled).length
  const visibleSiteInventory = displayedSiteInventory.filter((site) => matchesAllFilterWords(searchText(
    site.site_id, site.display_name, site.kind, site.enabled ? 'enabled' : 'disabled', site.poll_interval_min,
    site.feed_url, site.source_seed_status, site.schedule_seed_status, site.credential_status,
  ), searchFilter))
  useEffect(() => { saveFavourites(favourites) }, [favourites])

  const openProfileEditor = async (siteId: string) => {
    setProfileEditId(siteId)
    setProfileDraft(null)
    setProfileRevision(null)
    setProfileMessage(null)
    setProfileMessageIsError(false)
    setProfileBusy(true)
    try {
      const result = await scraperApi.scrapeSiteProfile(siteId)
      const profile = result.profile
      if (!profile || !result.sha256) throw new Error('Worker returned no editable profile or revision hash.')
      setProfileRevision(result.sha256)
      setProfileDraft(JSON.stringify(profile, null, 2))
    } catch (reason) {
      setProfileMessage(reason instanceof Error ? reason.message : 'Profile settings could not be loaded.')
      setProfileMessageIsError(true)
    } finally { setProfileBusy(false) }
  }

  const saveProfile = async () => {
    const creating = profileEditId === '__new__'
    if (!profileEditId || !profileDraft || (!creating && !profileRevision)) return
    let normalizedProfile: string
    try {
      normalizedProfile = parseCompleteSiteConfig(profileDraft)
    } catch (reason) {
      setProfileMessage(reason instanceof Error ? reason.message : 'Profile JSON or YAML is invalid.')
      setProfileMessageIsError(true)
      return
    }
    setProfileBusy(true)
    setProfileMessage(null)
    setProfileMessageIsError(false)
    try {
      const validation = await scraperApi.validateSiteProfile(normalizedProfile)
      if (validation.status !== 'valid') throw new Error(validation.error ?? 'Profile validation failed.')
      if (creating) {
        const result = await scraperApi.createSiteProfile(normalizedProfile)
        setProfileMessage(`Created and validated ${result.site_id ?? 'new profile'}.`)
        await onChanged()
        setProfileEditId(null)
        return
      }
      const result = await scraperApi.saveSiteProfile({ siteId: profileEditId, expectedSha256: profileRevision!, profileJson: normalizedProfile })
      if (!result.sha256) throw new Error('Worker did not return the new profile revision hash.')
      setProfileRevision(result.sha256)
      setProfileMessage(`Saved and validated the complete ${profileEditId} profile. Backup: ${result.backup ?? 'created'}; settings apply to subsequent worker runs.`)
      await onChanged()
    } catch (reason) {
      setProfileMessage(reason instanceof Error ? reason.message : 'Profile settings could not be saved.')
      setProfileMessageIsError(true)
    } finally { setProfileBusy(false) }
  }

  const archiveProfile = async () => {
    if (!profileEditId || profileEditId === '__new__' || !profileRevision) return
    if (!window.confirm(`Archive scraper profile “${profileEditId}”? This removes it from the active inventory and moves its YAML to the managed _archive directory.`)) return
    setProfileBusy(true)
    try {
      await scraperApi.archiveSiteProfile({ siteId: profileEditId, expectedSha256: profileRevision, confirm: true })
      setProfileEditId(null)
      await onChanged()
    } catch (reason) {
      setProfileMessage(reason instanceof Error ? reason.message : 'Profile could not be archived.')
      setProfileMessageIsError(true)
    } finally { setProfileBusy(false) }
  }

  const filtered = useMemo(() => {
    const rows = sources.filter((source) => {
      if (filter === 'active' && source.state !== 'active') return false
      if (filter === 'paused' && source.state !== 'paused') return false
      if (filter === 'removed' && source.state !== 'removed') return false
      if (filter === 'errors') {
        const subscription = subscriptionBySource.get(source.source_id)
        if (!subscription?.last_error_code && (subscription?.consecutive_failures ?? 0) === 0) return false
      }
      if (!matchesAllFilterWords(searchText(source.display_name, source.locator, source.topics.join(' '), source.source_id, source.kind, source.state, source.rights_status, source.event_count, source.episode_count, source.poll_interval_minutes, subscriptionBySource.get(source.source_id)?.last_error_code, subscriptionBySource.get(source.source_id)?.consecutive_failures), searchFilter)) return false
      return true
    })
    const byName = (a: NipSource, b: NipSource) => a.display_name.localeCompare(b.display_name)
    const byErrors = (a: NipSource, b: NipSource) =>
      (subscriptionBySource.get(b.source_id)?.consecutive_failures ?? 0) - (subscriptionBySource.get(a.source_id)?.consecutive_failures ?? 0) || byName(a, b)
    const byLastChecked = (a: NipSource, b: NipSource) =>
      (subscriptionBySource.get(b.source_id)?.last_checked_at ?? '').localeCompare(subscriptionBySource.get(a.source_id)?.last_checked_at ?? '') || byName(a, b)
    const sorted = [...rows].sort(sort === 'errors' ? byErrors : sort === 'last-checked' ? byLastChecked : byName)
    // Favourites pin to the top of their group.
    return sorted.sort((a, b) => Number(favourites.has(b.source_id)) - Number(favourites.has(a.source_id)))
  }, [sources, filter, searchFilter, sort, favourites, subscriptionBySource])

  const groups = useMemo(() => {
    const map = new Map<string, NipSource[]>()
    for (const source of filtered) {
      const group = kindGroupOf(source.kind)
      if (!map.has(group)) map.set(group, [])
      map.get(group)!.push(source)
    }
    return KIND_GROUPS.filter((group) => map.has(group.id)).map((group) => ({ ...group, rows: map.get(group.id)! }))
  }, [filtered])

  const toggleFavourite = (sourceId: string) => {
    setFavourites((current) => {
      const next = new Set(current)
      if (next.has(sourceId)) next.delete(sourceId)
      else next.add(sourceId)
      return next
    })
  }

  const toggleSelected = (sourceId: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(sourceId)) next.delete(sourceId)
      else next.add(sourceId)
      return next
    })
  }

  const bulk = async (action: 'pause' | 'resume' | 'remove') => {
    const ids = [...selected]
    if (!ids.length) return
    setBusy(true)
    setMessage(null)
    setMessageIsError(false)
    try {
      const actions = ids.flatMap((id) => {
        const ownership = ownershipBySource.get(id)
        if (!ownership) return []
        return [{ ownership, subscription: subscriptionBySource.get(id) }]
      })
      const state = action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'removed'
      await narrativeRepository.setSourcesLifecycle(actions, state)
      setMessage(action === 'remove'
        ? `${actions.length} source${actions.length === 1 ? '' : 's'} marked removed and hidden from active lists. NIP retains them for audit; use Delete on a source with no retained events to permanently erase it.`
        : `${actions.length} source${actions.length === 1 ? '' : 's'} ${action === 'pause' ? 'paused' : 'resumed'} through NIP.`)
      setSelected(new Set())
      if (action === 'remove') setFilter('active')
      await onChanged()
    } catch (reason) {
      setMessageIsError(true)
      setMessage(reason instanceof Error ? reason.message : 'The bulk action failed.')
    } finally {
      setBusy(false)
    }
  }

  const removeSource = async (source: NipSource) => {
    const ownership = ownershipBySource.get(source.source_id)
    if (!ownership) return
    if (!window.confirm(`Remove “${source.display_name}” from active NIP sources? Retained events stay available for audit.`)) return
    setBusy(true)
    setMessage(null)
    setMessageIsError(false)
    try {
      await narrativeRepository.setSourceLifecycle({ ownership, subscription: subscriptionBySource.get(source.source_id) }, 'removed')
      setSelected((current) => { const next = new Set(current); next.delete(source.source_id); return next })
      setMessage(`Source “${source.display_name}” was marked removed and hidden from active lists.`)
      setFilter('active')
      await onChanged()
    } catch (reason) {
      setMessageIsError(true)
      setMessage(reason instanceof Error ? reason.message : 'The source could not be removed.')
    } finally {
      setBusy(false)
    }
  }

  const deleteSource = async (source: NipSource) => {
    if (source.event_count > 0) return
    if (!window.confirm(`Permanently delete “${source.display_name}”? This cannot be undone. Sources with retained events can only be marked removed.`)) return
    setBusy(true)
    setMessage(null)
    setMessageIsError(false)
    try {
      const ownership = ownershipBySource.get(source.source_id)
      if (!ownership) throw new Error('NIP source ownership could not be verified; nothing was deleted.')
      await narrativeRepository.deleteSource({ ownership, subscription: subscriptionBySource.get(source.source_id) })
      setSelected((current) => { const next = new Set(current); next.delete(source.source_id); return next })
      setFavourites((current) => { const next = new Set(current); next.delete(source.source_id); return next })
      if (drawerId === source.source_id) setDrawerId(null)
      setMessage(`Source “${source.display_name}” permanently deleted from NIP, including its podcast subscription.`)
      await onChanged()
    } catch (reason) {
      setMessageIsError(true)
      setMessage(reason instanceof Error ? reason.message : 'The NIP source could not be deleted.')
    } finally {
      setBusy(false)
    }
  }

  const drawerSource = drawerId ? sources.find((source) => source.source_id === drawerId) ?? null : null
  const drawerOwnership = drawerSource ? ownershipBySource.get(drawerSource.source_id) ?? null : null
  const drawerEvents = drawerSource ? events.filter((event) => event.source_id === drawerSource.source_id).slice(0, 5) : []
  const openSourceEditor = (sourceId: string) => setDrawerId(sourceId)

  return (
    <div className="space-y-3" data-testid="sources-view">
      <div className="narrative-subtabs" role="tablist" aria-label="Source sections">
        {([['sources', `Registered sources · ${sources.length}`], ['profiles', `Worker profiles · ${displayedSiteInventory.length}`]] as const).map(([tab, label]) => <button type="button" role="tab" aria-selected={sourceTab === tab} className={sourceTab === tab ? 'is-active' : ''} onClick={() => setSourceTab(tab)} key={tab} data-testid={`sources-tab-${tab}`} title={tab === 'sources' ? `${sources.length} registered sources` : `${displayedSiteInventory.length} worker profiles`}>{label}</button>)}
      </div>
      {sourceTab === 'sources' ? <PanelCard title="Registered sources" subtitle="NIP-owned source records; rights, status, and acquisition state" collapsible={false} bodyClassName="narrative-card-body" actions={<Button type="button" size="sm" onClick={() => setAddOpen(true)} data-testid="add-source-open">Add source</Button>}>
        <p className="mb-2 text-[10px] text-muted" data-testid="narrative-storage-paths">NIP_LAKE_DIR: <code>{storage?.lake_dir ?? 'loading'}</code> · derived NIP_DATA_DIR: <code>{storage?.data_dir ?? 'loading'}</code> · DuckDB and scraper Parquet remain separate stores; rows are not auto-imported.</p>
        <p className="mb-2 text-[10px] text-muted" data-testid="source-prefill-entry-hint">Predefined profiles from <code>modules/fina-scraper/sites/*.yaml</code> are listed in Worker profiles. Choose <strong>Add source</strong> to create the NIP source and connect its worker profile in one rights-confirmed action.</p>
        <p className="mb-2 text-[10px] text-muted" data-testid="source-run-now-hint">After setup, open <strong>Workers &amp; schedules</strong> to define cadence, run manually, and inspect jobs. The backend still records source identity, profile revision, and worker execution separately for auditability.</p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[11px] text-muted">Sort <select aria-label="Sort sources" value={sort} onChange={(event) => setSort(event.target.value as SourceSort)} data-testid="sources-sort"><option value="name">Name</option><option value="last-checked">Last checked</option><option value="errors">Error count</option></select></label>
        </div>
        <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label="Source filter">
          {(['all', 'active', 'paused', 'errors', 'removed'] as SourceFilter[]).map((option) => (
            <button key={option} type="button" className={`narrative-chip ${filter === option ? 'is-active' : ''}`} aria-pressed={filter === option} onClick={() => setFilter(option)} data-testid={`sources-filter-${option}`}>{option[0].toUpperCase()}{option.slice(1)}</button>
          ))}
          <span className="ml-auto text-[10px] text-muted">{filtered.length} of {sources.length} sources</span>
        </div>
        {selected.size ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded border border-line bg-panel p-2" data-testid="sources-bulk-bar">
            <span className="text-[11px] text-main">{selected.size} selected</span>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void bulk('pause')} data-testid="sources-bulk-pause">Pause</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void bulk('resume')} data-testid="sources-bulk-resume">Resume</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void bulk('remove')} data-testid="sources-bulk-remove">Remove</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
          </div>
        ) : null}
        {message ? <p className={`mt-2 text-[10px] ${messageIsError ? 'text-red-600' : 'text-muted'}`} role={messageIsError ? 'alert' : 'status'} data-testid="sources-action-message">{message}</p> : null}
        {groups.length ? groups.map((group) => (
          <section key={group.id} className="mt-3" data-testid={`sources-group-${group.id}`}>
            <button type="button" className="flex w-full items-center gap-2 text-left text-xs font-semibold text-main" aria-expanded={!collapsedGroups.has(group.id)} onClick={() => setCollapsedGroups((current) => { const next = new Set(current); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next })}>
              <span>{collapsedGroups.has(group.id) ? '▸' : '▾'}</span> {group.label} <span className="narrative-chip">{group.rows.length}</span>
            </button>
            {collapsedGroups.has(group.id) ? null : (
              <div className="mt-2 overflow-x-auto">
                <table className="narrative-table narrative-table-fixed narrative-source-table" data-testid={`sources-table-${group.id}`}>
                  <thead><tr><th aria-label="Select" /><th aria-label="Favourite" /><th>Name</th><th>Kind</th><th>Product authority</th><th>NIP state</th><th>NIP subscription health</th><th>NIP events</th><th>NIP episodes</th><th>Last checked</th><th>Next poll</th><th>Poll interval</th><th>Per-scan</th><th>Topics</th><th>Actions</th></tr></thead>
                  <tbody>
                    {group.rows.map((source) => {
                      const subscription = subscriptionBySource.get(source.source_id)
                      const ownership = ownershipBySource.get(source.source_id)!
                      const health = subscription?.last_error_code
                        ? `error ${subscription.last_error_code} · ${subscription.consecutive_failures} failure${subscription.consecutive_failures === 1 ? '' : 's'}`
                        : subscription ? 'ok' : 'no feed record'
                      return (
                        <tr key={source.source_id} data-testid={`source-table-row-${source.source_id}`} data-source-origin={ownership.persistedOrigin} data-native-reference={JSON.stringify(ownership.reference)} onClick={() => openSourceEditor(source.source_id)} className="cursor-pointer">
                          <td onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${source.display_name}`} checked={selected.has(source.source_id)} onChange={() => toggleSelected(source.source_id)} data-testid={`source-select-${source.source_id}`} /></td>
                          <td onClick={(event) => event.stopPropagation()}><button type="button" aria-label={`Favourite ${source.display_name}`} aria-pressed={favourites.has(source.source_id)} onClick={() => toggleFavourite(source.source_id)} data-testid={`source-favourite-${source.source_id}`}><Star size={13} fill={favourites.has(source.source_id) ? 'currentColor' : 'none'} /></button></td>
                          <td title={`${source.display_name} · ${source.locator ?? 'No locator'}`}><strong className="block truncate text-xs text-main">{source.display_name}</strong><span className="block truncate text-[10px] text-muted" title={source.locator ?? 'No locator'}>{source.locator ?? 'No locator'}</span></td>
                          <td title={kindLabel(source.kind)}>{kindLabel(source.kind)}</td>
                          <td title="NIP"><span className="narrative-chip" data-owner={ownership.owner} data-testid={`source-managed-by-${source.source_id}`}>NIP</span></td>
                          <td title={source.state}><span className="narrative-chip" data-testid={`source-state-${source.source_id}`}>{source.state}</span></td>
                          <td title={health} className={subscription?.last_error_code ? 'text-red-600' : undefined}>{health}</td>
                          <td title={String(source.event_count)}>{source.event_count}</td>
                          <td title={String(source.episode_count)}>{source.episode_count}</td>
                          <td title={formatDate(subscription?.last_checked_at)}>{formatDate(subscription?.last_checked_at)}</td>
                          <td title={formatDate(subscription?.next_poll_at)}>{formatDate(subscription?.next_poll_at)}</td>
                          <td title={`${source.poll_interval_minutes} min`}>{source.poll_interval_minutes} min</td>
                          <td title={`${source.per_scan_limit}/scan`}>{source.per_scan_limit}/scan</td>
                          <td title={source.topics.join(' · ') || '—'}>{source.topics.join(' · ') || '—'}</td>
                          <td onClick={(event) => event.stopPropagation()}><div className="flex gap-1"><Button type="button" className="shrink-0" size="sm" variant="outline" disabled={source.state === 'removed'} title={source.state === 'removed' ? 'Restore the source before editing' : 'Edit NIP source'} onClick={() => openSourceEditor(source.source_id)} aria-label={`Edit ${source.display_name}`} data-testid={`source-edit-${source.source_id}`}>Edit</Button>{source.state !== 'removed' ? <Button type="button" className="shrink-0" size="sm" variant="outline" disabled={busy} title="Mark this source removed while retaining its audit history" onClick={() => void removeSource(source)} aria-label={`Remove ${source.display_name}`} data-testid={`source-remove-${source.source_id}`}>Remove</Button> : null}<Button type="button" className="shrink-0" size="sm" variant="outline" disabled={busy || source.event_count > 0} title={source.event_count > 0 ? `Cannot permanently delete: ${source.event_count} retained NIP event${source.event_count === 1 ? '' : 's'} refer to this source. Use Remove to archive it.` : 'Permanently delete this source and its subscription'} onClick={() => void deleteSource(source)} aria-label={`Delete ${source.display_name}`} data-testid={`source-delete-${source.source_id}`}>Delete</Button></div></td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )) : sources.length === 0 ? (
          <div className="mt-3 rounded border border-line bg-panel p-3 text-[11px] text-muted" role="status" data-testid="sources-empty-state">
            <p><strong className="text-main">No NIP sources are registered yet.</strong> Use Add source above to register a feed with its rights statement and confirmation.</p>
            <p className="mt-1">A YAML profile defines how a worker acquires a source. Creating a source from a profile connects the two in one action; their backend records remain separate so rights, profile revisions, and jobs remain auditable.</p>
          </div>
        ) : <p className="mt-3 text-[11px] text-muted">No sources match the current search or filter.</p>}
      </PanelCard> : null}
      {sourceTab === 'profiles' ? <PanelCard title="Predefined worker profiles" subtitle="Loaded from modules/fina-scraper/sites/*.yaml · CRUD remains available" collapsible={false} bodyClassName="narrative-card-body" actions={<Button type="button" size="sm" onClick={startCreateProfile} data-testid="scraper-profile-create">Create profile</Button>}>
        <p className="text-[10px] text-muted">Each row is a source acquisition template: feed identity, extraction policy, cadence defaults, credentials, and seed status. Select one from Add source to create its approved source and connect it without a second binding screen. Editing still uses strict validation, revision guards, backups, and atomic YAML writes.</p>
        {siteInventory.length === 0 ? <p className="mt-1 text-[10px] text-amber-700" role="status" data-testid="scraper-inventory-fallback">The scraper status response returned no YAML sites; showing bundled module templates. User-added or archived profiles require a non-empty current scraper inventory to be reflected here.</p> : null}
        {(scraperInventoryKnown || displayedSiteInventory.length > 0) ? <p className="mt-1 text-[10px] text-muted" data-testid="worker-profile-eligibility">{bindingCandidateSiteCount} of {displayedSiteInventory.length} profiles are enabled podcast profiles available for source setup; all profiles remain visible for CRUD and diagnostics.</p> : null}
        {visibleSiteInventory.length ? (
          <div className="mt-2 overflow-x-auto">
            <table className="narrative-table narrative-table-fixed narrative-worker-table" data-testid="scraper-site-inventory">
              <thead><tr><th>Site</th><th>Kind</th><th>State</th><th>Interval</th><th>Feed URL</th><th>Source seed</th><th>Schedule seed</th><th>Credentials</th><th>Profile</th></tr></thead>
              <tbody>
                {visibleSiteInventory.map((site) => (
                  <tr key={site.site_id} data-testid={`scraper-inventory-row-${site.site_id}`}>
                    <td title={`${site.display_name} · ${site.site_id}`}><strong className="block truncate text-xs text-main">{site.display_name}</strong><span className="block truncate text-[10px] text-muted">{site.site_id}</span></td>
                    <td title={site.kind}><span className="block truncate" title={site.kind}>{site.kind}</span></td>
                    <td title={site.enabled ? 'enabled' : 'disabled'}><span className="narrative-chip" data-testid={`scraper-inventory-enabled-${site.site_id}`}>{site.enabled ? 'enabled' : 'disabled'}</span></td>
                    <td title={`${site.poll_interval_min} min`}><span className="block truncate" title={`${site.poll_interval_min} min`}>{site.poll_interval_min} min</span></td>
                    <td title={site.feed_url || '—'}><span className="block truncate" title={site.feed_url || '—'}>{site.feed_url || '—'}</span></td>
                    <td title={inventoryStatus(site.source_seed_status)}><span className="block truncate" title={inventoryStatus(site.source_seed_status)}>{inventoryStatus(site.source_seed_status)}</span></td>
                    <td title={inventoryStatus(site.schedule_seed_status)}><span className="block truncate" title={inventoryStatus(site.schedule_seed_status)}>{inventoryStatus(site.schedule_seed_status)}</span></td>
                    <td title={inventoryStatus(site.credential_status)}><span className="block truncate" title={inventoryStatus(site.credential_status)}>{inventoryStatus(site.credential_status)}</span></td>
                    <td><Button variant="outline" size="sm" onClick={() => void openProfileEditor(site.site_id)}>Edit profile</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : displayedSiteInventory.length ? <p className="mt-2 text-[11px] text-muted">No worker profiles match this search.</p> : <p className="mt-2 text-[11px] text-muted" data-testid="scraper-inventory-empty">No YAML site inventory was reported by this status response (it may be loading, unavailable, or from an older sidecar).</p>}
      </PanelCard> : null}
      {profileEditId ? (
        <div className="narrative-dialog-backdrop" data-testid="scraper-profile-editor" onMouseDown={() => { if (!profileBusy) setProfileEditId(null) }}>
          <div className="narrative-dialog" role="dialog" aria-modal="true" aria-label={`Edit scraper profile ${profileEditId}`} onMouseDown={(event) => event.stopPropagation()}>
            <header className="narrative-dialog-head">
              <div className="min-w-0"><p className="eyebrow">Worker-owned complete SiteConfig</p><h2 className="mt-1 truncate text-sm font-semibold text-main">{profileEditId === '__new__' ? 'Create profile' : profileEditId}</h2><p className="mt-1 text-[10px] text-muted">Complete versioned YAML or JSON representation · strict server validation · revision-guarded atomic YAML save with backup. The profile ID is immutable after creation.</p></div>
              <Button variant="ghost" size="sm" disabled={profileBusy} onClick={() => setProfileEditId(null)}>Close</Button>
            </header>
            <div className="narrative-dialog-body">
              {profileBusy && !profileDraft ? <p className="text-[11px] text-muted" role="status">Loading current profile settings…</p> : null}
              {profileDraft ? <label className="block text-[11px] text-main">Complete profile YAML or JSON<textarea className="narrative-input mt-1 min-h-[28rem] w-full font-mono text-[10px]" spellCheck={false} value={profileDraft} onChange={(event) => setProfileDraft(event.target.value)} data-testid="scraper-profile-json" /></label> : null}
              <p className="mt-3 text-[10px] text-muted">All schema sections are represented, including discovery, site kind, politeness, extraction strategies/selectors, ASR, NLP, Alpaca, bars, and EDGAR. Unknown fields are rejected; secret values are host-owned and must not be added to profiles.</p>
              {profileMessage ? <p className={`mt-3 text-[11px] ${profileMessageIsError ? 'text-red-600' : 'text-main'}`} role={profileMessageIsError ? 'alert' : 'status'}>{profileMessage}</p> : null}
              <div className="mt-3 flex justify-between gap-2"><Button variant="outline" size="sm" disabled={profileBusy || profileEditId === '__new__' || !profileRevision} onClick={() => void archiveProfile()}>Archive profile</Button><div className="flex gap-2"><Button variant="ghost" size="sm" disabled={profileBusy} onClick={() => setProfileEditId(null)}>Cancel</Button><Button variant="default" size="sm" disabled={profileBusy || !profileDraft || (profileEditId !== '__new__' && !profileRevision)} onClick={() => void saveProfile()}>{profileBusy ? 'Saving…' : profileEditId === '__new__' ? 'Validate and create' : 'Validate and save'}</Button></div></div>
            </div>
          </div>
        </div>
      ) : null}
      {addOpen ? (
        <div className="narrative-dialog-backdrop" data-testid="add-source-dialog" onMouseDown={() => setAddOpen(false)}>
          <div className="narrative-dialog" role="dialog" aria-modal="true" aria-label="Add a source" onMouseDown={(event) => event.stopPropagation()}>
            <div className="narrative-dialog-body">
              <AddSourceForm scraperSites={displayedSiteInventory} onSubmitted={async () => { await onChanged(); setAddOpen(false) }} />
              <Button variant="ghost" size="sm" onClick={() => setAddOpen(false)}>Close</Button>
            </div>
          </div>
        </div>
      ) : null}
      {drawerSource ? (
        <div className="narrative-dialog-backdrop" data-testid="source-drawer" onMouseDown={() => setDrawerId(null)}>
          <div className="narrative-dialog" role="dialog" aria-modal="true" aria-label={`Source ${drawerSource.display_name}`} onMouseDown={(event) => event.stopPropagation()}>
            <header className="narrative-dialog-head">
              <div className="min-w-0"><p className="eyebrow">Edit NIP source</p><h2 className="mt-1 truncate text-sm font-semibold text-main">{drawerSource.display_name}</h2><p className="mt-1 text-[10px] text-muted">This edits the NIP source record, not the scraper site YAML. {KIND_LABELS[drawerSource.kind]} · owner {drawerOwnership?.owner ?? 'unresolved'} · NIP state {drawerSource.state} · rights {drawerSource.rights_status}</p><code className="mt-1 block break-all text-[9px] text-muted">{drawerOwnership ? JSON.stringify(drawerOwnership.reference) : 'No resolved native reference'}</code></div>
              <Button variant="ghost" size="sm" onClick={() => setDrawerId(null)}>Close</Button>
            </header>
            <div className="narrative-dialog-body">
            {drawerSource.state === 'removed'
              ? <p className="mt-3 text-[11px] text-muted" role="status">This source is removed and cannot be edited. Restore it from the source row first; NIP rejects edits to removed sources.</p>
              : <EditSourceForm key={drawerSource.source_id} source={drawerSource} onDone={() => setDrawerId(null)} onChanged={onChanged} />}
            <dl className="narrative-provenance">
              <div><dt>Locator</dt><dd>{drawerSource.locator ?? 'No locator (local reference)'}</dd></div>
              <div><dt>Poll interval</dt><dd>{drawerSource.poll_interval_minutes} min</dd></div>
              <div><dt>Per-scan limit</dt><dd>{drawerSource.per_scan_limit}</dd></div>
              <div><dt>Topics</dt><dd>{drawerSource.topics.join(' · ') || '—'}</dd></div>
              <div><dt>Events / episodes</dt><dd>{drawerSource.event_count} / {drawerSource.episode_count}</dd></div>
            </dl>
            <p className="mt-3 text-[10px] text-muted">NIP owns this source record. Worker-profile association and stale/unbound status are shown in the NIP binding diagnostics; no scraper schedule is edited here.</p>
            <section className="mt-3"><h3 className="text-xs font-semibold text-main">Retained NIP events</h3>{drawerEvents.length ? <ul className="mt-1 space-y-1">{drawerEvents.map((event) => <li key={event.event_id} className="text-[11px] text-main">{event.source_native_id ?? event.event_id} · published {formatDate(event.times.published_at)}</li>)}</ul> : <p className="mt-1 text-[10px] text-muted">No retained NIP events for this source in the current page.</p>}</section>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
