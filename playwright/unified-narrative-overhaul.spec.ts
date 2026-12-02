import { expect, test } from './fixtures/test'
import { TAG } from './support/tags'

/**
 * Acceptance journey for the unified fina-scraper runtime. The runner starts
 * one disposable host/store plus local TTU-shaped fixtures; the only direct
 * HTTP request in this spec is a read-only runtime readiness check.
 *
 * Stable selector contract is listed in docs/NIP_FINASCRAPER_UNIFICATION_PLAN.md
 * and docs/FINA_UNIFIED_API_MCP_SPEC.md. This test remains opt-in until all
 * user-facing selectors and API-backed flows are implemented.
 */

type SiteProfile = {
  source_id: string
  display_name: string
  locator: string
  source_kind: 'podcast' | 'other'
  rights: { status: 'approved'; statement: string }
  profile: Record<string, unknown>
}

const apiOrigin = process.env.FINA_UNIFIED_API_ORIGIN ?? 'http://127.0.0.1:18794'
const fixtureOrigin = process.env.FINA_UNIFIED_FIXTURE_ORIGIN ?? 'http://127.0.0.1:18795'
const acquisitionTopK = 10

function profileFor(sourceId: string, index: number, runId: string): SiteProfile {
  const nativeTranscript = index === 0
  const feedUrl = `${fixtureOrigin}/fixture/${nativeTranscript ? 'podcast-native-transcript.xml' : 'rss.xml'}`
  return {
    source_id: sourceId,
    display_name: `Unified E2E site ${index + 1}`,
    locator: feedUrl,
    source_kind: nativeTranscript ? 'podcast' : 'other',
    rights: {
      status: 'approved',
      statement: `Synthetic local fixture for isolated Playwright run ${runId}; no external rights are asserted.`,
    },
    profile: {
      id: sourceId,
      name: `Unified E2E site ${index + 1}`,
      kind: nativeTranscript ? 'podcast' : 'rss',
      base_url: fixtureOrigin,
      enabled: true,
      notes: 'Disposable local Playwright fixture only.',
      full_text: true,
      discovery: {
        rss: null,
        sitemap: null,
        feed_url: feedUrl,
        article_url: null,
        api_url: null,
        poll_interval_min: 1,
      },
      politeness: {
        delay_ms: 0,
        max_concurrency: 1,
        respect_robots_txt: false,
        user_agent: 'fina-unified-playwright-fixture',
      },
      extraction: {
        strategy_order: ['rss', 'transcript', 'asr'],
        list_selector: null,
        title_selector: null,
        audio_selector: null,
        transcript_selector: '#player-transcript',
        transcript_url_pattern: null,
        drop_selectors: ['script', 'style'],
        keep_links: true,
      },
      asr: {
        enabled: true,
        model: 'base.en',
        language: 'en',
        initial_prompt: null,
      },
      nlp: null,
      alpaca: null,
      bars: null,
      edgar: null,
    },
  }
}

async function openNarrativeWorkspace(page: import('@playwright/test').Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.getByTestId('menu-narrative').click()
  await page.getByTestId('menuitem-narrative-overview').click()
  await expect(page.getByRole('heading', { name: 'Narrative Intelligence' })).toBeVisible()
}

async function goToSourcePage(page: import('@playwright/test').Page, target: 1 | 2) {
  const currentPage = page.getByTestId('source-current-page')
  const current = Number(await currentPage.getAttribute('data-page'))
  if (current === target) return
  await page.getByTestId(target === 1 ? 'source-first-page' : 'source-next-page').click()
  await expect(currentPage).toHaveAttribute('data-page', String(target))
}

