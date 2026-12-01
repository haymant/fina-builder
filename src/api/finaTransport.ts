import { invoke } from '@tauri-apps/api/core'
import { createHttpMcpTransport, unwrapToolResult } from './rigaTransport'
import { toSnakeKeys } from './keyCase'

export type FinaDomain = 'nip' | 'scraper'

export interface FinaTransport {
  callTool<T>(domain: FinaDomain, name: string, args?: unknown): Promise<T>
}

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

const nativeTransport: FinaTransport = {
  async callTool<T>(domain: FinaDomain, name: string, args?: unknown) {
    const result = await invoke<Record<string, unknown>>('fina_mcp_call_tool', {
      name: `${domain}__${name}`,
      arguments: toSnakeKeys(args ?? {}),
    })
    return unwrapToolResult(result, `${domain}__${name}`) as T
  },
}

function httpTransport(): FinaTransport {
  const clients = {
    nip: createHttpMcpTransport((import.meta.env.VITE_NIP_MCP_URL as string | undefined) ?? '/nip'),
    scraper: createHttpMcpTransport((import.meta.env.VITE_FINA_SCRAPER_MCP_URL as string | undefined) ?? '/fina-scraper'),
  }
  return {
    async callTool<T>(domain: FinaDomain, name: string, args?: unknown) {
      return clients[domain].callTool<T>(name, args)
    },
  }
}

let active: FinaTransport | null = null
let mode: 'tauri' | 'http' = 'http'

export function getFinaTransport(): FinaTransport {
  if (!active) {
    mode = inTauri() ? 'tauri' : 'http'
    active = mode === 'tauri' ? nativeTransport : httpTransport()
  }
  return active
}

export function finaTransportMode(): 'tauri' | 'http' {
  getFinaTransport()
  return mode
}

export function setFinaTransport(transport: FinaTransport | null): void {
  active = transport
}

export const finaApi = {
  callTool: <T>(domain: FinaDomain, name: string, args?: unknown) =>
    getFinaTransport().callTool<T>(domain, name, args),
}
