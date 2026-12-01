import { createHash } from 'node:crypto'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect, test } from './fixtures/test'
import { TAG } from './support/tags'
import { WorkspacePage } from './pages/WorkspacePage'

type RpcResponse = { result?: { structuredContent?: unknown; content?: Array<{ text?: string }>; isError?: boolean }; error?: { message?: string } }

async function connectNip(request: APIRequestContext) {
  let sessionId: string | null = null
  let nextId = 1
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const notification = method.startsWith('notifications/')
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const response = await request.post('http://127.0.0.1:4173/nip/mcp', {
      headers,
      data: { jsonrpc: '2.0', ...(notification ? {} : { id: nextId++ }), method, params },
      timeout: 30_000,
    })
    const returnedSessionId = response.headers()['mcp-session-id']
    if (returnedSessionId) sessionId = returnedSessionId
    const body = await response.text()
    expect(response.ok(), `NIP MCP ${method} failed: HTTP ${response.status()} ${body}`).toBe(true)
    if (notification) return {}
    const parsed = JSON.parse(body) as RpcResponse
    if (parsed.error) throw new Error(`NIP MCP ${method}: ${parsed.error.message ?? body}`)
    return parsed.result ?? {}
  }

  await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'playwright-nip-thesis-journey', version: '1.0.0' },
  })
  await rpc('notifications/initialized')
  return async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
    const result = await rpc('tools/call', { name, arguments: args })
    if (result.isError) {
      const detail = result.content?.map((item) => item.text ?? '').join('\n')
      throw new Error(`NIP tool ${name} failed: ${detail}`)
    }
    if (result.structuredContent !== undefined) return result.structuredContent as T
    const text = result.content?.find((item) => item.text)?.text
    return (text ? JSON.parse(text) : null) as T
  }
}

async function stubFixtureScraperInventory(page: Page) {
  // NIP remains the system under test. The only worker exposed to this browser
  // flow is the explicitly synthetic profile injected into its disposable lake.
  await page.route('**/fina-scraper/mcp', async (route) => {
    const body = route.request().postDataJSON() as { id?: number; method?: string; params?: { name?: string } }
    if (body.method === 'notifications/initialized') {
      await route.fulfill({ status: 202, body: '' })
      return
    }
    let result: Record<string, unknown> = {}
    if (body.method === 'initialize') {
      result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'scraper-synthetic-worker-fixture', version: '0.1.0' } }
    } else if (body.method === 'tools/call' && body.params?.name === 'scrape_status') {
      result = { structuredContent: {
        last_run: null,
        lake: { items: 0, entities: 0, claims: 0, edges: 0, prices: 0, backtests: 0, max_ingested_at: null },
        schedules: [],
        budgets: { date: '2026-11-27', llm_daily_budget: 0, llm_reviews_today: 0, thesis_daily_budget: 0, theses_today: 0 },
        site_inventory: [
          { site_id: 'nip-e2e-binding-profile', display_name: 'Top Trader Unplugged — synthetic Playwright fixture', kind: 'podcast', enabled: true, poll_interval_min: 60, feed_url: 'https://nip-e2e-binding.test/feed.xml', source_seed_status: 'fixture_only', schedule_seed_status: 'fixture_only', credential_status: 'not_required' },
          { site_id: 'nip-e2e-disabled-profile', display_name: 'Disabled synthetic podcast profile', kind: 'podcast', enabled: false, poll_interval_min: 60, feed_url: 'https://nip-e2e-binding.test/disabled.xml', source_seed_status: 'fixture_only', schedule_seed_status: 'fixture_only', credential_status: 'not_required' },
          { site_id: 'nip-e2e-rss-profile', display_name: 'Synthetic RSS profile', kind: 'rss', enabled: true, poll_interval_min: 60, feed_url: null, source_seed_status: 'fixture_only', schedule_seed_status: 'fixture_only', credential_status: 'not_required' },
        ],
      } }
    } else if (body.method === 'tools/call' && body.params?.name === 'query_claim_corroboration') {
      result = { structuredContent: { claim: {}, source_count: 0, distinct_source_count: 0, corroboration_score: 0, agreeing: [], contradicting: [] } }
    }
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Mcp-Session-Id': 'scraper-synthetic-worker-session' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) })
  })
}

