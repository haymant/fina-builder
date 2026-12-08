import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SourcesView } from '../components/SourcesView'
import type { NipEvent, NipPodcastSubscription, NipSource } from '../types'
import type { ScraperSchedule, ScraperSiteInventory } from '../scraperTypes'

const narrativeApiMock = vi.hoisted(() => ({
  setSourceState: vi.fn(async () => ({})),
  setPodcastSubscriptionState: vi.fn(async () => ({})),
  deleteSource: vi.fn(async (sourceId: string) => ({ source_id: sourceId, deleted: true })),
  listAcquisitionSourceBindings: vi.fn(async () => []),
}))
const scraperApiMock = vi.hoisted(() => ({
  scrapeTrigger: vi.fn(async () => ({})),
  scrapeSchedule: vi.fn(async () => ({})),
  scrapeSiteProfile: vi.fn(async () => ({ status: 'ok', sha256: 'revision-1', profile: { id: 'fina-site-a', name: 'TTU scraper podcast', kind: 'podcast', base_url: 'https://example.com/', enabled: true, discovery: { rss: 'https://example.com/feed.xml', poll_interval_min: 15 }, politeness: { delay_ms: 1500, max_concurrency: 2, respect_robots_txt: true }, extraction: { strategy_order: ['rss', 'transcript'], transcript_selector: '#player-transcript', drop_selectors: [] }, asr: { enabled: true, model: 'base.en', language: 'en', initial_prompt: 'trends' } } })),
  validateSiteProfile: vi.fn(async () => ({ status: 'valid' })),
  saveSiteProfile: vi.fn(async () => ({ status: 'updated', sha256: 'revision-2', site_id: 'fina-site-a', backup: 'profile.yaml.backup' })),
  createSiteProfile: vi.fn(async () => ({ status: 'created', sha256: 'revision-new', site_id: 'new-site' })),
  archiveSiteProfile: vi.fn(async () => ({ status: 'archived', site_id: 'fina-site-a' })),
  updateScrapeSiteProfile: vi.fn(async () => ({ status: 'updated', sha256: 'revision-2', site_id: 'fina-site-a', backup: 'profile.yaml.backup' })),
}))
vi.mock('../api', () => ({ narrativeApi: narrativeApiMock }))
vi.mock('../scraperApi', () => ({ scraperApi: scraperApiMock }))

