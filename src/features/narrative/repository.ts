import { narrativeApi } from './api'
import { scraperApi } from './scraperApi'
import type { ScraperItemRow, ScraperSchedule, ScraperSiteInventory } from './scraperTypes'
import type { NipEvent, NipPodcastSubscription, NipSource, NipSourceState } from './types'

export type NarrativeSourceOwner = 'fina-scraper' | 'nip-engine' | 'unresolved'

export type NarrativeSourceReference =
  | { origin: 'nip_source'; sourceId: string }
  | { origin: 'scraper_site'; siteId: string }
  | { origin: 'source_id_collision'; sourceId: string; conflictingSiteIds: string[] }

/** A NIP-store row and its authoritative writer are deliberately distinct concepts. */
export type NarrativeSourceOwnership =
  | {
      owner: 'nip-engine'
      persistedOrigin: 'nip_store'
      reference: Extract<NarrativeSourceReference, { origin: 'nip_source' }>
      writable: true
      reason: null
    }
  | {
      owner: 'fina-scraper'
      persistedOrigin: 'nip_store_compatibility'
      reference: Extract<NarrativeSourceReference, { origin: 'scraper_site' }>
      compatibilitySourceId: string
      writable: false
      reason: string
    }
  | {
      owner: 'unresolved'
      persistedOrigin: 'nip_store'
      reference: Extract<NarrativeSourceReference, { origin: 'source_id_collision' }>
      writable: false
      reason: string
    }

export interface SourceOwnershipInput {
  source: NipSource
  subscription?: NipPodcastSubscription
  scraperSchedules: readonly ScraperSchedule[]
  scraperSites: readonly ScraperSiteInventory[]
  /** False when status is unavailable or an older sidecar omitted site_inventory. */
  scraperInventoryKnown: boolean
}

export type NarrativeEvidenceRecord =
  | { origin: 'nip_event'; native_id: string; event: NipEvent }
  | { origin: 'scraper_item'; native_id: string; item: ScraperItemRow }

export interface NarrativeEvidencePage {
  records: NarrativeEvidenceRecord[]
  nip_next_cursor: string | null
  unavailable_origins: Array<'nip_event' | 'scraper_item'>
}

/**
 * Read-only unified evidence view. Native records remain nested and are never
 * converted into a shared persistence model or joined by title/URL. A missing
 * optional scraper capability does not hide canonical NIP evidence.
 */
export async function listEvidence(args: {
  asOf: string
  text?: string
  sourceId?: string
  siteId?: string
  entity?: string
  start?: string
  limit?: number
  includeBody?: boolean
}): Promise<NarrativeEvidencePage> {
  const [nipResult, scraperResult] = await Promise.allSettled([
    narrativeApi.searchEvents({ text: args.text, sourceId: args.sourceId, asOf: args.asOf, limit: args.limit ?? 50 }),
    scraperApi.queryItems({ asOf: args.asOf, siteId: args.siteId, entity: args.entity, start: args.start, limit: args.limit ?? 50, includeBody: args.includeBody }),
  ])
  const records: NarrativeEvidenceRecord[] = []
  const unavailable_origins: Array<'nip_event' | 'scraper_item'> = []
  let nip_next_cursor: string | null = null
  if (nipResult.status === 'fulfilled') {
    nip_next_cursor = nipResult.value.next_cursor
    records.push(...nipResult.value.events.map((event) => ({ origin: 'nip_event' as const, native_id: event.event_id, event })))
  } else {
    unavailable_origins.push('nip_event')
  }
  if (scraperResult.status === 'fulfilled') {
    records.push(...scraperResult.value.items.map((item) => ({ origin: 'scraper_item' as const, native_id: item.id, item })))
  } else {
    unavailable_origins.push('scraper_item')
  }
  records.sort((left, right) => {
    const leftTime = left.origin === 'nip_event' ? left.event.times.published_at ?? left.event.times.ingested_at : left.item.published_at ?? left.item.ingested_at
    const rightTime = right.origin === 'nip_event' ? right.event.times.published_at ?? right.event.times.ingested_at : right.item.published_at ?? right.item.ingested_at
    return rightTime.localeCompare(leftTime) || left.native_id.localeCompare(right.native_id)
  })
  return { records, nip_next_cursor, unavailable_origins }
}

/** Match Rust's URL-based feed identity: HTTP(S), normalized URL, fragment removed. */
export function canonicalFeedUrl(value: string): string | null {
  if (!value || value.trim() !== value) return null
  try {
    const url = new URL(value)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null
    url.hash = ''
    return url.href
  } catch {
    return null
  }
}

function nipOwned(sourceId: string): NarrativeSourceOwnership {
  return {
    owner: 'nip-engine',
    persistedOrigin: 'nip_store',
    reference: { origin: 'nip_source', sourceId },
    writable: true,
    reason: null,
  }
}

/** NIP owns every product source row; worker mappings are reported separately by NIP. */
export function resolveSourceOwnership(input: SourceOwnershipInput): NarrativeSourceOwnership {
  return nipOwned(input.source.source_id)
}

export interface SourceLifecycleAction {
  ownership: NarrativeSourceOwnership
  subscription?: NipPodcastSubscription
}

/** Route lifecycle writes to exactly one owner; never fall back to the other store. */
export async function setSourceLifecycle(
  action: SourceLifecycleAction,
  state: NipSourceState,
): Promise<void> {
  if (action.ownership.owner !== 'nip-engine') {
    throw new Error('This compatibility record is read-only here; no scraper write or fallback was attempted.')
  }
  const sourceId = action.ownership.reference.sourceId
  // The registry endpoint owns lifecycle for every source kind and mirrors
  // state into the podcast adapter where applicable. The legacy subscription
  // endpoint can fail when a podcast registry row has no adapter subscription.
  await narrativeApi.setSourceState(sourceId, state)
}

/** Preflight a bulk operation before routing any individual write. */
export async function setSourcesLifecycle(
  actions: readonly SourceLifecycleAction[],
  state: NipSourceState,
): Promise<void> {
  for (const action of actions) {
    if (action.ownership.owner !== 'nip-engine') {
      throw new Error('This compatibility record is read-only here; no scraper write or fallback was attempted.')
    }
  }
  for (const action of actions) await setSourceLifecycle(action, state)
}

/** Add sources through NIP. NIP decides whether a feed can be subscribed or is worker-bound. */
export function createSource(draft: Parameters<typeof narrativeApi.createSource>[0]): ReturnType<typeof narrativeApi.createSource> {
  return narrativeApi.createSource(draft)
}

/** Delete through the sole NIP product API. */
export async function deleteSource(action: SourceLifecycleAction): Promise<void> {
  if (action.ownership.owner !== 'nip-engine') {
    throw new Error('This compatibility record is read-only here; no scraper write or fallback was attempted.')
  }
  await narrativeApi.deleteSource(action.ownership.reference.sourceId)
}

/**
 * Single UI-facing repository. Adapters stay namespaced so domain-specific reads
 * retain their native contracts while all source mutations route through NIP.
 */
export const narrativeRepository = {
  nip: narrativeApi,
  scraper: scraperApi,
  canonicalFeedUrl,
  resolveSourceOwnership,
  setSourceLifecycle,
  setSourcesLifecycle,
  createSource,
  deleteSource,
  listEvidence,
}