async function addFixtureFeed(page: Page, sourceId: string, feedFile = 'feed.xml') {
  const fixturePort = process.env.NIP_FIXTURE_PORT ?? '8795'
  await page.getByTestId('tab-sources').click()
  await page.getByTestId('add-source-open').click()
  const dialog = page.getByRole('dialog', { name: 'Add a source' })
  const form = dialog.getByTestId('add-source-form')
  await form.getByLabel('Source ID').fill(sourceId)
  await form.getByLabel('Podcast feed URL').fill(`http://127.0.0.1:${fixturePort}/fixture/${feedFile}`)
  await form.getByLabel('Show name').fill('E2E Journey Corpus')
  await form.getByLabel('Rights statement').fill('Synthetic fixture approved for local processing and retention.')
  const approve = form.getByRole('button', { name: 'Approve and sync' })
  await expect(approve).toBeDisabled()
  await form.getByLabel(/I confirm access and retention rights/).check()
  await expect(approve).toBeEnabled()
  await approve.click()
  const savedSource = page.getByTestId(`source-table-row-${sourceId}`)
  await expect(savedSource).toContainText('E2E Journey Corpus')
  await expect(savedSource).toContainText('active')
  await page.getByTestId('tab-overview').click()
}

async function addAndBindAcquisitionFixture(page: Page, sourceId: string, nip: Awaited<ReturnType<typeof connectNip>>) {
  const feedUrl = 'https://nip-e2e-binding.test/feed.xml'
  const displayName = 'Top Trader Unplugged — synthetic Playwright fixture'
  const editedDisplayName = 'Top Trader Unplugged — edited synthetic Playwright fixture'
  await page.getByTestId('tab-sources').click()
  await expect(page.locator('[data-testid^="scraper-inventory-row-"]')).toHaveCount(3)
  await expect(page.getByTestId('worker-profile-eligibility')).toContainText('1 of 3 YAML profiles')
  await page.getByTestId('add-source-open').click()
  const dialog = page.getByRole('dialog', { name: 'Add a source' })
  const form = dialog.getByTestId('add-source-form')
  await form.getByLabel('Start from worker profile').selectOption('nip-e2e-binding-profile')
  await expect(form.getByLabel('Source ID')).toHaveValue('nip-e2e-binding-profile')
  await expect(form.getByLabel('Show name')).toHaveValue(displayName)
  await expect(form.getByLabel('Podcast feed URL')).toHaveValue(feedUrl)
  await expect(form.getByLabel('Poll interval (minutes)')).toHaveValue('60')
  await form.getByLabel('Source ID').fill(sourceId)
  await form.getByLabel('Rights statement').fill('Synthetic Playwright fixture only; no public podcast access or real-world rights assertion.')
  const approve = form.getByRole('button', { name: 'Approve and sync' })
  await expect(approve).toBeDisabled()
  await form.getByLabel(/I confirm access and retention rights/).check()
  await approve.click()

  const sourceRow = page.getByTestId(`source-table-row-${sourceId}`)
  await expect(sourceRow).toContainText(displayName)
  await sourceRow.getByTestId(`source-edit-${sourceId}`).click()
  const editForm = page.getByTestId(`edit-source-${sourceId}`)
  await expect(editForm).toBeVisible()
  await editForm.getByLabel('Display name').fill(editedDisplayName)
  await editForm.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId(`source-table-row-${sourceId}`)).toContainText(editedDisplayName)
  await expect(page.getByTestId('source-drawer')).toHaveCount(0)
  const persistedEditedSources = await nip<Array<{ source_id: string; display_name: string }>>('list_sources', { include_removed: true })
  expect(persistedEditedSources).toEqual(expect.arrayContaining([
    expect.objectContaining({ source_id: sourceId, display_name: editedDisplayName }),
  ]))

  await page.getByTestId('tab-schedules').click()
  const unboundRunNow = page.getByTestId(`acquisition-run-now-${sourceId}`)
  await expect(unboundRunNow).toBeVisible()
  await expect(unboundRunNow).toBeDisabled()
  await expect(page.getByTestId(`acquisition-run-reason-${sourceId}`)).toContainText('No reviewed binding')
  await page.getByTestId('tab-sources').click()

  const bindingForm = page.getByTestId('acquisition-binding-form')
  await expect(bindingForm.getByLabel('Worker profile').locator('option')).toHaveCount(2)
  await bindingForm.getByLabel('Worker profile').selectOption('nip-e2e-binding-profile')
  await bindingForm.getByLabel('NIP source').selectOption(sourceId)
  await bindingForm.getByLabel('Reviewed by').fill('playwright-fixture-reviewer')
  await bindingForm.getByLabel('Review note').fill('Synthetic source and exact fixture feed URL verified for this isolated test.')
  await bindingForm.getByTestId('binding-confirm').check()
  await bindingForm.getByTestId('binding-submit').click()
  await expect(page.getByTestId('acquisition-binding-row-nip-e2e-binding-profile')).toContainText(sourceId)
  await expect(page.getByTestId('acquisition-binding-state-nip-e2e-binding-profile')).toHaveText('bound')
}