async function createSite(
  page: import('@playwright/test').Page,
  sourceId: string,
  feedUrl: string,
  sourceKind: SiteProfile['source_kind'],
  siteKind: 'rss' | 'podcast',
  archiveAfterEdit = true,
) {
  await page.getByTestId('tab-sources').click()
  await page.getByTestId('source-create').click()
  const form = page.getByTestId('source-form')
  const profile = profileFor(sourceId, siteKind === 'podcast' ? 0 : 1, 'single-crud').profile
  profile.name = 'Single CRUD E2E source'
  profile.discovery = { ...(profile.discovery as Record<string, unknown>), feed_url: feedUrl }
  await form.getByLabel('Profile JSON').fill(JSON.stringify(profile, null, 2), { timeout: 5_000 })
  await form.getByRole('button', { name: 'Validate and create' }).click()
  const row = page.getByTestId(`source-row-${sourceId}`)
  await expect(row).toContainText('Single CRUD E2E source')
  await row.getByTestId('source-edit').click()
  const edited = { ...profile, name: 'Single CRUD E2E source edited' }
  await page.getByTestId('source-form').getByLabel('Profile JSON').fill(JSON.stringify(edited, null, 2), { timeout: 5_000 })
  await page.getByTestId('source-form').getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByTestId(`source-row-${sourceId}`)).toContainText('Single CRUD E2E source edited')
  await expect(page.getByTestId(`source-row-${sourceId}`)).toHaveAttribute('data-revision', /.+/)
  if (archiveAfterEdit) {
    page.once('dialog', (dialog) => void dialog.accept())
    await page.getByTestId(`source-row-${sourceId}`).getByTestId('source-archive').click()
    await expect(page.getByTestId(`source-row-${sourceId}`)).toHaveCount(0)
    await page.getByTestId('source-show-archived').check()
    await expect(page.getByTestId(`source-row-${sourceId}`)).toContainText('archived')
  }
}

