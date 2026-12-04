import { mkdtemp } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const port = Number(process.env.FINA_SCRAPER_HTTP_PORT ?? 8794)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('FINA_SCRAPER_HTTP_PORT must be a valid TCP port.')
// Cargo is installed under ~/.cargo/bin on dev machines but that directory is
// not always on PATH for a Playwright-spawned webServer (spawnSync cargo
// ENOENT). Mirror scripts/dev-http.mjs: put the cargo bin dir on PATH first.
const cargoBin = resolve(process.env.CARGO_HOME || resolve(homedir(), '.cargo'), 'bin')
if (existsSync(join(cargoBin, process.platform === 'win32' ? 'cargo.exe' : 'cargo'))
  && !process.env.PATH.split(delimiter).includes(cargoBin)) {
  process.env.PATH = `${cargoBin}${delimiter}${process.env.PATH}`
}
const targetDir = process.env.CARGO_TARGET_DIR ?? join(root, 'modules', 'target')
const binary = join(targetDir, 'release', process.platform === 'win32' ? 'fina-scraper.exe' : 'fina-scraper')
console.error('[unified-e2e] building current fina-scraper source (offline)')
execFileSync('cargo', [
  'build', '--release', '--offline',
  '--manifest-path', join(root, 'modules', 'fina-scraper', 'Cargo.toml'),
  '--bin', 'fina-scraper',
], {
  cwd: root,
  env: { ...process.env, CARGO_NET_OFFLINE: 'true', CARGO_TARGET_DIR: targetDir },
  stdio: 'inherit',
})
if (!existsSync(binary)) throw new Error(`The unified E2E build did not produce ${binary}`)
const isolatedRoot = await mkdtemp(join(tmpdir(), 'fina-unified-playwright-'))
const lakeDir = join(isolatedRoot, 'lake')
const databasePath = join(isolatedRoot, 'canonical.duckdb')
const env = {
  ...process.env,
  NIP_LAKE_DIR: lakeDir,
  FINA_UNIFIED_DATABASE_PATH: databasePath,
  FINA_SCRAPER_HTTP_PORT: String(port),
  FINA_SCRAPER_SITES_DIR: join(isolatedRoot, 'sites'),
  FINA_SCRAPER_STATE_PATH: join(isolatedRoot, 'state.sqlite'),
  FINA_SCRAPER_OUT_DIR: join(isolatedRoot, 'out'),
}
const child = spawn(binary, ['mcp', '--transport', 'streamable-http', '--bind', `127.0.0.1:${port}`], {
  cwd: root,
  env,
  stdio: 'inherit',
  windowsHide: true,
})
let shuttingDown = false
const terminate = async (signal = 'SIGTERM', exitCode = 0) => {
  if (shuttingDown) return
  shuttingDown = true
  if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  const timeout = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 5_000)
  timeout.unref()
  await new Promise((resolvePromise) => {
    if (child.exitCode !== null || child.signalCode !== null) resolvePromise()
    else child.once('exit', resolvePromise)
  })
  clearTimeout(timeout)
  process.exit(exitCode)
}
process.once('SIGINT', () => void terminate('SIGINT', 130))
process.once('SIGTERM', () => void terminate('SIGTERM', 143))
child.once('error', (error) => {
  console.error(`[unified-e2e] failed to start ${binary}: ${error.message}`)
  void terminate('SIGTERM', 1)
})
child.once('exit', (code, signal) => {
  if (!shuttingDown) {
    console.error(`[unified-e2e] fina-scraper exited (${signal ?? `code ${code}`}); disposable store: ${databasePath}`)
    process.exitCode = code ?? 1
  }
})
console.error(`[unified-e2e] database=${databasePath}`)
console.error(`[unified-e2e] fixture-ready-on-loopback-only store root=${isolatedRoot}`)
const healthUrl = `http://127.0.0.1:${port}/api/v1/health`
const deadline = Date.now() + Number(process.env.PLAYWRIGHT_FINA_STARTUP_TIMEOUT ?? 120_000)
while (Date.now() < deadline) {
  if (child.exitCode !== null || child.signalCode !== null) process.exit(child.exitCode ?? 1)
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(2_000) })
    if (response.ok) {
      const body = await response.json()
      if (body?.data?.runtime === 'fina-scraper' && body?.data?.store?.ready === true) {
        console.error(`[unified-e2e] ready at ${healthUrl}`)
        break
      }
    }
  } catch {
    // The service may bind before its store and health route are ready.
  }
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 250))
}
if (Date.now() >= deadline) {
  console.error(`[unified-e2e] health timeout at ${healthUrl}; disposable database: ${databasePath}`)
  await terminate('SIGTERM', 1)
}