async function recordUpstreamTestArtifacts(
  nip: Awaited<ReturnType<typeof connectNip>>,
  eventId: string,
  claimId: string,
) {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const thesisId = `playwright-test-thesis-${suffix}`
  const transcriptId = `playwright-test-transcript-${suffix}`
  const backtestId = `playwright-test-backtest-${suffix}`
  const timestamp = new Date().toISOString()
  const scripts = [
    'Synthetic Playwright fixture only; no investment conclusion is asserted.',
    'The extracted source claim has not been reviewed and remains ineligible for thesis-grade use.',
  ]
  const transcriptHash = createHash('sha256').update(scripts.join('\n')).digest('hex')

  // These are explicit upstream test fixtures, not artifacts produced by the UI journey.
  // The test deliberately cites the still-unreviewed extracted claim so Video must block it.
  const thesis = {
    thesis_id: thesisId,
    title: `TEST FIXTURE — not an investment conclusion (${suffix})`,
    entity_symbol: null,
    direction: 'neutral',
    horizon: null,
    as_of: timestamp,
    thesis_basis: 'llm_verified_only',
    confidence_millis: null,
    reason: 'Synthetic upstream artifact for testing Narrative → Video handoff only; its cited claim is intentionally unreviewed.',
    status: 'transcript_ready',
    invalidation_condition: 'This test fixture expires when the Playwright run ends; it makes no market assertion.',
    what_would_change_mind: 'Only a real upstream research/review run could change this fixture; none is claimed here.',
    claim_ids: [claimId],
    rejected_claims: [],
    created_at: timestamp,
    updated_at: timestamp,
  }
  const transcript = {
    transcript_id: transcriptId,
    thesis_id: thesisId,
    transcript_hash: transcriptHash,
    summary: 'Synthetic UI contract fixture; it explicitly states that the extracted claim remains unreviewed.',
    beats: scripts.map((script, index) => ({
      ordinal: index + 1,
      title: index === 0 ? 'Test-only disclosure' : 'Review boundary',
      script,
      evidence_refs: index === 0
        ? [{ kind: 'event', item_id: eventId }]
        : [{ kind: 'claim', claim_id: claimId, evidence_span: 'unreviewed claim; not thesis-grade' }],
    })),
    fina_import_path: null,
    created_at: timestamp,
  }
  const backtestEvidence = {
    backtest_id: backtestId,
    thesis_id: thesisId,
    run_id_a: `not-executed-a-${suffix}`,
    run_id_b: `not-executed-b-${suffix}`,
    config_fingerprint: null,
    metrics_a: {},
    metrics_b: {},
    delta: {},
    verdict: 'could_not_run',
    could_not_run_reason: 'The Playwright fixture intentionally did not execute a strategy backtest; no performance metrics or delta are claimed.',
    recorded_at: timestamp,
    source: 'playwright:e2e-upstream-fixture-not-a-backtest-result',
  }

  await nip('save_thesis', { thesis })
  await nip('save_transcript', { transcript })
  await nip('save_backtest_evidence', { backtest_evidence: backtestEvidence })
  return { thesis, transcript, backtestEvidence }
}

