import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const root = resolve(new URL('..', import.meta.url).pathname)
const nipBinary = process.env.NIP_ENGINE_BIN ?? join(root, 'target', 'release', 'nip-engine')
const finaBinary = process.env.FINA_SCRAPER_BIN ?? join(root, 'modules', 'fina-scraper', 'target', 'release', 'fina-scraper')
const home = process.env.HOME || homedir()
const outputDir = join(root, 'playwright', 'test-results')
const outputPath = join(outputDir, `nip-runtime-tool-schema-parity-${Date.now()}.json`)

async function freePort() {
  const server = createServer()
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolvePromise)
  })
  const port = server.address().port
  await new Promise((resolvePromise, reject) => server.close((error) => error ? reject(error) : resolvePromise()))
  return port
}

function start(binary, args, env) {
  const child = spawn(binary, args, { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-20_000)
  })
  return { child, get stderr() { return stderr } }
}

async function waitForHealth(processInfo, url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (processInfo.child.exitCode !== null || processInfo.child.signalCode !== null) {
      throw new Error(`service exited before readiness (${processInfo.child.exitCode ?? processInfo.child.signalCode}):\n${processInfo.stderr}`)
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) })
      if (response.ok) return
    } catch {
      // The listener/store may still be starting.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 200))
  }
  throw new Error(`timed out waiting for ${url}:\n${processInfo.stderr}`)
}

function parseRpcBody(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    const events = raw.split(/\r?\n/u).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).filter(Boolean)
    for (const event of events.reverse()) {
      try { return JSON.parse(event) } catch { /* try the preceding SSE data event */ }
    }
    throw new Error(`MCP returned neither JSON nor a parseable SSE event: ${raw.slice(0, 500)}`)
  }
}

async function rpc(endpoint, message, sessionId) {
  const headers = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-protocol-version': '2025-11-25',
  }
  if (sessionId) headers['mcp-session-id'] = sessionId
  const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(10_000) })
  const nextSessionId = response.headers.get('mcp-session-id') || sessionId || null
  const raw = await response.text()
  if (!response.ok) throw new Error(`MCP HTTP ${response.status}: ${raw.slice(0, 1_000)}`)
  if (!raw.trim()) return { result: null, sessionId: nextSessionId }
  const body = parseRpcBody(raw)
  if (body.error) throw new Error(`MCP JSON-RPC error: ${JSON.stringify(body.error)}`)
  return { result: body.result, sessionId: nextSessionId }
}

async function listTools(endpoint) {
  const initialized = await rpc(endpoint, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'runtime-schema-parity-check', version: '1.0.0' } },
  }, null)
  if (!initialized.result?.protocolVersion) throw new Error(`MCP initialize response omitted protocolVersion: ${JSON.stringify(initialized.result)}`)
  const sessionId = initialized.sessionId
  await rpc(endpoint, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId)
  const listed = await rpc(endpoint, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sessionId)
  const tools = listed.result?.tools
  if (!Array.isArray(tools)) throw new Error(`tools/list did not return a tools array: ${JSON.stringify(listed.result).slice(0, 1_000)}`)
  return tools.map((tool) => ({
    name: tool.name,
    title: tool.title ?? null,
    description: tool.description ?? null,
    inputSchema: tool.inputSchema ?? { type: 'object' },
  }))
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function stop(processInfo) {
  if (!processInfo || processInfo.child.exitCode !== null || processInfo.child.signalCode !== null) return
  processInfo.child.kill('SIGTERM')
  await Promise.race([
    new Promise((resolvePromise) => processInfo.child.once('exit', resolvePromise)),
    new Promise((resolvePromise) => setTimeout(resolvePromise, 3_000)),
  ])
  if (processInfo.child.exitCode === null && processInfo.child.signalCode === null) processInfo.child.kill('SIGKILL')
}

