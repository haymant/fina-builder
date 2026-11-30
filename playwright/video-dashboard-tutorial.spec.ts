import { expect, test } from './fixtures/test'
import { TAG } from './support/tags'
import { WorkspacePage } from './pages/WorkspacePage'
import { callVideoTutorialTool, stubVideoDashboardTutorial, tutorialEvent, tutorialClaims } from './support/video-dashboard-tutorial'

test('builds a reviewable Video Dashboard commentary from retained NIP evidence', {
  tag: [TAG.demo.any, TAG.demo.videoDashboard, TAG.journey.videoProduction, TAG.feature.videoWorkspace, TAG.feature.narrativeEvents, TAG.feature.narrativeClaims],
}, async ({ page, demo }) => {
  test.setTimeout(300_000)
  const state = await stubVideoDashboardTutorial(page)
  const workspace = new WorkspacePage(page)
  await workspace.open()

  // Prepare deterministic NIP evidence before the recorded tour; the visible
  // workflow below is still the actual Video Dashboard UI, not a fake page.
  await callVideoTutorialTool(page, 'list_podcast_episodes')
  await callVideoTutorialTool(page, 'transcribe_podcast_episode', { source_id: tutorialEvent.source_id, source_native_id: tutorialEvent.source_native_id })
  await callVideoTutorialTool(page, 'search_events', { query: 'policy outlook' })
  await callVideoTutorialTool(page, 'extract_claims_from_event', { event_id: tutorialEvent.event_id })
  await callVideoTutorialTool(page, 'list_claims')

  await demo.step('Open Video Workspace', async () => {
    const menu = page.getByTestId('menu-video')
    await demo.highlight(menu, 'Evidence-first video projects')
    await demo.caption('Video Dashboard', 'Synthetic fixture walkthrough · tutorial speech is separate from product audio.')
    await demo.pause(16_000)
    await demo.click(menu, 'Open Video Workspace')
    await page.getByTestId('menuitem-video-projects').click()
    await expect(page.getByRole('heading', { name: 'Video Workspace' })).toBeVisible()
    await expect(page.locator('.video-capability-strip')).toContainText('TTS is shown only when configured.')
    await demo.verify(page.locator('.video-capability-strip'), 'Local planning and the narration-disclosure boundary')
    await demo.caption('Capability boundary', 'Verify: TTS and generative video remain unconfigured in this fixture.')
    await demo.pause(18_000)
  })

  await demo.step('Create a reviewable project', async () => {
    await page.getByLabel('Project title').fill('Policy outlook commentary')
    await page.getByLabel('Audience').fill('Research analysts')
    await page.getByLabel('Platform').selectOption('internal_review')
    await demo.verify(page.locator('.video-form'), 'Title, audience, platform, and style are revisioned inputs')
    await demo.caption('Project setup', 'Verify: define the audience and review destination before building an episode.')
    await demo.pause(16_000)
    await demo.click(page.getByRole('button', { name: 'Create project' }), 'Create a reviewable project')
    await expect(page.getByRole('heading', { name: 'Policy outlook commentary' })).toBeVisible()
    await demo.verify(page.getByRole('heading', { name: 'Policy outlook commentary' }), 'The saved project revision')
    await demo.pause(18_000)
  })

  await demo.step('Create an episode within the project', async () => {
    await demo.click(page.getByRole('button', { name: 'Create episode' }), 'Create an episode')
    await expect(page.getByRole('heading', { name: /Policy outlook commentary · Episode 1/ })).toBeVisible()
    await demo.verify(page.getByRole('heading', { name: /Policy outlook commentary · Episode 1/ }), 'A revisioned episode workspace')
    await demo.caption('Create an episode', 'Verify: an episode is a working revision inside the saved project.')
    await demo.pause(18_000)
  })

  await demo.step('Find and link the retained event', async () => {
    const search = page.getByRole('combobox', { name: 'Search retained events' })
    await search.fill('policy outlook')
    const eventOption = page.locator('.video-event-option[role="option"]')
    await expect(eventOption).toContainText(`${tutorialEvent.source_id} · ${tutorialEvent.source_native_id}`)
    await search.press('ArrowDown')
    await search.press('Enter')
    await expect(page.locator('.video-selected-event')).toContainText(tutorialEvent.event_id)
    await demo.verify(page.locator('.video-selected-event'), 'Canonical event identity and retained transcript from NIP')
    await demo.caption('Link source evidence', 'Verify: the episode links by canonical event ID; NIP remains the source record.')
    await demo.pause(17_000)
    await demo.click(page.getByRole('button', { name: 'Load and link event' }), 'Link the retained event')
    await expect(page.getByTestId('video-claim-picker')).toContainText(tutorialClaims[0]!.claim_text)
  })

  await demo.step('Review and select evidence-backed claims', async () => {
    const picker = page.getByTestId('video-claim-picker')
    await expect(picker).toContainText('policy to remain restrictive until inflation cools')
    await demo.verify(picker, 'Claims with exact transcript evidence spans')
    await demo.caption('Review claims', 'Verify each quotation and its source before selecting it for an episode.')
    await demo.pause(17_000)
    await page.getByRole('searchbox', { name: 'Filter claims' }).fill('fixture-only')
    await page.getByTestId(`video-claim-select-${tutorialClaims[0]!.claim_id}`).check()
    await page.getByTestId(`video-claim-select-${tutorialClaims[1]!.claim_id}`).check()
    await expect(page.getByRole('button', { name: 'Build from selected claims (2)' })).toBeEnabled()
    await demo.verify(picker, 'Two selected claims remain reviewable before storyboard generation')
    await demo.pause(18_000)
  })

  await demo.step('Build the evidence-linked storyboard', async () => {
    await demo.click(page.getByRole('button', { name: 'Build from selected claims (2)' }), 'Build slides from selected claims')
    await expect(page.getByTestId('storyboard-slide-1')).toContainText(tutorialClaims[0]!.claim_text)
    await expect(page.getByTestId('storyboard-slide-2')).toContainText(tutorialClaims[1]!.claim_text)
    await demo.verify(page.getByTestId('storyboard-slide-1'), 'A claim-led slide with its source evidence lineage')
    await demo.caption('Storyboard', 'Verify: each selected NIP claim becomes a separate slide; no new claim is invented.')
    await demo.pause(20_000)
  })

  await demo.step('Render and review the final asset', async () => {
    const captureMode = page.getByLabel('Capture mode')
    await captureMode.selectOption('full')
    await expect(captureMode).toHaveValue('full')
    await demo.highlight(page.getByRole('button', { name: 'Render silent MP4' }), 'Render the saved slide specifications')
    await demo.caption('Capture mode', 'Full deterministic capture is selected; the fixture render is silent.')
    await demo.pause(17_000)
    await demo.click(page.getByRole('button', { name: 'Render silent MP4' }), 'Render saved slides')
    await expect.poll(() => state.captureModes).toEqual(['full'])
    await expect(page.locator('.video-job-banner').getByText(/Silent commentary MP4 ready ·/)).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.video-job-banner')).toContainText('Full deterministic')
    await expect(page.locator('.video-asset-list').getByText('linkzag-video-tutorial', { exact: true })).toBeVisible()
    await demo.verify(page.locator('.video-job-banner'), 'Completed job status and registered MP4 asset')
    await demo.caption('Final asset', 'Verify: the product render is silent; this narrated tutorial is a separate export.')
    await demo.pause(24_000)
  })
})
