import { safeLoad } from 'js-yaml'
import type { ScraperSiteInventory } from './scraperTypes'

const BUNDLED_SITE_CONFIGS = import.meta.glob<string>('../../../modules/fina-scraper/sites/*.{yaml,yml}', {
  eager: true,
  query: '?raw',
  import: 'default',
})

function parseBundledSiteInventory(): ScraperSiteInventory[] {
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
  }).sort((left, right) => left.site_id.localeCompare(right.site_id))
}

/** Static templates keep profile selection available when the scraper sidecar reports no inventory. */
export const BUNDLED_SITE_INVENTORY = parseBundledSiteInventory()

/** Return the complete bundled SiteConfig for explicit canonical registration. */
export function bundledSiteProfileJson(siteId: string): string | null {
  for (const yaml of Object.values(BUNDLED_SITE_CONFIGS)) {
    try {
      const config = safeLoad(yaml)
      if (!config || typeof config !== 'object' || Array.isArray(config)) continue
      const values = config as Record<string, unknown>
      if (values.id === siteId) return JSON.stringify(values)
    } catch {
      // Invalid bundled templates are omitted from the inventory and cannot be registered.
    }
  }
  return null
}