const tempRoot = await mkdtemp(join(tmpdir(), 'nip-runtime-schema-parity-'))
let nipProcess
let finaProcess
try {
  const fakeWorker = join(tempRoot, 'schema-only-worker.mjs')
  await writeFile(fakeWorker, `#!/usr/bin/env node
import { createInterface } from 'node:readline'
if (process.argv[2] === 'init') {
  process.stdout.write(JSON.stringify({ site_inventory: [] }) + '\\n')
  process.exit(0)
}
const input = createInterface({ input: process.stdin })
for await (const line of input) {
  let request
  try { request = JSON.parse(line) } catch { continue }
  if (request.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'schema-only-worker', version: '1.0.0' } } }) + '\\n')
  } else if (request.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [{ name: 'nip_acquire', description: 'nip-acquire-v1 schema-only startup capability', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] } }) + '\\n')
  }
}
`)
  await chmod(fakeWorker, 0o755)

  const nipLake = join(tempRoot, 'legacy-nip-lake')
  const finaLake = join(tempRoot, 'unified-fina-lake')
  const finaDb = join(finaLake, '_nip', 'nip.duckdb')
  const nipPort = await freePort()
  const finaPort = await freePort()
  const baseEnv = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: home }

  nipProcess = start(nipBinary, ['--transport', 'http', '--bind', `127.0.0.1:${nipPort}`], {
    ...baseEnv,
    NIP_LAKE_DIR: nipLake,
    NIP_DATA_DIR: join(nipLake, '_nip'),
    FINA_SCRAPER_BIN: fakeWorker,
  })
  finaProcess = start(finaBinary, ['mcp', '--transport', 'streamable-http', '--bind', `127.0.0.1:${finaPort}`], {
    ...baseEnv,
    NIP_LAKE_DIR: finaLake,
    FINA_UNIFIED_DATABASE_PATH: finaDb,
    FINA_SCRAPER_SITES_DIR: join(tempRoot, 'sites'),
    FINA_SCRAPER_STATE_PATH: join(tempRoot, 'state.sqlite'),
    FINA_SCRAPER_OUT_DIR: join(tempRoot, 'out'),
  })

  await Promise.all([
    waitForHealth(nipProcess, `http://127.0.0.1:${nipPort}/health`),
    waitForHealth(finaProcess, `http://127.0.0.1:${finaPort}/api/v1/health`),
  ])
  const [legacyTools, finaTools] = await Promise.all([
    listTools(`http://127.0.0.1:${nipPort}/mcp`),
    listTools(`http://127.0.0.1:${finaPort}/mcp`),
  ])
  const legacyByName = new Map(legacyTools.map((tool) => [tool.name, tool]))
  const finaByName = new Map(finaTools.map((tool) => [tool.name, tool]))
  const missingInFina = [...legacyByName.keys()].filter((name) => !finaByName.has(name)).sort()
  const sharedNames = [...legacyByName.keys()].filter((name) => finaByName.has(name)).sort()
  const schemaMismatches = sharedNames.filter((name) => canonical(legacyByName.get(name).inputSchema) !== canonical(finaByName.get(name).inputSchema))
  const report = {
    generatedAt: new Date().toISOString(),
    isolation: { temporaryRoot: tempRoot, legacyLake: nipLake, unifiedLake: finaLake, liveSourcesContacted: false, userLakeAccessed: false },
    note: 'The schema-only worker satisfies nip-engine startup capability negotiation only; it is not used for the fina-scraper runtime catalog and does not prove shared-service startup.',
    legacyNip: { toolCount: legacyTools.length, tools: legacyTools },
    finaScraper: { toolCount: finaTools.length, tools: finaTools },
    comparison: {
      exactNameAndInputSchemaParity: missingInFina.length === 0 && schemaMismatches.length === 0,
      missingInFina,
      sharedToolCount: sharedNames.length,
      schemaMismatches,
      duplicateLegacyNames: legacyTools.map((tool) => tool.name).filter((name, index, names) => names.indexOf(name) !== index),
      duplicateFinaNames: finaTools.map((tool) => tool.name).filter((name, index, names) => names.indexOf(name) !== index),
    },
  }
  await mkdir(outputDir, { recursive: true })
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify({
    snapshot: outputPath,
    legacyToolCount: legacyTools.length,
    finaToolCount: finaTools.length,
    sharedToolCount: sharedNames.length,
    missingInFina: missingInFina.length,
    sharedSchemaMismatches: schemaMismatches.length,
    exactNameAndInputSchemaParity: report.comparison.exactNameAndInputSchemaParity,
  }, null, 2))
  if (!report.comparison.exactNameAndInputSchemaParity) process.exitCode = 2
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  if (nipProcess?.stderr) console.error(`nip-engine stderr:\n${nipProcess.stderr}`)
  if (finaProcess?.stderr) console.error(`fina-scraper stderr:\n${finaProcess.stderr}`)
  process.exitCode = 1
} finally {
  await Promise.all([stop(nipProcess), stop(finaProcess)])
  await rm(tempRoot, { recursive: true, force: true })
}
