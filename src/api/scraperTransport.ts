import { finaApi, getFinaTransport, setFinaTransport, type FinaTransport } from './finaTransport'

/**
 * Transport for the fina-scraper MCP sidecar (revamp F1/F3).
 *
 * The sidecar speaks Streamable HTTP on loopback (default
 * http://127.0.0.1:8798/mcp, `npm run mcp:http:fina-scraper`). In the Vite
 * dev server the `/fina-scraper` path is proxied to it (see vite.config.ts),
 * which keeps the request same-origin — the webview cannot call the sidecar
 * directly (no CORS / private-network headers), exactly as with `/nip`.
 *
 * Calls share the unified finaApi transport. Native Tauri calls are namespaced
 * through fina_mcp_call_tool; web development retains the scraper HTTP proxy
 * until the product-facing combined Streamable HTTP host is available.
 */
export interface ScraperTransport {
  callTool<T>(name: string, args?: unknown): Promise<T>
}

export function scraperBaseUrl(): string {
  return (import.meta.env.VITE_FINA_SCRAPER_MCP_URL as string | undefined) ?? '/fina-scraper'
}

let active: ScraperTransport | null = null

function sharedScraperTransport(): ScraperTransport {
  return { callTool: <T>(name: string, args?: unknown) => finaApi.callTool<T>('scraper', name, args) }
}

export function getScraperTransport(): ScraperTransport {
  if (!active) active = sharedScraperTransport()
  return active
}

/** Test seam, mirroring `setNipTransport`. */
export function setScraperTransport(transport: ScraperTransport | null): void {
  active = transport
  if (transport) {
    const shared: FinaTransport = {
      callTool: (domain, name, args) => domain === 'scraper' ? transport.callTool(name, args) : getFinaTransport().callTool(domain, name, args),
    }
    setFinaTransport(shared)
  } else {
    setFinaTransport(null)
  }
}
