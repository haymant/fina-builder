import { defineConfig, devices } from '@playwright/test'

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
const nipEnabled = process.env.PLAYWRIGHT_NIP === 'on'
const finaUnifiedEnabled = process.env.PLAYWRIGHT_FINA_UNIFIED === 'on'
const nipHttpPort = process.env.NIP_E2E_HTTP_PORT ?? '8794'
const unifiedHttpPort = process.env.FINA_SCRAPER_HTTP_PORT ?? '18794'
const tradeRepoPort = process.env.PLAYWRIGHT_TRADE_REPO_PORT ?? '8792'
const nipFixturePort = process.env.NIP_FIXTURE_PORT ?? '8795'
const unifiedFixturePort = process.env.FINA_UNIFIED_FIXTURE_PORT ?? '18795'
const nipBridgePort = process.env.NIP_BRIDGE_FIXTURE_PORT ?? '8796'
const runLabel = (process.env.NIP_E2E_RUN_ID ?? process.env.PLAYWRIGHT_RUN_ID ?? 'adhoc').replace(/[^a-zA-Z0-9._-]/gu, '-').slice(0, 60)
const tradeRepoRunId = `${runLabel}-${process.pid}-${Date.now()}`

export default defineConfig({
  testDir: './playwright',
  testMatch: '**/*.spec.ts',
  outputDir: 'playwright/test-results',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  // NIP service-backed journeys share one disposable DuckDB ledger. Keep them
  // serial so an opt-in `PLAYWRIGHT_NIP=on` run cannot race on feed/consent state.
  workers: nipEnabled || finaUnifiedEnabled ? 1 : process.env.CI ? 2 : undefined,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: {
      mode: process.env.PLAYWRIGHT_VIDEO === 'on' ? 'on' : 'retain-on-failure',
      size: { width: 1280, height: 720 },
    },
    ...(executablePath
      ? { launchOptions: { executablePath, args: ['--no-sandbox'] } }
      : {}),
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run dev:web -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env.CI && !finaUnifiedEnabled,
      timeout: 120_000,
      env: {
        VITE_NIP_UPSTREAM: `http://127.0.0.1:${nipHttpPort}`,
        VITE_FINA_SCRAPER_UPSTREAM: `http://127.0.0.1:${finaUnifiedEnabled ? unifiedHttpPort : nipHttpPort}`,
        VITE_RIGA_UPSTREAM: `http://127.0.0.1:${finaUnifiedEnabled ? unifiedHttpPort : '8788'}`,
        VITE_TRADE_REPO_UPSTREAM: `http://127.0.0.1:${tradeRepoPort}`,
      },
    },
    {
      // The trade repository is a local Node MCP server, not a Rust engine. It is
      // deterministic and seeded, so the UI suite can rely on it without credentials.
      command: 'node scripts/trade-repo-mcp-http.mjs --reset --seed',
      url: `http://127.0.0.1:${tradeRepoPort}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        DATABASE_URL: `sqlite:playwright/.data/trade-repo-e2e/${tradeRepoRunId}.sqlite`,
        TRADE_REPO_HTTP_PORT: tradeRepoPort,
      },
    },
    ...(finaUnifiedEnabled
      ? [
          {
            command: 'node scripts/nip-fixture-server.mjs',
            url: `http://127.0.0.1:${unifiedFixturePort}/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: { NIP_FIXTURE_PORT: unifiedFixturePort },
          },
          {
            command: 'node scripts/start-fina-unified-e2e.mjs',
            url: `http://127.0.0.1:${unifiedHttpPort}/api/v1/health`,
            reuseExistingServer: false,
            timeout: Number(process.env.PLAYWRIGHT_FINA_STARTUP_TIMEOUT ?? 120_000),
            env: {
              FINA_SCRAPER_HTTP_PORT: unifiedHttpPort,
              NIP_FIXTURE_PORT: unifiedFixturePort,
            },
          },
        ]
      : []),
    ...(nipEnabled
      ? [
          {
            command: 'node scripts/nip-fixture-server.mjs',
            url: `http://127.0.0.1:${nipFixturePort}/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: { NIP_FIXTURE_PORT: nipFixturePort },
          },
          {
            // Deterministic stand-in for the desktop host's loopback RIGA
            // provider bridge. It keeps the browser journey on the real NIP
            // consent/extraction path without contacting a public provider.
            command: 'node scripts/nip-provider-bridge-fixture.mjs',
            url: `http://127.0.0.1:${nipBridgePort}/health`,
            reuseExistingServer: false,
            timeout: 60_000,
            env: {
              NIP_BRIDGE_FIXTURE_TOKEN: process.env.NIP_BRIDGE_FIXTURE_TOKEN ?? 'nip-e2e-bridge-token',
              NIP_BRIDGE_FIXTURE_PORT: nipBridgePort,
            },
          },
          {
            command: 'node scripts/start-nip-e2e.mjs',
            url: `http://127.0.0.1:${nipHttpPort}/health`,
            reuseExistingServer: false,
            timeout: Number(process.env.PLAYWRIGHT_NIP_STARTUP_TIMEOUT ?? 600_000),
            env: {
              NIP_E2E_HTTP_PORT: nipHttpPort,
              NIP_RIGA_BRIDGE_URL: `http://127.0.0.1:${nipBridgePort}`,
            },
          },
        ]
      : []),
  ],
})
