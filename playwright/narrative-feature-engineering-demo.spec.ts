import { expect, test } from './fixtures/test'
import type { Page, Route } from '@playwright/test'
import { TAG } from './support/tags'
import { openNarrative, stubF7 } from './support/revamp-f7'

const rdFixtures: Record<string, unknown> = {
  rd_exp_list: {
    experiments: [{
      experiment_id: 'demo-1', name: 'Fixture technical baseline', lifecycle_stage: 'active', run_count: 1,
      latest_run: { run_id: 'run-fixture-tech', name: 'technical baseline', status: 'FINISHED', start_time: '2026-11-20T09:00:00Z', headline: { IC: 0.12, ICIR: 1.4 } },
      best_headline: { IC: 0.12, ICIR: 1.4 },
    }],
  },
  rd_exp_get_experiment: {
    experiment: { experiment_id: 'demo-1', name: 'Fixture technical baseline', lifecycle_stage: 'active', run_count: 1 },
    runs: [{ meta: { run_id: 'run-fixture-tech', name: 'technical baseline', status: 'FINISHED', experiment_id: 'demo-1', start_time: '2026-11-20T09:00:00Z' }, params: { topk: '10' }, tags: {}, metrics: {}, metrics_latest: { IC: 0.12, ICIR: 1.4 }, headline: { IC: 0.12, ICIR: 1.4 }, notes: {}, artifacts: ['config'] }],
  },
  rd_exp_result: {
    run_id: 'run-fixture-tech', experiment_id: 'demo-1', metrics: { IC: 0.12, ICIR: 1.4 }, headline: { IC: 0.12, ICIR: 1.4 },
    ic_series: [{ date: '2026-11-19', ic: 0.12, ric: 0.1 }], group_returns: {},
    backtest: { benchmark: 'SPY', report: [], risk: {} }, explanation: {}, warnings: [],
  },
  rd_exp_input: {
    run_id: 'run-fixture-tech', experiment_id: 'demo-1',
    dataset: { handler_kwargs: { instruments: ['AAPL', 'MSFT'], feature_fields: ['$close', '$volume', 'sma_5'] }, features: ['$close', '$volume', 'sma_5'], universe: ['AAPL', 'MSFT'], segments: { train: ['2026-01-01', '2026-01-03'], valid: ['2026-01-04', '2026-01-05'], test: ['2026-01-06', '2026-01-07'] } },
  },
  rd_exp_model: { run_id: 'run-fixture-tech', experiment_id: 'demo-1', model_class: 'FixtureModel', tree: {}, hyperparams: {} },
  rd_exp_blotter: { run_id: 'run-fixture-tech', experiment_id: 'demo-1', summary: {}, daily: [], positions: [], trades: [], signals: [], warnings: [] },
}

async function stubRdDashboard(page: Page) {
  const calls: string[] = []
  await page.route('**/rd/mcp', async (route: Route) => {
    const body = route.request().postDataJSON() as { id?: number; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
    if (body.method === 'initialize') {
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Mcp-Session-Id': 'feature-demo-rd-fixture' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'feature-demo-rd-fixture', version: '1.0.0' } } }) })
      return
    }
    if (body.method === 'notifications/initialized') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', result: {} }) })
      return
    }
    if (body.method === 'tools/call') {
      const name = body.params?.name ?? ''
      const args = body.params?.arguments ?? {}
      calls.push(name)
      const fixture = rdFixtures[name]
      const payload = name === 'rd_exp_dataset'
        ? {
            run_id: 'run-fixture-tech', experiment_id: 'demo-1', group: 'train', instrument: args.instrument ?? 'AAPL', instruments: ['AAPL', 'MSFT'],
            columns: ['date', 'instrument', '$close', '$volume', 'sma_5', 'label'],
            rows: [{ date: '2026-01-02T00:00:00', instrument: args.instrument ?? 'AAPL', '$close': args.representation === 'inference' ? 0.123456 : 123.456789, '$volume': 100, sma_5: args.representation === 'inference' ? 0.765432 : 2.345678, label: 0.1 }],
            page: 1, page_size: 50, total: 1, has_next: false, sort: 'asc', representation: args.representation ?? 'raw', data_key: args.representation === 'inference' ? 'infer' : 'raw',
            provenance: { source: 'run-config', requested_segment: ['2026-01-01', '2026-01-03'], observed_range: ['2026-01-02', '2026-01-02'] }, warnings: [],
          }
        : fixture
      const result = payload === undefined
        ? { isError: true, structuredContent: { code: 'unknown_tool', message: `fixture does not implement ${name}` } }
        : { structuredContent: payload, isError: false }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }) })
  })
  return calls
}

