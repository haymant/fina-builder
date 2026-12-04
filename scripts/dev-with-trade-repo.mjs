#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyRuntimeEnvironment } from './lib/runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const children = []
let stopping = false

function spawnChild(label, command, args) {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', env: process.env, windowsHide: true })
  children.push({ label, child })
  child.once('error', (error) => {
    console.error(`[dev] ${label} failed to start: ${error.message}`)
    shutdown(1)
  })
  child.once('exit', (code, signal) => {
    if (!stopping) {
      console.error(`[dev] ${label} exited (${signal ?? `code ${code}`}); stopping the other services.`)
      shutdown(code === 0 ? 1 : (code ?? 1))
    }
  })
  return child
}

function shutdown(code) {
  if (stopping) return
  stopping = true
  const active = children.filter(({ child }) => child.exitCode === null && child.signalCode === null)
  if (active.length === 0) {
    process.exit(code)
    return
  }
  const closed = active.map(({ child }) => new Promise((done) => child.once('exit', done)))
  for (const { child } of active) child.kill('SIGTERM')
  const forceStop = setTimeout(() => {
    for (const { child } of active) child.kill('SIGKILL')
    process.exit(code)
  }, 5000)
  forceStop.unref()
  Promise.all(closed).then(() => {
    clearTimeout(forceStop)
    process.exit(code)
  })
}

async function waitForRepository(server, serverUrl) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (stopping || server.exitCode !== null) throw new Error('Trade repository exited before becoming ready.')
    let response
    try {
      response = await fetch(serverUrl, { signal: AbortSignal.timeout(750) })
    } catch {
      // The MCP process may need a moment to initialize SQLite and bind its port.
    }
    if (response?.ok) {
      const health = await response.json().catch(() => null)
      if (health?.ok === true && health?.service === 'trade-repo') return
      throw new Error(`Port health response did not identify trade-repo (received ${JSON.stringify(health)}).`)
    }
    await new Promise((done) => setTimeout(done, 250))
  }
  throw new Error(`Trade repository did not become healthy at ${serverUrl} within 30 seconds.`)
}

async function portIsListening(port) {
  return new Promise((resolvePromise) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => { socket.destroy(); resolvePromise(true) })
    socket.once('error', () => resolvePromise(false))
    socket.once('timeout', () => { socket.destroy(); resolvePromise(false) })
  })
}

async function inspectExistingRepository(port, serverUrl) {
  if (!(await portIsListening(port))) return { status: 'free' }
  try {
    const response = await fetch(serverUrl, { signal: AbortSignal.timeout(750) })
    const health = await response.json().catch(() => null)
    if (response.ok && health?.ok === true && health?.service === 'trade-repo') {
      return { status: 'compatible' }
    }
    return {
      status: 'occupied',
      detail: `HTTP ${response.status}; response was ${JSON.stringify(health)}`,
    }
  } catch (error) {
    return { status: 'occupied', detail: error.message }
  }
}

async function main() {
  // `tauri dev` can be launched directly (or by the Tauri CLI), so apply the
  // control-plane defaults here too, including the canonical lake path.
  const { loaded } = applyRuntimeEnvironment(root)
  if (loaded.length > 0) console.log(`[dev] Loaded local environment from ${loaded.join(', ')}.`)

  const node = process.execPath
  const repositoryPort = Number(process.env.TRADE_REPO_HTTP_PORT ?? 8792)
  const serverUrl = `http://127.0.0.1:${repositoryPort}/health`
  const existingRepository = await inspectExistingRepository(repositoryPort, serverUrl)
  if (existingRepository.status === 'compatible') {
    console.log(`[dev] Reusing compatible trade-repo MCP at ${serverUrl.replace('/health', '/mcp')}`)
  } else if (existingRepository.status === 'occupied') {
    throw new Error(
      `Port ${repositoryPort} is occupied by an unverified service (${existingRepository.detail}). ` +
      `No process was stopped. Inspect it with: lsof -nP -iTCP:${repositoryPort} -sTCP:LISTEN; ` +
      'stop or reconfigure the incompatible listener, then rerun desktop.',
    )
  } else {
    const repository = spawnChild('trade-repo MCP', node, ['scripts/trade-repo-mcp-http.mjs', '--seed'])
    await waitForRepository(repository, serverUrl)
    console.log(`[dev] trade-repo MCP ready at ${serverUrl.replace('/health', '/mcp')}`)
  }

  // Tauri owns the single fina-scraper process and its canonical DuckDB lock.
  // This script is the Tauri dev launcher; starting the legacy external sidecar
  // here races the Tauri host and leaves one of the processes with a locked
  // database. Plain web development uses `npm run dev:http` instead.
  console.log('[dev] Tauri owns the unified fina-scraper runtime; skipping the external scraper sidecar.')

  const viteArgs = [resolve(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '5173', '--strictPort', ...process.argv.slice(2)]
  spawnChild('Vite', node, viteArgs)
}

process.once('SIGINT', () => shutdown(130))
process.once('SIGTERM', () => shutdown(143))
main().catch((error) => {
  console.error(`[dev] ${error.message}`)
  shutdown(1)
})
