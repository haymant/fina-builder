import { describe, expect, it, vi, beforeEach } from 'vitest'
import { setScraperTransport, type ScraperTransport } from '../../../api/scraperTransport'
import { scraperApi } from '../scraperApi'

const calls: Array<{ name: string; args: unknown }> = []
const callToolMock = vi.fn(async (name: string, args?: unknown): Promise<unknown> => {
  calls.push({ name, args })
  // Echo the args back so the test can assert the wire shape.
  return { echo: args }
})

describe('scraperApi (service layer — components never call the sidecar directly)', () => {
  beforeEach(() => {
    calls.length = 0
    callToolMock.mockClear()
    setScraperTransport({ callTool: callToolMock } as unknown as ScraperTransport)
  })

  it('scrape_status is called with no run_id by default', async () => {
    await scraperApi.scrapeStatus()
    expect(calls).toEqual([{ name: 'scrape_status', args: {} }])
  })

  it('scrape_schedule sends snake_case args with budgets', async () => {
    await scraperApi.scrapeSchedule({ siteId: 'alpaca-news', pollIntervalMin: 5, enabled: true, llmDailyBudget: 15, thesisDailyBudget: 3 })
    expect(calls[0]).toEqual({
      name: 'scrape_schedule',
      args: { site_id: 'alpaca-news', poll_interval_min: 5, enabled: true, llm_daily_budget: 15, thesis_daily_budget: 3 },
    })
  })

  it('scrape_trigger passes the selected site ids', async () => {
    await scraperApi.scrapeTrigger({ sites: ['alpaca-news', 'nasdaq'] })
    expect(calls[0]).toEqual({ name: 'scrape_trigger', args: { sites: ['alpaca-news', 'nasdaq'], force: undefined } })
  })

  it('scrape_backload caps are the caller’s job — the args carry days and dry_run', async () => {
    await scraperApi.scrapeBackload({ days: 90, dryRun: true })
    expect(calls[0]).toEqual({ name: 'scrape_backload', args: { days: 90, sites: undefined, dry_run: true, end_date: undefined } })
  })

  it('query_entities defaults to a 1h bucket with the trend', async () => {
    await scraperApi.queryEntities({ asOf: '2026-11-24T16:00:00Z' })
    expect(calls[0]).toEqual({
      name: 'query_entities',
      args: { as_of: '2026-11-24T16:00:00Z', entity: undefined, ticker: undefined, start: undefined, limit: 50, bucket: '1h', include_trend: true, llm_verified_only: undefined },
    })
  })

  it('query_triage passes tickers and the as_of', async () => {
    await scraperApi.queryTriage({ asOf: '2026-11-24T16:00:00Z', tickers: ['NVDA'] })
    expect(calls[0].name).toBe('query_triage')
    expect((calls[0].args as Record<string, unknown>).tickers).toEqual(['NVDA'])
  })

  it('lists workers and jobs through the worker MCP tools and unwraps API data envelopes', async () => {
    callToolMock.mockResolvedValueOnce({ data: { items: [], next_cursor: null }, meta: {} })
    callToolMock.mockResolvedValueOnce({ data: { items: [], next_cursor: null }, meta: {} })
    await expect(scraperApi.listWorkers()).resolves.toEqual({ items: [], next_cursor: null })
    await expect(scraperApi.listJobs()).resolves.toEqual({ items: [], next_cursor: null })
    expect(callToolMock.mock.calls.map(([name, args]) => ({ name, args }))).toEqual([
      { name: 'workers__list', args: { limit: 200 } },
      { name: 'jobs__list', args: { limit: 200 } },
    ])
  })

  it('sends typed worker create, update, archive, and manual-run arguments', async () => {
    const worker = {
      worker_id: 'ttu-worker', display_name: 'TTU Worker', enabled: true,
      schedule: { kind: 'manual' as const, timezone: 'UTC', interval_minutes: null, cron_expression: null },
      source_ids: ['toptradersunplugged'], max_items_per_source: 10, per_source_overrides: {},
    }
    callToolMock.mockResolvedValue({ data: { worker_id: worker.worker_id }, meta: {} })
    await scraperApi.createWorker({ worker, idempotencyKey: 'create-1' })
    await scraperApi.updateWorker({ workerId: worker.worker_id, expectedRevision: 'rev-1', idempotencyKey: 'update-1', worker })
    await scraperApi.archiveWorker({ workerId: worker.worker_id, expectedRevision: 'rev-2', confirm: true })
    await scraperApi.runWorkerNow({ workerId: worker.worker_id, expectedRevision: 'rev-2', idempotencyKey: 'run-1' })
    const toolCalls = callToolMock.mock.calls.map(([name, args]) => ({ name, args }))
    expect(toolCalls.map(({ name }) => name)).toEqual(['workers__create', 'workers__update', 'workers__delete', 'workers__run_now'])
    expect(toolCalls[0].args).toEqual({ worker, idempotency_key: 'create-1' })
    expect(toolCalls[1].args).toEqual({ worker_id: 'ttu-worker', expected_revision: 'rev-1', idempotency_key: 'update-1', worker })
    expect(toolCalls[2].args).toEqual({ worker_id: 'ttu-worker', expected_revision: 'rev-2', confirm: true })
    expect(toolCalls[3].args).toEqual({ worker_id: 'ttu-worker', expected_revision: 'rev-2', idempotency_key: 'run-1' })
  })

  it('reads canonical profiles from the list_site_profiles MCP result', async () => {
    const profile = { source_id: 'ttu', site_kind: 'podcast', profile_schema_version: 1, revision: 'rev-1', enabled: true, archived_at: null, profile: { id: 'ttu' } }
    callToolMock.mockResolvedValueOnce({ status: 'ok', data: [profile], count: 1 })
    await expect(scraperApi.listCanonicalSiteProfiles()).resolves.toEqual([profile])
    expect(callToolMock.mock.calls.map(([name, args]) => ({ name, args }))).toEqual([{ name: 'list_site_profiles', args: {} }])
  })

  it('uses canonical profile tools with explicit kind, schema version, and revision guards', async () => {
    const profile = { source_id: 'ttu', site_kind: 'podcast', profile_schema_version: 1, revision: 'rev-2', enabled: true, archived_at: null, profile: { id: 'ttu', kind: 'podcast' } }
    callToolMock.mockResolvedValue({ status: 'ok', data: profile })
    await scraperApi.getCanonicalSiteProfile('ttu')
    await scraperApi.createCanonicalSiteProfile(JSON.stringify(profile.profile))
    await scraperApi.saveCanonicalSiteProfile({ sourceId: 'ttu', siteKind: 'podcast', profileSchemaVersion: 1, enabled: true, expectedRevision: 'rev-1', profileJson: JSON.stringify(profile.profile) })
    await scraperApi.saveCanonicalSiteProfile({ sourceId: 'existing-source', siteKind: 'podcast', profileSchemaVersion: 1, enabled: true, profileJson: JSON.stringify({ ...profile.profile, id: 'existing-source' }) })
    await scraperApi.archiveCanonicalSiteProfile({ sourceId: 'ttu', expectedRevision: 'rev-2', confirm: true })
    expect(callToolMock.mock.calls.map(([name, args]) => ({ name, args }))).toEqual([
      { name: 'get_site_profile', args: { source_id: 'ttu' } },
      { name: 'create_site_profile', args: { profile_json: JSON.stringify(profile.profile) } },
      { name: 'save_site_profile', args: { source_id: 'ttu', site_kind: 'podcast', profile_schema_version: 1, enabled: true, expected_revision: 'rev-1', profile_json: JSON.stringify(profile.profile) } },
      { name: 'save_site_profile', args: { source_id: 'existing-source', site_kind: 'podcast', profile_schema_version: 1, enabled: true, profile_json: JSON.stringify({ ...profile.profile, id: 'existing-source' }) } },
      { name: 'archive_canonical_site_profile', args: { source_id: 'ttu', expected_revision: 'rev-2', confirm: true } },
    ])
  })
})