test('unified source CRUD, 40-site batch, scheduled acquisition, narrative features, and R&D experiment', {
  tag: [TAG.journey.unifiedOverhaul, TAG.priority.p0, TAG.feature.narrative, TAG.feature.rd],
}, async ({ page, request }) => {
  test.skip(
    process.env.PLAYWRIGHT_FINA_UNIFIED !== 'on',
    'unified host/UI are not cut over yet; opt in only against a fresh disposable unified runtime',
  )
  test.setTimeout(20 * 60_000)
  page.setDefaultTimeout(5_000)

  const ready = await request.get(`${apiOrigin}/api/v1/health`, { timeout: 10_000 })
  expect(ready.ok(), `unified runtime not reachable at ${apiOrigin}`).toBeTruthy()
  const health = await ready.json() as { data?: { runtime?: string; store?: { ready?: boolean }; schema_version?: number } }
  expect(health.data?.runtime).toBe('fina-scraper')
  expect(health.data?.store?.ready).toBe(true)

  const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const sourceId = 'toptradersunplugged'
  const workerId = `ttu-e2e-worker-${runId}`
  const base = `ttu-e2e-${runId}`
  const siteProfiles = Array.from({ length: 40 }, (_, index) =>
    profileFor(`${base}-site-${String(index + 1).padStart(2, '0')}`, index, runId),
  )
  const feedUrl = `${fixtureOrigin}/fixture/podcast-native-transcript.xml`

  await openNarrativeWorkspace(page)
  await expect(page.getByTestId('unified-runtime-badge')).toContainText('fina-scraper')
  await expect(page.getByTestId('unified-runtime-badge')).toHaveAttribute('data-status', 'ready')
  await page.getByTestId('tab-sources').click()
  await expect(page.getByTestId('unified-sources-empty')).toBeVisible()

  // Individual create/read/update/archive proves single-record persistence.
  await createSite(page, sourceId, feedUrl, 'podcast', 'podcast', process.env.UNIFIED_SOURCE_CATALOG_ONLY === 'on')
  if (process.env.UNIFIED_SOURCE_CATALOG_ONLY === 'on') return

  // Rights approval and the source-to-profile binding are separate, explicit
  // review actions. This fixture is local-only and makes no live TTU request.
  const rightsApproval = await request.post(`${apiOrigin}/api/v1/site-profiles/${sourceId}/rights-approval`, {
    data: {
      statement: `Local deterministic fixture use approved for Playwright run ${runId}; no live TTU access.`,
      confirm: true,
    },
  })
  expect(rightsApproval.ok(), 'explicit fixture rights approval should succeed').toBeTruthy()
  const acquisitionBinding = await request.post(`${apiOrigin}/api/v1/site-profiles/${sourceId}/acquisition-binding`, {
    data: {
      source_id: sourceId,
      reviewed_by: 'playwright-local-fixture-review',
      review_note: 'Exact loopback podcast fixture locator reviewed for this disposable run.',
      confirm: true,
    },
  })
  expect(acquisitionBinding.ok(), 'reviewed canonical podcast binding should succeed').toBeTruthy()

  // Import/validate/commit 40 profiles, verify pagination and row selection,
  // then bulk-update and archive a subset without changing the other records.
  await page.getByTestId('tab-sources').click()
  await page.getByTestId('source-bulk-import').click()
  await page.getByTestId('source-bulk-file').setInputFiles({
    name: `sites-${runId}.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(siteProfiles)),
  })
  await page.getByTestId('source-bulk-validate').click()
  await expect(page.getByTestId('bulk-validation-summary')).toContainText('40 valid')
  await expect(page.getByTestId('bulk-validation-summary')).toContainText('0 errors')
  await page.getByTestId('source-bulk-commit').click()
  await expect(page.getByTestId('bulk-commit-summary')).toContainText('40 created')
  await page.getByTestId('source-page-size').selectOption('20')
  await expect(page.locator('[data-testid^="source-row-"]')).toHaveCount(20)
  await page.getByTestId('source-next-page').click()
  await expect(page.locator('[data-testid^="source-row-"]')).toHaveCount(20)
  await expect(page.getByTestId('source-total-count')).toContainText('41')
  await page.getByTestId('source-search').fill(`${base}-site-01`)
  await expect(page.getByTestId(`source-row-${base}-site-01`)).toBeVisible()
  await page.getByTestId('source-search').clear()
  await goToSourcePage(page, 2)
  await page.getByTestId('source-select-page').check()
  await page.getByTestId('source-bulk-actions').getByRole('button', { name: 'Disable selected' }).click()
  await expect(page.getByTestId('source-bulk-result')).toContainText('20 updated')
  await page.getByTestId('source-clear-selection').click()
  await goToSourcePage(page, 1)
  await expect(page.getByTestId(`source-row-${base}-site-01`)).toContainText('enabled')
  await goToSourcePage(page, 2)
  await page.getByTestId('source-select-page').check()
  await page.getByTestId('source-bulk-actions').getByRole('button', { name: 'Archive selected' }).click()
  await page.getByTestId('confirm-bulk-archive').click()
  await expect(page.getByTestId('source-bulk-result')).toContainText('20 archived')
  await page.getByTestId('source-filter-archived').uncheck()
  // Keep the canonical toptradersunplugged source active for the worker below;
  // the 20 surviving imported profiles therefore yield 21 active sources.
  await expect(page.getByTestId('source-row-count-active')).toContainText('21')

  // Canonical acquisition currently supports reviewed podcast bindings only;
  // the RSS bulk-import fixtures remain catalog-only and are not falsely marked successful.
  // Observe one scheduled run and a distinct manual run for canonical TTU.
  await page.getByTestId('tab-unified-workers').click()
  await page.getByTestId('worker-create').click()
  const workerForm = page.getByTestId('worker-form')
  await workerForm.getByLabel('Worker ID').fill(workerId)
  await workerForm.getByLabel('Display name').fill('Unified Playwright worker')
  await workerForm.getByLabel('Schedule type').selectOption('cron')
  await workerForm.getByLabel('Cron expression').fill('* * * * *')
  await workerForm.getByLabel('Timezone').fill('UTC')
  await workerForm.getByLabel('Max items per source').fill(String(acquisitionTopK))
  await page.getByTestId(`worker-source-${sourceId}`).check()
  await workerForm.getByRole('button', { name: 'Create worker' }).click()
  const workerRow = page.getByTestId(`worker-row-${workerId}`)
  await expect(workerRow).toContainText('enabled')
  await expect(workerRow).toContainText('1 site')
  await expect(workerRow).toContainText(`top ${acquisitionTopK}`)
  await workerRow.getByTestId('worker-edit').click()
  await page.getByTestId('worker-form').getByLabel('Display name').fill('Unified Playwright worker edited')
  await page.getByTestId('worker-form').getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByTestId(`worker-row-${workerId}`)).toContainText('edited')

  const scheduledJob = page.getByTestId(`worker-job-${workerId}-scheduled`)
  await expect(scheduledJob).toContainText('succeeded', { timeout: 100_000 })
  await expect(page.getByTestId(`worker-job-sites-${workerId}`)).toContainText('1 succeeded')
  const eventLink = page.getByTestId(`worker-event-${workerId}-${sourceId}`).first()
  const eventId = await eventLink.getAttribute('data-event-id')
  expect(eventId, 'each acquired item must carry its canonical event ID').toBeTruthy()
  await eventLink.click()
  await expect(page.getByTestId('event-details')).toHaveAttribute('data-event-id', eventId!)
  await expect(page.getByTestId('event-details')).toContainText('Episode 412: Trend Following After the Fed Holds Rates')
  await expect(page.getByTestId('event-source-link')).toContainText(sourceId)

  // This fixture has a complete native transcript. Require the whole transcript
  // and its provenance; accepting an ASR fallback here would hide a selector bug.
  const transcriptState = page.getByTestId('event-transcript-state')
  await expect(transcriptState).toHaveAttribute('data-state', 'native')
  await expect(page.getByTestId('event-transcript-content')).toContainText('Trend following managers said the outlook is positive')
  await expect(page.getByTestId('event-transcript-provenance')).toBeVisible()
  await page.getByTestId('event-back-to-feature-builder').click()

  await page.getByTestId('tab-narrative-features').click()
  await page.getByTestId('feature-event-selection').selectOption('worker-latest')
  for (const family of ['entities', 'sentiment', 'radar', 'timeline', 'graph', 'claims', 'hypotheses', 'engineered_features']) {
    await page.getByTestId(`feature-family-${family}`).check()
  }
  await page.getByTestId('feature-build-start').click()
  const featureBuild = page.getByTestId('feature-build-latest')
  await expect(featureBuild).toContainText('completed', { timeout: 300_000 })
  for (const family of ['entities', 'sentiment', 'radar', 'timeline', 'graph', 'claims', 'hypotheses', 'engineered_features']) {
    await expect(page.getByTestId(`feature-result-${family}`)).toContainText('ready')
    await expect(page.getByTestId(`feature-result-${family}-event-links`)).toContainText(eventId!)
  }
  await page.reload()
  await page.getByTestId('tab-narrative-features').click()
  await expect(page.getByTestId('feature-build-latest')).toContainText('completed')

  // Create a reusable feature set and run baseline, one-feature-group
  // ablation, and treatment/control comparison strictly in simulation mode.
  await page.getByTestId('tab-feature-sets').click()
  await page.getByTestId('feature-set-create').click()
  await page.getByTestId('feature-set-name').fill(`E2E feature set ${runId}`)
  await page.getByTestId('feature-set-select-all-ready').click()
  await page.getByTestId('feature-set-save').click()
  await expect(page.getByTestId('feature-set-latest')).toContainText('8 features')

  await page.getByTestId('menu-rd').click()
  await page.getByTestId('menuitem-rd-overview').click()
  await expect(page.getByRole('heading', { name: /R&D/i })).toBeVisible()
  await page.getByTestId('rd-experiment-create').click()
  await page.getByTestId('rd-experiment-name').fill(`Unified E2E experiment ${runId}`)
  await page.getByTestId('rd-dataset-source').selectOption(workerId)
  await page.getByTestId('rd-feature-set').selectOption({ label: `E2E feature set ${runId}` })
  await page.getByTestId('rd-execution-mode').selectOption('simulation')
  await page.getByTestId('rd-variant-add').click()
  await page.getByTestId('rd-variant-baseline').selectOption('baseline')
  await page.getByTestId('rd-variant-add').click()
  await page.getByTestId('rd-variant-kind-2').selectOption('ablation')
  await page.getByTestId('rd-variant-feature-group-2').selectOption('sentiment')
  await page.getByTestId('rd-variant-add').click()
  await page.getByTestId('rd-variant-kind-3').selectOption('control')
  await page.getByTestId('rd-variant-add').click()
  await page.getByTestId('rd-variant-kind-4').selectOption('treatment')
  await page.getByTestId('rd-experiment-save').click()
  await page.getByTestId('rd-experiment-run').click()
  await expect(page.getByTestId('rd-experiment-state')).toContainText('completed', { timeout: 300_000 })
  await page.getByTestId('rd-experiment-compare').click()
  await expect(page.getByTestId('rd-baseline-results')).toContainText('metrics')
  await expect(page.getByTestId('rd-ablation-results')).toContainText('metrics')
  await expect(page.getByTestId('rd-ab-results')).toContainText('control')
  await expect(page.getByTestId('rd-ab-results')).toContainText('treatment')
  await expect(page.getByTestId('rd-reproducibility-metadata')).toContainText('feature revision')
  await expect(page.getByTestId('rd-live-order-indicator')).toContainText('disabled')

  // Trigger manually as a separate job, then verify per-worker/per-profile
  // status, and exercise worker deletion without touching the site's evidence.
  await page.getByTestId('menu-narrative').click()
  await page.getByTestId('menuitem-narrative-overview').click()
  await page.getByTestId('tab-unified-workers').click()
  await page.getByTestId(`worker-row-${workerId}`).getByTestId('worker-run-now').click()
  await expect(page.getByTestId(`worker-job-${workerId}-manual`)).toContainText('succeeded', { timeout: 180_000 })
  await page.getByTestId(`worker-row-${workerId}`).getByTestId('worker-delete').click()
  await page.getByTestId('confirm-delete-worker').click()
  await expect(page.getByTestId(`worker-row-${workerId}`)).toHaveCount(0)
})
