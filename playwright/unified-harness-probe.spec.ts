import { expect, test } from '@playwright/test'

// TEMPORARY S7 harness probe — deleted after the run. Proves only that the
// unified Playwright launcher starts one fresh disposable fina-scraper host
// + the local fixture origin and that the dashboard badge renders ready.
// It does NOT run the full unified journey (Wave 4 gate).
const apiOrigin = process.env.FINA_UNIFIED_API_ORIGIN ?? 'http://127.0.0.1:18794'
const fixtureOrigin = process.env.FINA_UNIFIED_FIXTURE_ORIGIN ?? 'http://127.0.0.1:18795'

test('harness probe: unified host + fixture + runtime badge', async ({ page, request }) => {
  test.skip(
    process.env.PLAYWRIGHT_FINA_UNIFIED !== 'on',
    'probe only runs against the fresh disposable unified runtime',
  )
  test.setTimeout(10 * 60_000)

  const ready = await request.get(`${apiOrigin}/api/v1/health`, { timeout: 10_000 })
  expect(ready.ok(), `unified runtime not reachable at ${apiOrigin}`).toBeTruthy()
  const health = (await ready.json()) as { data?: { runtime?: string; store?: { ready?: boolean } } }
  expect(health.data?.runtime).toBe('fina-scraper')
  expect(health.data?.store?.ready).toBe(true)

  const feed = await request.get(`${fixtureOrigin}/fixture/podcast-native-transcript.xml`, { timeout: 10_000 })
  expect(feed.ok()).toBeTruthy()
  expect(await feed.text()).toContain('Episode 412: Trend Following After the Fed Holds Rates')

  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.getByTestId('menu-narrative').click()
  await page.getByTestId('menuitem-narrative-overview').click()
  await expect(page.getByRole('heading', { name: 'Narrative Intelligence' })).toBeVisible()
  await expect(page.getByTestId('unified-runtime-badge')).toContainText('fina-scraper')
  await expect(page.getByTestId('unified-runtime-badge')).toHaveAttribute('data-status', 'ready')
  await page.getByTestId('tab-sources').click()
  await expect(page.getByTestId('unified-sources-empty')).toBeVisible()
})
