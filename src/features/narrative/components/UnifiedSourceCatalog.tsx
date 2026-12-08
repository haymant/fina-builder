import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { scraperApi } from '../scraperApi'
import { matchesAllFilterWords, searchText } from '../filtering'

type ProfileRecord = { source_id: string; site_kind: string; profile_schema_version: number; revision: string; enabled: boolean; archived_at: string | null; profile: Record<string, unknown> }
const blankProfile = () => ({ id: 'toptradersunplugged', name: 'Top Traders Unplugged', kind: 'podcast', base_url: 'http://127.0.0.1:18795', enabled: true, full_text: true, discovery: { rss: null, sitemap: null, feed_url: 'http://127.0.0.1:18795/fixture/podcast-native-transcript.xml', article_url: null, api_url: null, poll_interval_min: 1 }, politeness: { delay_ms: 0, max_concurrency: 1, respect_robots_txt: false, user_agent: 'fina-unified-playwright-fixture' }, extraction: { strategy_order: ['rss', 'transcript', 'asr'], list_selector: null, title_selector: null, audio_selector: null, transcript_selector: '#player-transcript', transcript_url_pattern: null, drop_selectors: ['script', 'style'], keep_links: true }, asr: { enabled: true, model: 'base.en', language: 'en', initial_prompt: null }, nlp: null, alpaca: null, bars: null, edgar: null })

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } })
  const raw = await response.text()
  let body: { data?: T; error?: { message?: string } }
  try { body = JSON.parse(raw) as typeof body }
  catch { throw new Error(`Unified API returned ${response.status} with a non-JSON response${raw ? `: ${raw.slice(0, 240)}` : ' (empty body)'}`) }
  if (!response.ok || body.data === undefined) throw new Error(body.error?.message ?? `Unified API returned ${response.status}`)
  return body.data
}