test('an empty disposable NIP lake reaches a thesis-origin video episode without upgrading an unreviewed claim', {
  tag: [TAG.journey.narrativeSetup, TAG.journey.narrativeIngestion, TAG.journey.narrativeEvidenceReview, TAG.feature.narrativeSetup, TAG.feature.narrativeSources, TAG.feature.narrativeClaims, TAG.feature.videoWorkspace, TAG.dependency.nip, TAG.priority.p0],
}, async ({ page, request }) => {
  test.skip(process.env.PLAYWRIGHT_NIP !== 'on', 'run with PLAYWRIGHT_NIP=on and a fresh NIP_E2E_RUN_ID for the real loopback NIP service')
  test.setTimeout(240_000)
  const runId = process.env.NIP_E2E_RUN_ID
  expect(runId, 'PLAYWRIGHT_NIP=on requires the launcher-provided fresh NIP_E2E_RUN_ID').toBeTruthy()

  const nip = await connectNip(request)
  await stubFixtureScraperInventory(page)
  const initialResource = await nip<{ event_count: number; claim_count: number; database_path: string }>('nip_resource_status')
  expect(initialResource.event_count, 'the disposable NIP lake must be empirically empty before UI ingestion').toBe(0)
  expect(initialResource.claim_count).toBe(0)
  expect(initialResource.database_path).toContain(`${runId}/_nip`)
  expect(await nip<unknown[]>('list_sources', { include_removed: true })).toEqual([])
  expect(await nip<unknown[]>('list_theses')).toEqual([])

  const provider = await nip<{ provider_kind: string; provider_id: string; model: string; remote: boolean; consent: string }>('nip_provider_status')
  expect(provider.provider_kind).toBe('remote')
  expect(provider.provider_id).toBe('riga-fixture-provider')
  expect(provider.model).toBe('fixture-claim-model')
  expect(provider.remote).toBe(true)
  expect(provider.consent).not.toBe('granted')

  const workspace = new WorkspacePage(page)
  await workspace.open()
  await page.getByTestId('menu-narrative').click()
  await page.getByTestId('menuitem-narrative-overview').click()
  await expect(page.getByRole('heading', { name: 'Narrative Intelligence' })).toBeVisible()

  const checklist = page.getByTestId('nip-setup-checklist')
  await expect(checklist).toContainText(/DuckDB schema v\d+/)
  await expect(checklist).toContainText('Extraction provider')
  await expect(checklist).toContainText('Approved source')
  await expect(page.getByTestId('canonical-event-id')).toHaveCount(0)
  await expect(page.getByTestId('tab-sources')).toHaveAttribute('aria-selected', 'false')

  const acquisitionSourceId = `toptradersunplugged-${runId}`
  await addAndBindAcquisitionFixture(page, acquisitionSourceId, nip)
  await page.getByTestId('tab-schedules').click()
  const runNow = page.getByTestId(`acquisition-run-now-${acquisitionSourceId}`)
  await expect(runNow).toBeEnabled()
  await runNow.click()
  await expect(page.getByTestId('acquisition-run-notice')).toContainText('Submitted NIP acquisition job')

  type CompletedAcquisition = {
    job_id: string
    state: string
    accepted_items: number
    item_outcomes: Array<{ event_id: string | null; status: string }>
  }
  let completedAcquisition: CompletedAcquisition | undefined
  await expect.poll(async () => {
    const jobs = await nip<CompletedAcquisition[]>('list_acquisition_jobs', { source_id: acquisitionSourceId, limit: 10 })
    completedAcquisition = jobs[0]
    return completedAcquisition?.state ?? 'not-created'
  }, { timeout: 60_000 }).toBe('succeeded')
  expect(completedAcquisition?.accepted_items).toBe(1)
  const acquiredEventId = completedAcquisition?.item_outcomes[0]?.event_id
  expect(acquiredEventId).toBeTruthy()
  await page.getByTestId('refresh-acquisition-jobs').click()
  await expect(page.getByTestId(`acquisition-job-${completedAcquisition!.job_id}`)).toContainText('succeeded')
  await expect(page.getByTestId(`acquisition-job-${completedAcquisition!.job_id}`)).toContainText('1 accepted')

  const acquiredEvent = await nip<{ event_id: string; content_text: string }>('get_event', { event_id: acquiredEventId! })
  expect(acquiredEvent.content_text).toContain('Atlas Quant reports strong inflows.')
  const acquisitionClaimAnnotations = await nip<Array<{ claim_id: string; event_id: string; evidence_quote: string }>>('list_nip_claim_annotations', { limit: 100, offset: 0 })
  const acquisitionClaim = acquisitionClaimAnnotations.find((item) => item.event_id === acquiredEventId)
  expect(acquisitionClaim).toMatchObject({ evidence_quote: 'Atlas Quant reports strong inflows.' })
  const acquisitionMentions = await nip<Array<{ mention_id: string; event_id: string; resolution_status: string; evidence: Array<{ quote: string }> }>>('list_nip_entity_mentions', { limit: 100, unresolved_only: true })
  const acquisitionMention = acquisitionMentions.find((item) => item.event_id === acquiredEventId)
  expect(acquisitionMention?.evidence[0]?.quote).toBe('Atlas Quant')
  const resolution = await nip<{ entity: { entity_id: string; display_name: string } }>('review_nip_entity_mention', {
    mention_id: acquisitionMention!.mention_id,
    decision_kind: 'resolve',
    entity_kind: 'company',
    display_name: 'Atlas Quant',
    reviewer: 'playwright-fixture-reviewer',
    reason: 'The synthetic fixture transcript explicitly names this test-only entity.',
  })
  expect(resolution.entity.display_name).toBe('Atlas Quant')
  await nip('review_nip_claim', {
    claim_id: acquisitionClaim!.claim_id,
    review_status: 'accepted',
    reviewer: 'playwright-fixture-reviewer',
    reason: 'The synthetic fixture quote exactly matches the retained transcript.',
  })

  const hypothesisTime = new Date().toISOString()
  const hypothesis = {
    thesis_id: `playwright-fixture-hypothesis-${runId}`,
    title: 'TEST FIXTURE — Atlas Quant inflow hypothesis',
    entity_symbol: null,
    direction: 'neutral',
    horizon: 'synthetic test only',
    as_of: hypothesisTime,
    thesis_basis: 'provisional_fast_glance',
    confidence_millis: 500,
    reason: 'Synthetic Playwright hypothesis derived from the isolated acquisition fixture; not a real-world or investment conclusion.',
    status: 'draft',
    invalidation_condition: 'This fixture hypothesis is invalidated when the test run ends.',
    what_would_change_mind: 'No real-world evidence is represented in this synthetic test.',
    claim_ids: [acquisitionClaim!.claim_id],
    rejected_claims: [],
    created_at: hypothesisTime,
    updated_at: hypothesisTime,
  }
  await nip('save_thesis', { thesis: hypothesis })
  const thesesAfterAcquisition = await nip<Array<{ thesis_id: string; status: string; title: string }>>('list_theses')
  expect(thesesAfterAcquisition).toEqual(expect.arrayContaining([
    expect.objectContaining({ thesis_id: hypothesis.thesis_id, status: 'draft', title: hypothesis.title }),
  ]))

  // Verify source maintenance through the visible selection/bulk action, then
  // independently confirm that NIP persisted the lifecycle transition.
  await page.getByTestId('tab-sources').click()
  const sourceRow = page.getByTestId(`source-table-row-${acquisitionSourceId}`)
  await expect(sourceRow).toContainText('Top Trader Unplugged — edited synthetic Playwright fixture')
  await sourceRow.getByTestId(`source-select-${acquisitionSourceId}`).check()
  const bulkBar = page.getByTestId('sources-bulk-bar')
  await expect(bulkBar).toContainText('1 selected')
  await bulkBar.getByTestId('sources-bulk-remove').click()
  await expect.poll(async () => {
    const records = await nip<Array<{ source_id: string; state: string }>>('list_sources', { include_removed: true })
    const record = records.find((item) => item.source_id === acquisitionSourceId)
    const errors = await page.getByRole('alert').allTextContents()
    return JSON.stringify({ state: record?.state, errors })
  }).toContain('"state":"removed"')
  await expect(page.getByTestId('sources-action-message')).toContainText('marked removed and hidden from active lists')
  await expect(page.getByTestId(`source-table-row-${acquisitionSourceId}`)).toHaveCount(0)
  await page.getByTestId('sources-filter-removed').click()
  await expect(page.getByTestId(`source-state-${acquisitionSourceId}`)).toHaveText('removed')
  const persistedRemovedSource = await nip<Array<{ source_id: string; state: string }>>('list_sources', { include_removed: true })
  expect(persistedRemovedSource).toEqual(expect.arrayContaining([
    expect.objectContaining({ source_id: acquisitionSourceId, state: 'removed' }),
  ]))
  await page.getByTestId('sources-filter-active').click()

  const sourceId = `e2e-journey-${runId}`
  await addFixtureFeed(page, sourceId)
  const deletableSourceId = `e2e-delete-${runId}`
  await addFixtureFeed(page, deletableSourceId, 'multi-speaker-feed.xml')
  await page.getByTestId('tab-sources').click()
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByTestId(`source-delete-${deletableSourceId}`).click()
  await expect(page.getByTestId('sources-action-message')).toContainText('permanently deleted from NIP')
  await expect.poll(async () => {
    const currentSources = await nip<Array<{ source_id: string }>>('list_sources', { include_removed: true })
    return currentSources.some((source) => source.source_id === deletableSourceId)
  }).toBe(false)
  await expect.poll(async () => {
    const currentSubscriptions = await nip<Array<{ source_id: string }>>('list_podcast_subscriptions')
    return currentSubscriptions.some((subscription) => subscription.source_id === deletableSourceId)
  }).toBe(false)
  await page.getByTestId('tab-overview').click()
  await page.getByTestId('tab-sources').click()
  await page.getByTestId(`source-table-row-${sourceId}`).waitFor({ state: 'visible' })
  await page.getByTestId('tab-overview').click()
  await expect(page.getByText('Policy outlook fixture')).toBeVisible()
  await page.getByRole('button', { name: 'Transcribe locally' }).click()
  await expect(page.getByText('Transcript committed.', { exact: false })).toBeVisible({ timeout: 120_000 })
  await expect(page.getByRole('button', { name: /Open retained transcript/ }).first()).toBeVisible()

  await page.getByRole('button', { name: /Open retained transcript/ }).first().click()
  const transcriptDialog = page.getByRole('dialog', { name: 'Retained transcript' })
  await expect(transcriptDialog).toContainText(/fixture research team expects policy/)
  await page.getByRole('button', { name: 'Show in event list' }).click()
  await expect(page.getByText(/Source-linked record/)).toBeVisible()
  const eventId = (await page.getByTestId('canonical-event-id').innerText()).trim()
  expect(eventId).not.toBe('')

  const consentPanel = page.getByTestId('event-consent')
  await expect(consentPanel).toBeVisible()
  await expect(consentPanel).toContainText('fixture-claim-model')
  await page.getByTestId('event-consent-grant').click()
  await expect(page.getByTestId('event-consent')).toHaveCount(0)
  await expect.poll(async () => (await nip<{ consent: string }>('nip_provider_status')).consent).toBe('granted')

  await page.getByRole('button', { name: 'Extract claims' }).click()
  await expect(page.locator('.event-detail').getByText('1 claim committed with source evidence.')).toBeVisible()
  const event = await nip<{ event_id: string; content_text: string }>('get_event', { event_id: eventId })
  expect(event.event_id).toBe(eventId)
  expect(event.content_text).toContain('fixture research team expects policy')
  const claims = await nip<Array<{ claim_id: string; claim_text: string; extraction_tier?: string | null; review_status?: string | null; evidence: Array<{ event_id: string; quote: string | null; start_offset: number | null; end_offset: number | null }> }>>('list_claims')
  const claim = claims.find((item) => item.evidence.some((span) => span.event_id === eventId))
  expect(claim, 'the transcript must produce a persisted claim linked to its canonical event').toBeTruthy()
  expect(claim!.evidence[0]!.quote).toBeTruthy()
  expect(event.content_text.slice(claim!.evidence[0]!.start_offset!, claim!.evidence[0]!.end_offset!)).toBe(claim!.evidence[0]!.quote)
  expect(['llm_verified', 'llm_corrected']).not.toContain(claim!.review_status)

  const { thesis, transcript, backtestEvidence } = await recordUpstreamTestArtifacts(nip, eventId, claim!.claim_id)
  expect((await nip<Array<Record<string, unknown>>>('list_theses')).some((item) => item.thesis_id === thesis.thesis_id)).toBe(true)
  expect(await nip('list_transcripts', { thesis_id: thesis.thesis_id })).toMatchObject([{ transcript_id: transcript.transcript_id, thesis_id: thesis.thesis_id, transcript_hash: transcript.transcript_hash }])
  expect(await nip('list_backtest_evidence', { thesis_id: thesis.thesis_id })).toMatchObject([{ backtest_id: backtestEvidence.backtest_id, verdict: 'could_not_run', delta: {} }])

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Narrative Intelligence' })).toBeVisible()
  await page.getByTestId('nav-thesis').click()
  const thesisRow = page.getByTestId(`thesis-row-${thesis.thesis_id}`)
  await expect(thesisRow).toContainText('TEST FIXTURE')
  await expect(page.getByTestId(`thesis-transcript-${transcript.transcript_id}`)).toBeVisible()
  await expect(page.getByTestId(`thesis-backtest-${backtestEvidence.backtest_id}`)).toContainText('could not run')
  await expect(page.getByTestId('thesis-send-to-video')).toBeEnabled()
  await page.getByTestId('thesis-send-to-video').click()

  await expect(page.getByRole('heading', { name: 'Video Workspace' })).toBeVisible()
  const handoff = await page.evaluate(() => JSON.parse(localStorage.getItem('fina.location.v1') ?? 'null')) as Record<string, unknown>
  expect(handoff).toMatchObject({ kind: 'video', view: 'projects', thesisId: thesis.thesis_id, transcriptId: transcript.transcript_id })
  const projectTitle = `Test-only thesis video ${runId}`
  await page.getByLabel('Project title').fill(projectTitle)
  await page.getByLabel('Audience').fill('Playwright UI contract test; not for publication')
  await page.getByRole('button', { name: 'Create project' }).click()
  await expect(page.getByRole('heading', { level: 1, name: projectTitle })).toBeVisible()
  await page.getByRole('button', { name: 'Create episode' }).click()
  await expect(page.getByRole('heading', { name: `${projectTitle} · Episode 1` })).toBeVisible()

  const thesisCard = page.getByTestId('thesis-card')
  await expect(thesisCard).toContainText(transcript.transcript_id)
  await expect(page.getByTestId('thesis-verification')).toContainText('thesis_claim_not_llm_verified')
  await expect(page.getByTestId('thesis-verification')).toContainText('0 of 1 cited claim(s) re-verified')
  await expect(page.getByTestId('backtest-table')).toContainText('The Playwright fixture intentionally did not execute a strategy backtest')
  await expect(page.getByTestId('backtest-table')).not.toContainText('Δ 0')

  await page.getByTestId('thesis-start-episode').click()
  await expect(page.getByTestId('video-episode-workspace')).toBeVisible()
  await expect(page.getByTestId('thesis-entry')).toContainText('Thesis video')
  await expect(page.getByTestId('thesis-verification')).toContainText('thesis_claim_not_llm_verified')
  await expect(page.getByTestId('thesis-build-storyboard')).toBeDisabled()
  await expect(page.getByTestId('video-render-button')).toBeDisabled()

  const projects = await nip<Array<{ project_id: string; title: string }>>('list_video_projects')
  const project = projects.find((item) => item.title === projectTitle)
  expect(project).toBeTruthy()
  const episodes = await nip<Array<{ episode_id: string; project_id: string; origin: string; thesis_id: string; transcript_id: string; transcript_hash: string }>>('list_video_episodes', { project_id: project!.project_id })
  const thesisEpisode = episodes.find((item) => item.origin === 'thesis')
  expect(thesisEpisode).toMatchObject({
    project_id: project!.project_id,
    thesis_id: thesis.thesis_id,
    transcript_id: transcript.transcript_id,
    transcript_hash: transcript.transcript_hash,
  })
  expect(await nip('list_video_episode_visual_specs', { project_id: project!.project_id, episode_id: thesisEpisode!.episode_id })).toEqual([])
  expect(await nip('list_video_evidence', { episode_id: thesisEpisode!.episode_id, episode_revision: 1 })).toEqual([])

  // Verify the claim is still unreviewed in NIP after the entire handoff.
  const finalClaims = await nip<Array<{ claim_id: string; extraction_tier?: string | null; review_status?: string | null }>>('list_claims')
  const finalClaim = finalClaims.find((item) => item.claim_id === claim!.claim_id)
  expect(finalClaim?.review_status).not.toBe('llm_verified')
  expect(finalClaim?.review_status).not.toBe('llm_corrected')
})
