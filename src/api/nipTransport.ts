import { invoke } from '@tauri-apps/api/core'
import { finaApi, getFinaTransport, setFinaTransport, type FinaTransport } from './finaTransport'

export interface NipTransport {
  callTool<T>(name: string, args?: unknown): Promise<T>
}

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function nipBaseUrl(): string {
  return (import.meta.env.VITE_NIP_MCP_URL as string | undefined) ?? '/nip'
}

let active: NipTransport | null = null
let mode: 'tauri' | 'http' = 'http'

function sharedNipTransport(): NipTransport {
  return { callTool: <T>(name: string, args?: unknown) => finaApi.callTool<T>('nip', name, args) }
}

export function getNipTransport(): NipTransport {
  if (!active) {
    if (inTauri()) {
      mode = 'tauri'
    } else {
      mode = 'http'
    }
    active = sharedNipTransport()
  }
  return active
}

export function nipTransportMode(): 'tauri' | 'http' {
  getNipTransport()
  return mode
}

export function setNipTransport(transport: NipTransport | null): void {
  active = transport
  if (transport) {
    const shared: FinaTransport = {
      callTool: (domain, name, args) => domain === 'nip' ? transport.callTool(name, args) : getFinaTransport().callTool(domain, name, args),
    }
    setFinaTransport(shared)
  } else {
    setFinaTransport(null)
  }
}

/** Base for cached media playback: `<nip>/media` in both transports. */
export async function nipMediaBaseUrl(): Promise<string> {
  if (inTauri()) {
    const url = await invoke<string>('nip_service_url')
    return `${url}/media`
  }
  // Vite proxies this to the same loopback NIP server's /media route.
  return '/nip-media'
}

/** Build a safe playback URL from a `job_id/name` artifact path. */
export function nipMediaUrl(base: string, urlPath: string): string {
  const parts = urlPath.split('/').filter(Boolean)
  if (parts.length !== 2) return ''
  const [jobId, name] = parts
  const unsafe = [jobId, name].some((part) => part === '.' || part === '..' || part.includes('\\') || part.includes('\0'))
  if (unsafe) return ''
  return `${base}/${encodeURIComponent(jobId)}/${encodeURIComponent(name)}`
}

export const nip = {
  callTool: <T>(name: string, args?: unknown) => getNipTransport().callTool<T>(name, args),
}
