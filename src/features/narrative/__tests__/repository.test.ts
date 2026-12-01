import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canonicalFeedUrl,
  createSource,
  deleteSource,
  listEvidence,
  resolveSourceOwnership,
  setSourceLifecycle,
  setSourcesLifecycle,
} from '../repository'
import type { ScraperItemRow, ScraperSchedule, ScraperSiteInventory } from '../scraperTypes'
import type { NipEvent, NipPodcastSubscription, NipSource } from '../types'

const nipApi = vi.hoisted(() => ({
  createSource: vi.fn(async () => ({})),
  setSourceState: vi.fn(async () => ({})),
  setPodcastSubscriptionState: vi.fn(async () => ({})),
  deleteSource: vi.fn(async () => ({})),
  searchEvents: vi.fn(async () => ({ events: [] as NipEvent[], next_cursor: null as string | null })),
}))
const scraperApi = vi.hoisted(() => ({
  scrapeSchedule: vi.fn(async () => ({})),
  scrapeTrigger: vi.fn(async () => ({})),
  queryItems: vi.fn(async () => ({ as_of: '2026-11-30T00:00:00Z', items: [] as ScraperItemRow[], n: 0 })),
}))
vi.mock('../api', () => ({ narrativeApi: nipApi }))
vi.mock('../scraperApi', () => ({ scraperApi }))

const podcast: NipSource = {
  source_id: 'compat-show',
  kind: 'podcast',
  display_name: 'Compatibility show',
  locator: 'HTTPS://Example.COM:443/pod/feed.xml?source=registry#legacy-fragment',
  rights_status: 'approved',
  rights_statement: 'Synthetic fixture rights',
  topics: [],
  state: 'active',
  poll_interval_minutes: 60,
  per_scan_limit: 3,
  notes: null,
  created_at: '2026-11-20T00:00:00Z',
  updated_at: '2026-11-20T00:00:00Z',
  event_count: 2,
  episode_count: 4,
}
const subscription: NipPodcastSubscription = {
  source_id: podcast.source_id,
  feed_url: 'https://example.com/pod/feed.xml?source=registry',
  show_name: podcast.display_name,
  rights_statement: 'Synthetic fixture rights',
  rights_confirmed_at: '2026-11-20T00:00:00Z',
  state: 'active',
  last_checked_at: null,
  next_poll_at: null,
  last_error_code: null,
  consecutive_failures: 0,
}
const site: ScraperSiteInventory = {
  site_id: 'scraper-podcast-native-id',
  display_name: 'Scraper feed',
  kind: 'podcast',
  enabled: true,
  poll_interval_min: 15,
  feed_url: 'https://example.com/pod/feed.xml?source=registry',
  source_seed_status: 'seeded',
  schedule_seed_status: 'recorded',
  credential_status: 'not_required',
}
const schedule: ScraperSchedule = {
  site_id: site.site_id,
  poll_interval_min: 15,
  enabled: true,
  llm_daily_budget: 15,
  thesis_daily_budget: 3,
  last_run: null,
  next_run: null,
}

beforeEach(() => vi.clearAllMocks())

