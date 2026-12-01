import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { finaScraperBinMissingHelp, resolveFinaScraperBin } from './lib/fina-scraper-bin.mjs'

const root = process.cwd()
const runId = process.env.NIP_E2E_RUN_ID
if (!runId || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,95}$/u.test(runId) || runId === '.' || runId === '..') {
  throw new Error('Set NIP_E2E_RUN_ID to a fresh, unique 3–96 character test run ID before starting the disposable NIP service')
}
const runRoot = resolve(root, 'playwright/.data/nip', runId)
const dataDir = resolve(runRoot, '_nip')
const lakeDir = runRoot
if (!runRoot.startsWith(`${resolve(root, 'playwright/.data/nip')}/`)) {
  throw new Error('NIP_E2E_RUN_ID must resolve inside playwright/.data/nip')
}
const bridgeToken = process.env.NIP_BRIDGE_FIXTURE_TOKEN ?? 'nip-e2e-bridge-token'
const bridgeUrl = process.env.NIP_RIGA_BRIDGE_URL ?? 'http://127.0.0.1:8796'
const nipHttpPort = Number(process.env.NIP_E2E_HTTP_PORT ?? 8794)
if (!Number.isInteger(nipHttpPort) || nipHttpPort < 1024 || nipHttpPort > 65535) {
  throw new Error('NIP_E2E_HTTP_PORT must be an integer TCP port between 1024 and 65535')
}
const transcriptFile = process.env.NIP_E2E_TRANSCRIPT_FILE
  ? resolve(root, process.env.NIP_E2E_TRANSCRIPT_FILE)
  : undefined
if (transcriptFile && !transcriptFile.startsWith(`${root}/`)) {
  throw new Error('NIP_E2E_TRANSCRIPT_FILE must stay inside the repository')
}
const testTranscript = transcriptFile ? readFileSync(transcriptFile, 'utf8').trim() : undefined
if (testTranscript !== undefined && !testTranscript) throw new Error('NIP E2E transcript fixture must not be empty')
const scraperBin = resolveFinaScraperBin(root)
if (!scraperBin) throw new Error(finaScraperBinMissingHelp(root))

const cargoCandidates = [
  process.env.CARGO_BIN,
  `${homedir()}/.cargo/bin/cargo`,
  '/usr/local/rustup/toolchains/1.97.1-x86_64-unknown-linux-gnu/bin/cargo',
  'cargo',
].filter(Boolean)
const cargo = cargoCandidates.find((candidate) => candidate === 'cargo' || existsSync(candidate)) ?? 'cargo'

if (existsSync(runRoot) || existsSync(dataDir)) {
  throw new Error(`Refusing to reuse or delete existing NIP E2E data: ${runRoot}`)
}

// The acquisition journey needs one deterministic worker profile whose matching
// NIP source can be reviewed without touching the public podcast feed. The
// wrapper amends `init` output and provides synthetic nip-acquire-v1 batches
// only for MCP stdio; other worker operations are delegated unchanged.
mkdirSync(runRoot, { recursive: true })
const bindingProfile = {
  site_id: 'nip-e2e-binding-profile',
  display_name: 'Top Trader Unplugged — synthetic Playwright fixture',
  kind: 'podcast',
  enabled: true,
  poll_interval_min: 60,
  feed_url: 'https://nip-e2e-binding.test/feed.xml',
  source_seed_status: 'fixture_only',
  schedule_seed_status: 'fixture_only',
  credential_status: 'not_required',
}
const wrapperRoot = resolve(root, 'playwright/.data/nip/.worker-wrappers')
mkdirSync(wrapperRoot, { recursive: true })
const scraperWrapper = resolve(wrapperRoot, `${runId}.mjs`)
const fixtureWorker = resolve(root, 'playwright/support/nip-acquisition-worker-fixture.mjs')
writeFileSync(scraperWrapper, `#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
const binary = ${JSON.stringify(scraperBin)}
const fixtureWorker = ${JSON.stringify(fixtureWorker)}
const args = process.argv.slice(2)
if (args[0] === 'init') {
  const result = spawnSync(binary, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: process.env })
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.status !== 0) process.exit(result.status ?? 1)
  const inventory = JSON.parse(result.stdout)
  inventory.site_inventory ??= []
  inventory.site_inventory = inventory.site_inventory.filter((site) => site.site_id !== 'nip-e2e-binding-profile')
  inventory.site_inventory.push(${JSON.stringify(bindingProfile)})
  process.stdout.write(JSON.stringify(inventory))
} else if (args[0] === 'mcp' && args.includes('stdio')) {
  const child = spawn(process.execPath, [fixtureWorker], { stdio: 'inherit', env: process.env })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
} else {
  const child = spawn(binary, args, { stdio: 'inherit', env: process.env })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
}
`)
chmodSync(scraperWrapper, 0o755)

const child = spawn(cargo, ['run', '-p', 'nip-engine', '--', '--transport', 'http', '--bind', `127.0.0.1:${nipHttpPort}`], {
  cwd: root,
  env: {
    ...process.env,
    ...(testTranscript ? { NIP_TEST_TRANSCRIPT: testTranscript } : {}),
    NIP_TEST_MODE: '1',
    NIP_LAKE_DIR: lakeDir,
    FINA_SCRAPER_BIN: scraperWrapper,
    DATABASE_URL: '',
    VECTOR_DB_URL: '',
    NIP_COMFYUI_URL: '',
    NIP_RIGA_BRIDGE_URL: bridgeUrl,
    NIP_RIGA_BRIDGE_TOKEN: bridgeToken,
    PATH: `${homedir()}/.cargo/bin:${process.env.PATH ?? ''}`,
  },
  stdio: 'inherit',
})

const stop = (signal) => child.kill(signal)
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))
child.on('exit', (code, signal) => {
  try { unlinkSync(scraperWrapper) } catch {}
  process.exit(code ?? (signal ? 1 : 0))
})