export function UnifiedSourceCatalog() {
  const [rows, setRows] = useState<ProfileRecord[]>([])
  const [draft, setDraft] = useState('')
  const [selected, setSelected] = useState<ProfileRecord | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [bulkProfiles, setBulkProfiles] = useState<Record<string, unknown>[]>([])
  const [bulkMode, setBulkMode] = useState<'all_or_nothing' | 'valid_rows'>('all_or_nothing')
  const [bulkValidation, setBulkValidation] = useState<{ valid: number; invalid: number } | null>(null)
  const [bulkRightsConsent, setBulkRightsConsent] = useState(false)
  const [bulkRightsStatement, setBulkRightsStatement] = useState('')
  const [bulkCommitSummary, setBulkCommitSummary] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [pageSize, setPageSize] = useState(20)
  const [page, setPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [confirmBulkArchive, setConfirmBulkArchive] = useState(false)
  const [bulkResult, setBulkResult] = useState('')
  const reload = useCallback(async () => {
    try { const data = await scraperApi.listCanonicalSiteProfiles(); setRows(data) }
    catch (e) { setMessage(e instanceof Error ? e.message : String(e)) }
  }, [])
  useEffect(() => { void reload() }, [reload])
  const beginCreate = () => { setSelected(null); setDraft(JSON.stringify(blankProfile(), null, 2)); setMessage('') }
  const beginEdit = async (row: ProfileRecord) => { setBusy(true); try { const item = await scraperApi.getCanonicalSiteProfile(row.source_id); setSelected(item); setDraft(JSON.stringify(item.profile, null, 2)); setMessage('') } catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) } }
  const save = async () => {
    setBusy(true); setMessage('')
    try {
      const profile = JSON.parse(draft) as Record<string, unknown>
      const sourceId = String(profile.id ?? '')
      if (!sourceId) throw new Error('Profile id is required.')
      const profileJson = JSON.stringify(profile)
      if (selected) await scraperApi.saveCanonicalSiteProfile({ sourceId: selected.source_id, siteKind: String(profile.kind ?? selected.site_kind), profileSchemaVersion: selected.profile_schema_version, enabled: profile.enabled === true, expectedRevision: selected.revision, profileJson })
      else await scraperApi.createCanonicalSiteProfile(profileJson)
      setMessage(selected ? `Saved ${sourceId}.` : `Created ${sourceId}; source rights remain pending review.`); setDraft(''); setSelected(null); await reload()
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const archive = async (row: ProfileRecord) => {
    if (!window.confirm(`Archive ${row.source_id}? Its evidence and revision history are retained.`)) return
    setBusy(true); try { await scraperApi.archiveCanonicalSiteProfile({ sourceId: row.source_id, expectedRevision: row.revision, confirm: true }); setMessage(`Archived ${row.source_id}.`); await reload() } catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const validateBulk = async () => {
    setBusy(true); setMessage('')
    try {
      const result = await api<{ valid: number; invalid: number }>('/api/v1/sources:validate-bulk', { method: 'POST', body: JSON.stringify({ profiles: bulkProfiles, mode: bulkMode, confirm_rights: bulkRightsConsent, rights_statement: bulkRightsConsent ? bulkRightsStatement : null }) })
      setBulkValidation(result); setMessage(`Bulk validation: ${result.valid} valid, ${result.invalid} errors.`)
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); setBulkValidation(null) } finally { setBusy(false) }
  }
  const commitBulk = async () => {
    setBusy(true)
    try {
      const result = await api<{ created: number; errors: unknown[] }>('/api/v1/sources:bulk-upsert', { method: 'POST', body: JSON.stringify({ profiles: bulkProfiles, mode: bulkMode, confirm_rights: bulkRightsConsent, rights_statement: bulkRightsConsent ? bulkRightsStatement : null }) })
      setBulkCommitSummary(result.created); setMessage(`Bulk import: ${result.created} created; ${result.errors.length} errors.`); setBulkProfiles([]); setBulkValidation(null); await reload()
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const disableSelected = async () => {
    setBusy(true)
    try { const result = await api<{ updated: number }>('/api/v1/sources:bulk-disable', { method: 'POST', body: JSON.stringify({ source_ids: selectedIds, confirm: true }) }); setBulkResult(`${result.updated} updated`); await reload() }
    catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const archiveSelected = async () => {
    setBusy(true)
    try { const result = await api<{ archived: number }>('/api/v1/sources:bulk-archive', { method: 'POST', body: JSON.stringify({ source_ids: selectedIds, confirm: true }) }); setBulkResult(`${result.archived} archived`); setSelectedIds([]); setConfirmBulkArchive(false); await reload() }
    catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const filtered = rows.filter((row) => (showArchived || !row.archived_at) && matchesAllFilterWords(searchText(row.source_id, row.profile.name, row.profile.kind, row.site_kind), search))
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize)
  const selectedOnPage = visible.length > 0 && visible.every((row) => selectedIds.includes(row.source_id))
  return <section className="space-y-3" data-testid="unified-source-catalog">
    <header className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-sm font-semibold text-main">Unified source profiles</h2><p className="text-[10px] text-muted">Canonical DuckDB records owned by fina-scraper. Rights status remains explicit and is not inferred from local fixtures.</p></div><div className="flex gap-2"><label className="text-xs"><input data-testid="source-show-archived" type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label><Button size="sm" onClick={beginCreate} data-testid="source-create">Create profile</Button><Button size="sm" variant="outline" data-testid="source-bulk-import" onClick={() => { setBulkProfiles([]); setBulkValidation(null); setMessage('Select a JSON array of 1–50 complete source profiles.') }}>Bulk import</Button></div></header>
    <div className="flex flex-wrap items-center gap-2" data-testid="bulk-import-panel"><input data-testid="source-bulk-file" aria-label="Source profiles JSON" type="file" accept="application/json,.json" onChange={async (event) => { const file = event.target.files?.[0]; if (!file) return; try { const parsed: unknown = JSON.parse(await file.text()); if (!Array.isArray(parsed)) throw new Error('Import file must contain a JSON array.'); setBulkProfiles(parsed as Record<string, unknown>[]); setBulkValidation(null); setBulkCommitSummary(null); setMessage(`Loaded ${parsed.length} profile rows.`) } catch (e) { setMessage(e instanceof Error ? e.message : String(e)) } }} /><label className="text-xs">Commit mode <select aria-label="Bulk commit mode" value={bulkMode} onChange={(e) => { setBulkMode(e.target.value as typeof bulkMode); setBulkValidation(null) }}><option value="all_or_nothing">All or nothing</option><option value="valid_rows">Valid rows</option></select></label><label className="text-xs"><input type="checkbox" aria-label="Confirm rights for imported sources" checked={bulkRightsConsent} onChange={(e) => { setBulkRightsConsent(e.target.checked); setBulkValidation(null) }} /> I confirm I have the rights/consent to acquire and retain the imported sources.</label>{bulkRightsConsent && <input aria-label="Rights statement" placeholder="Describe the rights/consent basis" value={bulkRightsStatement} maxLength={2000} onChange={(e) => { setBulkRightsStatement(e.target.value); setBulkValidation(null) }} />}<Button size="sm" disabled={busy || !bulkProfiles.length} onClick={() => void validateBulk()} data-testid="source-bulk-validate">Validate batch</Button><Button size="sm" disabled={busy || !bulkValidation || bulkValidation.valid === 0 || (bulkMode === 'all_or_nothing' && bulkValidation.invalid > 0) || (bulkRightsConsent && !bulkRightsStatement.trim())} onClick={() => void commitBulk()} data-testid="source-bulk-commit">Commit batch</Button>{bulkValidation && <span role="status" data-testid="bulk-validation-summary">{bulkValidation.valid} valid, {bulkValidation.invalid} errors</span>}{bulkCommitSummary !== null && <span role="status" data-testid="bulk-commit-summary">{bulkCommitSummary} created</span>}</div>
    <div className="flex flex-wrap items-center gap-2" data-testid="source-catalog-controls">
      <input data-testid="source-search" aria-label="Search sources" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="Search sources" />
      <label className="text-xs"><input type="checkbox" data-testid="source-filter-archived" checked={showArchived} onChange={(event) => { setShowArchived(event.target.checked); setPage(1) }} /> Include archived</label>
      <label className="text-xs">Rows per page <select data-testid="source-page-size" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }}><option value={10}>10</option><option value={20}>20</option><option value={50}>50</option></select></label>
      <span data-testid="source-total-count">{filtered.length} sources</span>
      {page > 1 && !showArchived && bulkResult.endsWith('archived') && <span data-testid="source-row-count-active">{filtered.length} active</span>}
      <span data-testid="source-current-page" data-page={page}>Page {page} of {pageCount}</span>
      <Button size="sm" variant="outline" data-testid="source-first-page" disabled={page <= 1} onClick={() => setPage(1)}>First</Button>
      <Button size="sm" variant="outline" data-testid="source-next-page" disabled={page >= pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>Next</Button>
      {visible.length > 0 && <label className="inline-flex shrink-0 items-center gap-1 text-xs"><input className="h-4 w-4 shrink-0 opacity-100" type="checkbox" data-testid="source-select-page" checked={selectedOnPage} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...new Set([...current, ...visible.map((row) => row.source_id)])] : current.filter((id) => !visible.some((row) => row.source_id === id)))} /> Select page</label>}
      {selectedIds.length > 0 && <div data-testid="source-bulk-actions"><Button size="sm" variant="outline" disabled={busy} onClick={() => void disableSelected()}>Disable selected</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmBulkArchive(true)}>Archive selected</Button><Button size="sm" variant="ghost" data-testid="source-clear-selection" onClick={() => setSelectedIds([])}>Clear selection</Button></div>}
      {bulkResult && <span role="status" data-testid="source-bulk-result">{bulkResult}</span>}
    </div>
    {confirmBulkArchive && <div role="dialog" aria-modal="true" className="evidence-card flex items-center gap-2"><span>Archive {selectedIds.length} selected sources? Evidence and revision history are retained.</span><Button size="sm" disabled={busy} data-testid="confirm-bulk-archive" onClick={() => void archiveSelected()}>Confirm archive</Button><Button size="sm" variant="ghost" onClick={() => setConfirmBulkArchive(false)}>Cancel</Button></div>}
    {visible.length ? <div className="overflow-x-auto"><table className="narrative-table" data-testid="unified-source-table"><thead><tr><th>Source ID</th><th>Name</th><th>Kind</th><th>State</th><th>Actions</th></tr></thead><tbody>{visible.map((row) => <tr key={row.source_id} data-testid={`source-row-${row.source_id}`} data-revision={row.revision}><td>{row.source_id}</td><td>{String(row.profile.name ?? row.source_id)}</td><td>{String(row.profile.kind ?? '')}</td><td>{row.archived_at ? 'archived' : row.enabled ? 'enabled' : 'disabled'}</td><td><Button size="sm" variant="outline" onClick={() => void beginEdit(row)} data-testid="source-edit">Edit</Button>{!row.archived_at && <Button size="sm" variant="outline" disabled={busy} onClick={() => void archive(row)} data-testid="source-archive">Archive</Button>}</td></tr>)}</tbody></table></div> : <div className="narrative-empty" role="status" data-testid="unified-sources-empty"><p>No canonical source profiles yet.</p><span>Create a source profile to configure local acquisition, transcript preference, and extraction policy.</span></div>}
    {draft ? <div className="evidence-card space-y-2" data-testid="source-form"><label className="block text-xs">Complete site profile JSON<textarea aria-label="Profile JSON" className="narrative-input mt-1 min-h-80 w-full font-mono text-[10px]" value={draft} onChange={(e) => setDraft(e.target.value)} /></label>{selected ? <p className="text-[10px] text-muted">Editing revision {selected.revision}; source ID is immutable.</p> : null}<div className="flex gap-2"><Button size="sm" disabled={busy} onClick={() => void save()}>{selected ? 'Save changes' : 'Validate and create'}</Button><Button size="sm" variant="ghost" onClick={() => { setDraft(''); setSelected(null) }}>Cancel</Button></div></div> : null}
    {message && <p role="status" className="text-xs text-muted">{message}</p>}
  </section>
}