describe('NIP source authority repository', () => {
  it('normalizes HTTP(S) feed identity without query loss or fragment identity', () => {
    expect(canonicalFeedUrl('HTTPS://Example.COM:443/pod/feed.xml?source=registry#episode'))
      .toBe('https://example.com/pod/feed.xml?source=registry')
    expect(canonicalFeedUrl('file:///tmp/feed.xml')).toBeNull()
  })

  it('keeps every product source NIP-owned regardless of compatibility worker inventory', () => {
    const ownership = resolveSourceOwnership({
      source: podcast,
      subscription,
      scraperSchedules: [schedule],
      scraperSites: [site],
      scraperInventoryKnown: true,
    })
    expect(ownership).toMatchObject({
      owner: 'nip-engine',
      persistedOrigin: 'nip_store',
      reference: { origin: 'nip_source', sourceId: podcast.source_id },
      writable: true,
    })
  })

  it('routes every source lifecycle change through the authoritative NIP registry endpoint', async () => {
    const ownership = resolveSourceOwnership({
      source: podcast,
      subscription,
      scraperSchedules: [schedule],
      scraperSites: [site],
      scraperInventoryKnown: true,
    })
    await setSourceLifecycle({ ownership }, 'paused')
    expect(nipApi.setSourceState).toHaveBeenCalledWith(podcast.source_id, 'paused')
    expect(nipApi.setPodcastSubscriptionState).not.toHaveBeenCalled()

    await setSourceLifecycle({ ownership, subscription }, 'removed')
    expect(nipApi.setSourceState).toHaveBeenCalledWith(podcast.source_id, 'removed')
    expect(nipApi.setSourceState).toHaveBeenCalledTimes(2)
    expect(nipApi.setPodcastSubscriptionState).not.toHaveBeenCalled()
    expect(scraperApi.scrapeSchedule).not.toHaveBeenCalled()
    expect(scraperApi.scrapeTrigger).not.toHaveBeenCalled()
  })

  it('preflights the whole bulk operation and never falls back to a worker write', async () => {
    const nipOwnership = resolveSourceOwnership({
      source: { ...podcast, source_id: 'nip-only', kind: 'web', locator: 'https://nip.example/source' },
      scraperSchedules: [],
      scraperSites: [],
      scraperInventoryKnown: false,
    })
    const unresolved = {
      owner: 'unresolved' as const,
      persistedOrigin: 'nip_store' as const,
      reference: { origin: 'source_id_collision' as const, sourceId: 'collision', conflictingSiteIds: ['collision'] },
      writable: false as const,
      reason: 'ambiguous evidence',
    }
    await expect(setSourcesLifecycle([{ ownership: nipOwnership }, { ownership: unresolved }], 'paused'))
      .rejects.toThrow(/read-only/)
    expect(nipApi.setSourceState).not.toHaveBeenCalled()
    expect(scraperApi.scrapeSchedule).not.toHaveBeenCalled()
  })

  it('registers a worker-listed podcast as a NIP source without writing a worker schedule', async () => {
    const draft = {
      sourceId: 'new-podcast',
      kind: 'podcast' as const,
      displayName: 'New show',
      locator: 'https://example.com/pod/feed.xml?source=registry#ignored',
      rightsStatement: 'Synthetic rights',
      userConfirmedRights: true,
    }
    await createSource(draft)
    expect(nipApi.createSource).toHaveBeenCalledWith(draft)
    expect(scraperApi.scrapeSchedule).not.toHaveBeenCalled()
    expect(scraperApi.scrapeTrigger).not.toHaveBeenCalled()
  })

  it('deletes only through NIP', async () => {
    const ownership = resolveSourceOwnership({ source: podcast, scraperSchedules: [schedule], scraperSites: [site], scraperInventoryKnown: true })
    await deleteSource({ ownership })
    expect(nipApi.deleteSource).toHaveBeenCalledWith(podcast.source_id)
    expect(scraperApi.scrapeSchedule).not.toHaveBeenCalled()
  })

  it('combines native records without erasing origin or native IDs', async () => {
    nipApi.searchEvents = vi.fn(async () => ({
      events: [{
        schema_version: 1,
        event_id: 'nip-event-1',
        source_id: 'nip-source',
        source_native_id: null,
        canonical_url: null,
        content_hash: 'nip-hash',
        content_text: 'NIP evidence',
        times: { published_at: '2026-11-29T10:00:00Z', source_updated_at: null, captured_at: '2026-11-29T10:01:00Z', ingested_at: '2026-11-29T10:02:00Z' },
        revision_of: null,
      }],
      next_cursor: 'next-nip-page',
    }))
    scraperApi.queryItems.mockResolvedValue({
      as_of: '2026-11-30T00:00:00Z',
      n: 1,
      items: [{
        id: 'scraper-item-1',
        site_id: 'site-a',
        source_url: 'https://example.invalid/item',
        title: 'Scraper evidence',
        published_at: '2026-11-29T11:00:00Z',
        ingested_at: '2026-11-29T11:01:00Z',
        valid_from: null,
        valid_to: null,
        version: 1,
        content_hash: 'scraper-hash',
        extraction_path: ['rss'],
        run_id: 'run-1',
        availability_mode: 'live',
      }],
    })
    const result = await listEvidence({ asOf: '2026-11-30T00:00:00Z', includeBody: false })
    expect(result.nip_next_cursor).toBe('next-nip-page')
    expect(result.unavailable_origins).toEqual([])
    expect(result.records.map((record) => [record.origin, record.native_id])).toEqual([
      ['scraper_item', 'scraper-item-1'],
      ['nip_event', 'nip-event-1'],
    ])
    expect(result.records[0]?.origin === 'scraper_item' && result.records[0].item.content_hash).toBe('scraper-hash')
    expect(scraperApi.queryItems).toHaveBeenCalledWith(expect.objectContaining({ asOf: '2026-11-30T00:00:00Z', includeBody: false }))
  })

  it('keeps NIP evidence available when the optional scraper sidecar is down', async () => {
    nipApi.searchEvents = vi.fn(async () => ({ events: [], next_cursor: null }))
    scraperApi.queryItems.mockRejectedValue(new Error('scraper unavailable'))
    const result = await listEvidence({ asOf: '2026-11-30T00:00:00Z' })
    expect(result.records).toEqual([])
    expect(result.unavailable_origins).toEqual(['scraper_item'])
  })
})