const sources: NipSource[] = [
  { source_id: 'alpaca-news', kind: 'web', display_name: 'Alpaca News', locator: 'https://data.alpaca.markets', rights_status: 'confirmed', rights_statement: null, topics: ['NVDA'], state: 'active', poll_interval_minutes: 5, per_scan_limit: 10, notes: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', event_count: 12, episode_count: 0 },
  { source_id: 'ttu-podcast', kind: 'podcast', display_name: 'TTU Podcast', locator: 'https://example.com/feed.xml', rights_status: 'confirmed', rights_statement: null, topics: [], state: 'active', poll_interval_minutes: 60, per_scan_limit: 3, notes: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', event_count: 4, episode_count: 9 },
  { source_id: 'local-notes', kind: 'local_document', display_name: 'Local notes', locator: null, rights_status: 'confirmed', rights_statement: null, topics: [], state: 'removed', poll_interval_minutes: 0, per_scan_limit: 3, notes: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', event_count: 0, episode_count: 0 },
]
const subscriptions: NipPodcastSubscription[] = [
  { source_id: 'ttu-podcast', feed_url: 'https://example.com/feed.xml', show_name: 'TTU Podcast', rights_statement: '', rights_confirmed_at: '2026-11-20T00:00:00Z', state: 'active', last_checked_at: '2026-11-24T10:00:00Z', next_poll_at: '2026-11-24T11:00:00Z', last_error_code: 'FEED_500', consecutive_failures: 2 },
]
const schedules: ScraperSchedule[] = [
  { site_id: 'alpaca-news', poll_interval_min: 5, enabled: true, llm_daily_budget: 15, thesis_daily_budget: 3, last_run: null, next_run: null },
  { site_id: 'fina-site-a', poll_interval_min: 15, enabled: true, llm_daily_budget: 15, thesis_daily_budget: 3, last_run: null, next_run: null },
]
const siteInventory: ScraperSiteInventory[] = [
  { site_id: 'alpaca-news', display_name: 'Alpaca News', kind: 'news', enabled: true, poll_interval_min: 5, feed_url: null, source_seed_status: 'seeded', schedule_seed_status: 'recorded', credential_status: 'not_required' },
  { site_id: 'fina-site-a', display_name: 'TTU scraper podcast', kind: 'podcast', enabled: true, poll_interval_min: 15, feed_url: 'https://example.com/feed.xml', source_seed_status: 'seeded', schedule_seed_status: 'recorded', credential_status: 'not_required' },
  { site_id: 'reuters', display_name: 'Reuters', kind: 'news', enabled: false, poll_interval_min: 60, feed_url: null, source_seed_status: 'not_seeded', schedule_seed_status: 'not_seeded', credential_status: 'missing' },
]
const events: NipEvent[] = []

beforeEach(() => { vi.clearAllMocks(); window.localStorage.clear() })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear() })

async function renderView(inventory: ScraperSiteInventory[] = siteInventory, inventoryKnown = true, viewSources: NipSource[] = sources, searchFilter = '') {
  const rendered = render(<SourcesView sources={viewSources} subscriptions={subscriptions} events={events} scraperSchedules={schedules} siteInventory={inventory} scraperInventoryKnown={inventoryKnown} searchFilter={searchFilter} onChanged={vi.fn(async () => {})} />)
  await waitFor(() => expect(screen.getByTestId('sources-view')).toBeTruthy())
  return rendered
}

describe('SourcesView (NIP authority)', () => {
  it('shows distinct counted subtabs and labels the registered-source card accurately', async () => {
    await renderView()
    expect(screen.getByTestId('sources-tab-sources')).toHaveTextContent('Registered sources · 3')
    expect(screen.getByTestId('sources-tab-sources').getAttribute('title')).toBe('3 registered sources')
    expect(screen.getByRole('heading', { name: 'Registered sources' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('sources-tab-profiles')).toHaveTextContent('Worker profiles · 3')
    expect(screen.getByTestId('sources-tab-profiles').getAttribute('title')).toBe('3 worker profiles')
  })

  it('explains why row Edit actions are absent until the first NIP source is registered', async () => {
    await renderView(siteInventory, true, [])
    expect(screen.getByTestId('sources-empty-state').textContent).toContain('No NIP sources are registered yet')
    expect(screen.getByTestId('sources-empty-state').textContent).toContain('Use Add source above to register a feed')
    expect(screen.getByTestId('add-source-open').textContent).toBe('Add source')
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('scraper-inventory-row-fina-site-a')).toBeTruthy()
    expect(screen.queryByTestId('source-table-row-fina-site-a')).toBeNull()
  })

  it('exposes the worker-profile prefill path from Add source in the Sources view', async () => {
    await renderView()
    expect(screen.getByTestId('source-prefill-entry-hint').textContent).toMatch(/predefined profiles/i)
    fireEvent.click(screen.getByTestId('add-source-open'))
    expect(screen.getByRole('dialog', { name: 'Add a source' })).toBeTruthy()
    expect(screen.getByLabelText('Start from worker profile')).toBeTruthy()
  })

  it('shows bundled predefined site YAML when an older status response omits inventory', async () => {
    await renderView([], false)
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('scraper-inventory-fallback').textContent).toContain('showing bundled module templates')
    expect(screen.getByTestId('scraper-inventory-row-toptradersunplugged')).toBeTruthy()
    expect(screen.getByTestId('scraper-inventory-row-reuters-rss').textContent).toContain('bundled template')
  })

  it('shows bundled predefined site YAML when status reports a known but empty inventory', async () => {
    await renderView([], true)
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('scraper-inventory-fallback').textContent).toContain('returned no YAML sites')
    expect(screen.getByTestId('scraper-inventory-row-toptradersunplugged')).toBeTruthy()
    expect(screen.getByTestId('scraper-inventory-row-reuters-rss')).toBeTruthy()
  })

  it('renders source rows with NIP as the product authority regardless of worker inventory', async () => {
    await renderView()
    expect(screen.getByTestId('source-table-row-alpaca-news')).toBeTruthy()
    expect(screen.getByTestId('source-managed-by-alpaca-news').textContent).toBe('NIP')
    expect(screen.getByTestId('source-managed-by-ttu-podcast').textContent).toBe('NIP')
    expect(screen.getByTestId('source-managed-by-local-notes').textContent).toBe('NIP')
  })

  it('joins NIP subscription health into the source row', async () => {
    await renderView()
    expect(screen.getByTestId('source-table-row-ttu-podcast').textContent).toContain('error FEED_500 · 2 failures')
  })

  it('keeps the NIP source readable and editable while identifying binding diagnostics separately', async () => {
    await renderView()
    fireEvent.click(screen.getByTestId('source-table-row-ttu-podcast'))
    expect(screen.getByTestId('source-drawer').textContent).toContain('4 / 9')
    expect(screen.getByTestId('edit-source-ttu-podcast')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Source TTU Podcast' }).textContent).toContain('This edits the NIP source record, not the scraper site YAML')
    expect(screen.queryByTestId('source-read-only')).toBeNull()
    expect(screen.getByText(/worker-profile association and stale\/unbound status are shown/i)).toBeTruthy()
  })

  it('opens the source editor from the prominent row Edit action', async () => {
    await renderView()
    fireEvent.click(screen.getByTestId('source-edit-ttu-podcast'))
    expect(screen.getByTestId('source-drawer')).toBeTruthy()
    expect(screen.getByTestId('edit-source-ttu-podcast')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  it('requires restoring a removed source before editing it', async () => {
    await renderView()
    expect(screen.getByTestId('source-edit-local-notes').hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByTestId('source-table-row-local-notes'))
    expect(screen.getByRole('dialog', { name: 'Source Local notes' }).textContent).toContain('Restore it from the source row first')
    expect(screen.queryByTestId('edit-source-local-notes')).toBeNull()
  })

  it('permanently deletes a source with no retained events after confirmation', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await renderView()
    const deleteButton = screen.getByTestId('source-delete-local-notes') as HTMLButtonElement
    expect(deleteButton.disabled).toBe(false)
    fireEvent.click(deleteButton)
    await waitFor(() => expect(narrativeApiMock.deleteSource).toHaveBeenCalledWith('local-notes'))
    expect(screen.getByTestId('sources-action-message').textContent).toContain('permanently deleted from NIP')
    expect(screen.queryByTestId('source-drawer')).toBeNull()
  })

  it('disables permanent deletion while retained events reference a source', async () => {
    await renderView()
    expect((screen.getByTestId('source-delete-ttu-podcast') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('source-delete-ttu-podcast').getAttribute('title')).toContain('4 retained NIP events')
  })

  it('removes an event-bearing source directly from its row without checkbox selection', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const view = await renderView()
    expect((screen.getByTestId('source-select-ttu-podcast') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByTestId('source-remove-ttu-podcast'))
    await waitFor(() => expect(narrativeApiMock.setSourceState).toHaveBeenCalledWith('ttu-podcast', 'removed'))
    expect(screen.getByTestId('sources-action-message').textContent).toContain('TTU Podcast')
    expect(screen.getByTestId('sources-action-message').textContent).toContain('marked removed')
    await waitFor(() => expect(window.localStorage.getItem('fina.nip.source-filter.v1')).toBe('active'))
    const removedSource = { ...sources.find((source) => source.source_id === 'ttu-podcast')!, state: 'removed' as const }
    const restartedSources = sources.map((source) => source.source_id === removedSource.source_id ? removedSource : source)
    view.unmount()
    await renderView(siteInventory, true, restartedSources)
    expect(screen.getByTestId('sources-filter-active').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByTestId('source-table-row-ttu-podcast')).toBeNull()
  })

  it('keeps Edit beside the source name and truncates long table values with hover titles', async () => {
    await renderView()
    const table = screen.getByTestId('sources-table-podcast')
    expect(table.className).toContain('narrative-table-fixed')
    expect(screen.getByTestId('source-table-row-ttu-podcast').querySelector('td:nth-child(3)')?.getAttribute('title')).toContain('TTU Podcast')
    expect(screen.getByTestId('source-table-row-ttu-podcast').querySelector('[title="https://example.com/feed.xml"]')).toBeTruthy()
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    const workerFeed = screen.getByTestId('scraper-inventory-row-fina-site-a').querySelector('td:nth-child(5) span')
    expect(workerFeed?.getAttribute('title')).toBe('https://example.com/feed.xml')
    expect(workerFeed?.className).toContain('truncate')
    expect(screen.getByTestId('scraper-site-inventory').className).toContain('narrative-worker-table')
  })

  it('uses the shared all-words search and keeps the Errors filter behavior', async () => {
    const view = await renderView(siteInventory, true, sources, 'alpaca news')
    expect(screen.queryByTestId('source-table-row-ttu-podcast')).toBeNull()
    expect(screen.getByTestId('source-table-row-alpaca-news')).toBeTruthy()
    view.rerender(<SourcesView sources={sources} subscriptions={subscriptions} events={events} scraperSchedules={schedules} siteInventory={siteInventory} scraperInventoryKnown onChanged={vi.fn(async () => {})} />)
    fireEvent.click(screen.getByTestId('sources-filter-errors'))
    expect(screen.queryByTestId('source-table-row-alpaca-news')).toBeNull()
    expect(screen.getByTestId('source-table-row-ttu-podcast')).toBeTruthy()
  })

  it('routes bulk lifecycle through NIP and exposes no scraper trigger', async () => {
    await renderView()
    fireEvent.click(screen.getByTestId('source-select-ttu-podcast'))
    fireEvent.click(screen.getByTestId('sources-bulk-pause'))
    await waitFor(() => expect(narrativeApiMock.setSourceState).toHaveBeenCalledWith('ttu-podcast', 'paused'))
    expect(narrativeApiMock.setPodcastSubscriptionState).not.toHaveBeenCalled()
    expect(scraperApiMock.scrapeSchedule).not.toHaveBeenCalled()
    expect(scraperApiMock.scrapeTrigger).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sources-bulk-run-now')).toBeNull()
  })

  it('shows compatibility YAML inventory separately without creating NIP source rows', async () => {
    await renderView(siteInventory)
    expect(screen.getByTestId('source-managed-by-alpaca-news').textContent).toBe('NIP')
    expect(screen.getByTestId('source-prefill-entry-hint').textContent).toMatch(/worker profile/i)
    expect(screen.queryByTestId('source-table-row-reuters')).toBeNull()
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('scraper-inventory-row-alpaca-news')).toBeTruthy()
    expect(screen.getByTestId('scraper-inventory-row-reuters')).toBeTruthy()
    expect(screen.getByTestId('scraper-inventory-row-alpaca-news').textContent).toContain('seeded')
    expect(screen.getByTestId('scraper-inventory-row-alpaca-news').textContent).toContain('recorded')
    expect(screen.getByTestId('scraper-inventory-row-alpaca-news').textContent).toContain('not required')
    expect(screen.getByTestId('worker-profile-eligibility').textContent).toContain('1 of 3 profiles are enabled')
  })

  it('loads and saves the complete profile JSON for a podcast separately from NIP source CRUD', async () => {
    await renderView()
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    fireEvent.click(screen.getByTestId('scraper-inventory-row-fina-site-a').querySelector('button')!)
    expect(await screen.findByRole('dialog', { name: 'Edit scraper profile fina-site-a' })).toBeTruthy()
    expect(scraperApiMock.scrapeSiteProfile).toHaveBeenCalledWith('fina-site-a')
    expect((screen.getByTestId('scraper-profile-json') as HTMLTextAreaElement).value).toContain('"transcript_selector": "#player-transcript"')
    fireEvent.click(screen.getByRole('button', { name: 'Validate and save' }))
    await waitFor(() => expect(scraperApiMock.validateSiteProfile).toHaveBeenCalledWith(expect.stringContaining('"kind": "podcast"')))
    expect(scraperApiMock.saveSiteProfile).toHaveBeenCalledWith(expect.objectContaining({ siteId: 'fina-site-a', expectedSha256: 'revision-1', profileJson: expect.stringContaining('"transcript_selector": "#player-transcript"') }))
    expect(await screen.findByText(/Saved and validated the complete fina-site-a profile/)).toBeTruthy()
  })

  it('offers create and archive operations for every site kind', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await renderView()
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    fireEvent.click(screen.getByTestId('scraper-profile-create'))
    expect(screen.getByTestId('scraper-profile-json')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Validate and create' }))
    await waitFor(() => expect(scraperApiMock.createSiteProfile).toHaveBeenCalled())

    fireEvent.click(screen.getByTestId('scraper-inventory-row-fina-site-a').querySelector('button')!)
    await screen.findByRole('dialog', { name: 'Edit scraper profile fina-site-a' })
    fireEvent.click(screen.getByRole('button', { name: 'Archive profile' }))
    await waitFor(() => expect(scraperApiMock.archiveSiteProfile).toHaveBeenCalledWith({ siteId: 'fina-site-a', expectedSha256: 'revision-1', confirm: true }))
  })

  it('accepts complete SiteConfig YAML when creating a worker profile', async () => {
    await renderView()
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    fireEvent.click(screen.getByTestId('scraper-profile-create'))
    fireEvent.change(screen.getByTestId('scraper-profile-json'), { target: { value: [
      'id: yaml-site',
      'name: YAML site',
      'kind: rss',
      'base_url: https://example.com/',
      'enabled: false',
      'discovery:',
      '  rss: https://example.com/feed.xml',
      '  poll_interval_min: 60',
    ].join('\n') } })
    fireEvent.click(screen.getByRole('button', { name: 'Validate and create' }))
    await waitFor(() => expect(scraperApiMock.validateSiteProfile).toHaveBeenCalled())
    const validationCall = scraperApiMock.validateSiteProfile.mock.calls.at(-1) as unknown as [string] | undefined
    const normalized = JSON.parse(String(validationCall?.[0])) as { id: string; discovery: { poll_interval_min: number } }
    expect(normalized.id).toBe('yaml-site')
    expect(normalized.discovery.poll_interval_min).toBe(60)
    expect(scraperApiMock.createSiteProfile).toHaveBeenCalledWith(expect.stringContaining('"id": "yaml-site"'))
  })

  it('lists disabled inventory without implying it is a source or probeable', async () => {
    await renderView(siteInventory)
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('scraper-inventory-enabled-reuters').textContent).toBe('disabled')
    expect(screen.getByTestId('scraper-inventory-row-reuters').textContent).toContain('not seeded')
    expect(screen.getByTestId('scraper-inventory-row-reuters').textContent).toContain('missing')
    expect(screen.queryByRole('button', { name: /probe reuters/i })).toBeNull()
  })

  it('handles a legacy response with no YAML inventory', async () => {
    await renderView([], false)
    fireEvent.click(screen.getByTestId('sources-tab-profiles'))
    expect(screen.getByTestId('scraper-inventory-fallback').textContent).toContain('showing bundled module templates')
    expect(screen.getByTestId('scraper-inventory-row-toptradersunplugged')).toBeTruthy()
  })
})