test('reviews narrative feature coverage and a fixture-backed Qlib experiment dashboard', {
  tag: [TAG.demo.any, TAG.demo.narrativeFeatureEngineering, TAG.journey.narrativeReview, TAG.feature.narrative, TAG.feature.rd, TAG.priority.p1],
}, async ({ page, demo }) => {
  test.setTimeout(480_000)
  await stubF7(page)
  const rdCalls = await stubRdDashboard(page)

  await demo.step('Open the narrative research workspace', async () => {
    await openNarrative(page)
    const heading = page.getByRole('heading', { name: 'Narrative Intelligence' })
    await demo.verify(heading, 'Research workspace backed by deterministic fixtures')
    await demo.caption('Narrative feature research', 'Illustrative fixtures only · no live feed, model fit, or investment recommendation.')
    await demo.pause(18_000)
  })

  await demo.step('Review entity coverage and review tiers', async () => {
    await page.getByTestId('tab-entities').click()
    const table = page.getByTestId('entities-table')
    await expect(table).toContainText('NVIDIA')
    await expect(page.getByTestId('entity-row-nvda')).toContainText('NVDA')
    await expect(page.getByTestId('entity-mentions-nvda')).toHaveText('42')
    await demo.verify(table, 'Ticker mapping, mention coverage, extraction tiers, and review status')
    await demo.caption('Coverage first', 'Verify the fixture window and symbol mapping before interpreting any feature value.')
    await demo.pause(18_000)
  })

  await demo.step('Inspect the entity feature vector and sample sizes', async () => {
    await page.getByTestId('entity-row-nvda').click()
    const detail = page.getByTestId('entity-detail-nvda')
    const features = page.getByTestId('entity-features-nvda')
    await expect(detail).toContainText('Sentiment trend (last 3 buckets)')
    await expect(detail).toContainText('n=12')
    await expect(features).toContainText('80%')
    await expect(features).toContainText('narr_sentiment1d: 0.42')
    await demo.verify(features, 'Fixture feature value, extraction tier, and LLM-verified coverage')
    await demo.caption('Read quality with value', 'Verify the as-of, bucket sample counts, and verified-coverage share; this is fixture data.')
    await demo.pause(20_000)
  })

  await demo.step('Treat co-entities as a research hypothesis', async () => {
    const detail = page.getByTestId('entity-detail-nvda')
    await expect(detail).toContainText('Co-entities')
    await expect(detail).toContainText('msft (8)')
    await expect(detail).toContainText('tsm (5)')
    await expect(detail).toContainText('Demand for AI accelerators remains strong.')
    await demo.verify(detail, 'Co-occurrence and source-linked claims, not a prebuilt peer map')
    await demo.caption('Peer context', 'Verify: co-mention proposes a question; it does not prove sector membership or economic transmission.')
    await demo.pause(22_000)
  })

  await demo.step('Review hourly entity sentiment with its sample count', async () => {
    await page.getByTestId('tab-radar').click()
    const radar = page.getByTestId('radar-table')
    await expect(radar).toContainText('1h sentiment (n)')
    await expect(page.getByTestId('radar-z-nvda')).toHaveText('z=+3.42')
    await expect(page.getByTestId('radar-1h-nvda')).toContainText('(n=12)')
    await expect(page.getByTestId('radar-z-msft')).toHaveText('insufficient data (n=3 < 5)')
    await demo.verify(radar, 'Ticker-level sentiment, baseline, and observed sample count')
    await demo.caption('Sample-size guard', 'Inspect coverage and n; sparse observations remain insufficient, not a ranked signal.')
    await demo.pause(20_000)
  })

  await demo.step('Distinguish NIP weekly counts from symbol sentiment', async () => {
    await page.getByTestId('radar-tab-weekly').click()
    const weekly = page.getByTestId('radar-weekly')
    await expect(weekly).toContainText('Weekly narrative-cluster radar')
    await expect(weekly).toContainText('Counts only')
    await expect(weekly).not.toContainText('sentiment')
    await demo.verify(weekly, 'Weekly cluster-count projection owned by NIP')
    await demo.caption('Separate data products', 'NIP weekly counts are not fina-scraper entity sentiment or equity-symbol features.')
    await demo.pause(18_000)
  })

  await demo.step('Open the R&D experiment dashboard', async () => {
    await page.getByTestId('menu-rd').click()
    await page.getByTestId('menuitem-rd-dashboard').click()
    await expect(page.getByTestId('rd-workspace')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Experiments and runs', exact: true })).toBeVisible()
    await demo.verify(page.getByRole('heading', { name: 'Experiments and runs', exact: true }), 'R&D dashboard backed by a separate Qlib service')
    await demo.caption('Experiment dashboard', 'Verify: this is the Qlib R&D view, distinct from the Rust TAC-engine MCP.')
    await demo.pause(18_000)
  })

  await demo.step('Read the fixture experiment and run record', async () => {
    const workspace = page.getByTestId('rd-workspace')
    await expect(workspace).toContainText('Fixture technical baseline')
    await expect(workspace).toContainText('technical baseline')
    await expect(workspace).toContainText('FINISHED')
    await expect(workspace).toContainText('0.1200')
    await demo.verify(workspace.locator('table').first(), 'Fixture experiment, run status, timestamp, and summary metric')
    await demo.caption('Run provenance', 'Verify the fixture label; a production record should retain config, universe, dates, and data vintage.')
    await demo.pause(23_000)
  })

  await demo.step('Inspect the workflow template without dispatching it', async () => {
    await demo.click(page.getByRole('button', { name: 'Create experiment from YAML' }), 'Open the Qlib workflow template')
    const dialog = page.getByRole('dialog', { name: 'Create Qlib workflow from YAML' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Dispatch workflow' })).toBeDisabled()
    await demo.verify(dialog, 'Workflow definition and the preflight-before-dispatch gate')
    await demo.caption('Workflow inputs', 'The template is technical-feature oriented; macro, peer, and narrative inputs require explicit definitions.')
    await demo.pause(20_000)
  })

  await demo.step('Inspect the raw technical feature rows', async () => {
    await page.getByRole('button', { name: 'Close YAML editor' }).click()
    await page.getByRole('button', { name: 'Dataset' }).click()
    await expect(page.getByRole('heading', { name: 'Dataset rows', exact: true })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'sma_5' })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'label' })).toBeVisible()
    await expect(page.getByRole('cell', { name: '123.4568' })).toBeVisible()
    await expect(page.getByRole('cell', { name: '2.3457' })).toBeVisible()
    await demo.verify(page.locator('table').last(), 'Fixture dataset rows with technical inputs and a separate label')
    await demo.caption('Technical feature family', 'Verify raw close, volume, and moving-average fields; label timing must not leak future returns.')
    await demo.pause(20_000)
  })

  await demo.step('Compare raw and inference-processed representations', async () => {
    await page.getByLabel('Feature representation').selectOption('inference')
    await expect(page.getByRole('cell', { name: '0.1235' })).toBeVisible()
    await expect(page.getByRole('cell', { name: '0.7654' })).toBeVisible()
    await expect(page.getByText('Inference processed (DK_I)', { exact: false })).toBeVisible()
    await demo.verify(page.locator('table').last(), 'Processed feature representation from the fixture run')
    await demo.caption('Processor discipline', 'Verify normalized values differ from raw units; fit processors on training data and replay them consistently.')
    await demo.pause(18_000)
  })

  await demo.step('Explain macro release timing and point-in-time alignment', async () => {
    await expect(page.getByText(/configured segment 2026-01-01/)).toBeVisible()
    await demo.verify(page.getByText(/configured segment 2026-01-01/), 'Configured versus observed dates in the fixture dataset')
    await demo.caption('Macro timing', 'Macro fields are not present in this fixture. In a real study, use release availability and vintage at decision time.')
    await demo.pause(20_000)
  })

  await demo.step('Revisit peer context before defining cross-sector features', async () => {
    await page.getByTestId('menu-narrative').click()
    await page.getByTestId('menuitem-narrative-overview').click()
    await page.getByTestId('tab-entities').click()
    await page.getByTestId('entity-row-nvda').click()
    const detail = page.getByTestId('entity-detail-nvda')
    await expect(detail).toContainText('msft (8)')
    await expect(detail).toContainText('tsm (5)')
    await demo.verify(detail.locator('section').nth(1), 'Co-entities as candidate peer context')
    await demo.caption('Cross-sector hypothesis', 'Candidate peer returns, dispersion, or narrative breadth need an independently defined, point-in-time group.')
    await demo.pause(18_000)
  })

  await demo.step('Inspect the recorded fixture result metrics', async () => {
    await page.getByTestId('menu-rd').click()
    await page.getByTestId('menuitem-rd-dashboard').click()
    await expect(page.getByRole('heading', { name: 'Experiments and runs', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Result' }).click()
    await expect(page.getByRole('heading', { name: 'Results', exact: true })).toBeVisible()
    await expect(page.getByText('Information coefficient', { exact: true })).toBeVisible()
    await demo.verify(page.getByText('Information coefficient', { exact: true }).locator('..'), 'Fixture-run information coefficient summary')
    await demo.caption('Interpret metrics carefully', 'IC and ICIR are prediction diagnostics, not net returns; this displayed result is deterministic fixture data.')
    await demo.pause(20_000)
  })

  await demo.step('Frame a controlled held-out A/B comparison', async () => {
    await expect(page.getByRole('heading', { name: 'Results', exact: true })).toBeVisible()
    await demo.verify(page.getByRole('heading', { name: 'Information coefficient', exact: true }).locator('..'), 'Prediction metric context, not a performance claim')
    await demo.caption('Ablation design', 'Hold universe, label, model, dates, processors, and costs constant; add eligible narrative features only in Run B.')
    await demo.pause(20_000)
  })

  await demo.step('Close with the lake and NIP export boundary', async () => {
    await page.getByRole('button', { name: 'Dashboard' }).click()
    await expect(page.getByRole('heading', { name: 'Experiments and runs', exact: true })).toBeVisible()
    await expect(page.getByTestId('rd-workspace')).toContainText('Fixture technical baseline')
    expect(rdCalls.some((name) => /dispatch|run_workflow/i.test(name))).toBe(false)
    await demo.verify(page.getByTestId('rd-workspace').locator('table').first(), 'No experiment was dispatched in this fixture-backed tutorial')
    await demo.caption('Integration status', 'No TAC_LAKE_DIR is configured; fina-scraper narr-v1 is supported, while NIP symbol mapping and export remain unbuilt.')
    await demo.pause(25_000)
  })
})
