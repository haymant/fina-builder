import { expect, test } from './fixtures/test'
import { TAG } from './support/tags'
import { WorkspacePage } from './pages/WorkspacePage'

/**
 * Narrated product demo with overlay highlights.
 *
 * Recording:
 *   PLAYWRIGHT_NIP=on PLAYWRIGHT_VIDEO=on npx playwright test \
 *     playwright/narrative-intelligence-demo.spec.ts --grep @demo-narrative-research
 *
 * The `demo` fixture injects fixed overlay highlights/annotations above the UI
 * (see playwright/support/demo.ts). It never modifies the page and pauses 5s
 * wherever the viewer needs to read or verify something.
 */
test('sets up NIP, approves a feed, transcribes, extracts evidence, and reviews the derived workspace', {
  tag: [TAG.demo.any, TAG.demo.narrativeResearch, TAG.journey.narrativeSetup, TAG.journey.narrativeIngestion, TAG.journey.narrativeEvidenceReview, TAG.feature.narrativeSetup, TAG.feature.narrativeSources, TAG.feature.narrativeEvents, TAG.feature.narrativeClaims, TAG.dependency.nip, TAG.priority.p1],
}, async ({ page, demo }) => {
  test.skip(process.env.PLAYWRIGHT_NIP !== 'on', 'run with PLAYWRIGHT_NIP=on for the real loopback NIP service')
  test.setTimeout(900_000)

  const workspace = new WorkspacePage(page)
  const checklist = page.getByTestId('nip-setup-checklist')

  await test.step('Open Narrative Intelligence from the desktop menu', async () => {
    await demo.step('Open Narrative Intelligence', async () => {
      await workspace.open()
      await demo.highlight(page.getByTestId('menu-narrative'), 'Narrative workspace')
      await demo.caption('Narrative Intelligence', 'Synthetic fixture data · runs on the local NIP ledger · no remote ASR.')
      await demo.pause(18_000)
      await page.getByTestId('menu-narrative').click()
      await page.getByTestId('menuitem-narrative-overview').click()
      await expect(page.getByRole('heading', { name: 'Narrative Intelligence' })).toBeVisible()
      await demo.pause(18_000)
    })
  })

  await test.step('Review first-run setup and source boundaries', async () => {
    await demo.step('First-run checklist', async () => {
      await expect(checklist).toBeVisible()
      await demo.verify(checklist, 'Five steps from source rights to evidence-linked claims')
      await demo.caption('First-run setup', 'Verify: DuckDB schema, extraction provider, approved feeds, retained transcript.')
      await demo.pause(18_000)
      await expect(checklist).toContainText(/DuckDB schema v\d+/)
      await expect(checklist).toContainText('Extraction provider')
      await expect(checklist.getByText('Approved source')).toBeVisible()
    })
  })

  await test.step('Approve one podcast feed with rights confirmation', async () => {
    await demo.step('Approve a feed', async () => {
      await page.getByTestId('tab-sources').click()
      await page.getByTestId('add-source-open').click()
      const sourceDialog = page.getByRole('dialog', { name: 'Add a source' })
      const form = sourceDialog.getByTestId('add-source-form')
      const source = form.getByLabel('Source ID')
      const feed = form.getByLabel('Podcast feed URL')
      const rights = form.getByLabel('Rights statement')
      const confirm = form.getByLabel(/I confirm access and retention rights/)
      await source.fill('demo-fixture-feed')
      await feed.fill('http://127.0.0.1:8795/fixture/feed.xml')
      await form.getByLabel('Show name').fill('Illustrative Test Corpus')
      await rights.fill('Synthetic fixture approved for local processing and retention.')
      await demo.verify(form, 'Rights are recorded before the first fetch')
      await demo.caption('Approve a source', 'Verify: the confirmation is required; approval triggers one initial sync.')
      await demo.pause(18_000)
      await confirm.check()
      await demo.click(form.getByRole('button', { name: 'Approve and sync' }), 'Approve and sync')
      const savedSource = page.getByTestId('source-table-row-demo-fixture-feed')
      await expect(savedSource).toContainText('Illustrative Test Corpus')
      await expect(savedSource).toContainText('active')
      await expect(page.getByText('Illustrative Test Corpus').first()).toBeVisible()
      await page.getByTestId('tab-overview').click()
      await demo.pause(18_000)
    })
  })

  await test.step('Inspect the automatically discovered episode', async () => {
    await demo.step('Discovered episode', async () => {
      await expect(page.getByText('Policy outlook fixture').first()).toBeVisible({ timeout: 30_000 })
      await expect(page.getByText('awaiting local transcription')).toBeVisible()
      await demo.verify(page.getByText('Policy outlook fixture').first(), 'RSS metadata only until you transcribe')
      await demo.caption('Discovered episodes', 'Verify: title, GUID, published time and state; audio is a separate explicit step.')
      await demo.pause(20_000)
    })
  })

  await test.step('Transcribe the episode locally', async () => {
    await demo.step('Transcribe locally', async () => {
      await demo.click(page.getByRole('button', { name: 'Transcribe locally' }), 'Start a local ASR job')
      await expect(page.getByText(/Started job-/)).toBeVisible()
      await demo.caption('Local transcription job', 'Watch: download → split into 5-minute chunks → transcribe n/N → commit. Cached audio stays reviewable.')
      await demo.pause(18_000)
      await expect(page.getByText('Transcript committed.', { exact: false })).toBeVisible({ timeout: 120_000 })
      await demo.verify(page.getByText('Transcript committed.', { exact: false }).first(), 'Final state: committed transcript')
      await demo.pause(18_000)
    })
  })

  await test.step('Review the retained transcript', async () => {
    await demo.step('Retained transcript preview', async () => {
      await demo.click(page.getByRole('button', { name: /Open retained transcript/ }).first(), 'Open the immutable origin event')
      const transcriptDialog = page.getByRole('dialog', { name: 'Retained transcript' })
      await expect(transcriptDialog).toContainText(/fixture research team expects policy/)
      await demo.verify(transcriptDialog, 'Committed transcript from the approved local feed')
      await demo.caption('Retained transcript', 'Verify: the stored transcript is reviewable before opening its event record.')
      await demo.pause(18_000)
    })
  })

  await test.step('Open the canonical source event', async () => {
    await demo.step('Canonical event lineage', async () => {
      await demo.click(page.getByRole('button', { name: 'Show in event list' }), 'Open the canonical source event')
      await expect(page.getByText(/Source-linked record/)).toBeVisible()
      await expect(page.locator('.event-detail').getByText(/fixture research team expects policy/)).toBeVisible()
      await demo.verify(page.locator('.event-detail'), 'Origin event with source, times and content hash')
      await demo.caption('Canonical origin event', 'Verify: source, published/captured/ingested timestamps, and content hash.')
      await demo.pause(20_000)
    })
  })

  await test.step('Advance the point-in-time view to include the new event', async () => {
    await demo.step('Advance as_of', async () => {
      const asOfInput = page.getByTestId('as-of-input')
      const retainedGate = checklist.getByRole('listitem').filter({ hasText: 'Retained transcript' })
      const providerGate = checklist.getByRole('listitem').filter({ hasText: 'Extraction provider' })
      await demo.highlight(asOfInput, 'Move the cutoff past the new transcript')
      await demo.pause(18_000)
      const later = new Date(Date.now() + 2 * 60_000)
      const localAsOf = new Date(later.getTime() - later.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
      await asOfInput.fill(localAsOf)
      await demo.click(page.getByTestId('as-of-apply'), 'Apply the new decision time')
      await expect(checklist).toContainText('3/5 complete', { timeout: 30_000 })
      await expect(retainedGate).toHaveAttribute('data-state', 'done')
      await expect(providerGate).toHaveAttribute('data-state', 'action')
      await demo.verify(checklist, 'The retained transcript is now in the point-in-time view')
      await demo.caption('Point-in-time view', 'Verify: the new origin is inside as_of; remote extraction still awaits consent.')
      await demo.pause(18_000)
    })
  })

  await test.step('Review the remote extraction consent gate', async () => {
    await demo.step('Remote consent gate', async () => {
      const consentGate = page.getByTestId('event-consent')
      await expect(consentGate).toBeVisible()
      await demo.verify(consentGate, 'Transcript disclosure before remote extraction')
      await demo.caption('Remote consent', 'Verify: extraction stays blocked until this provider is explicitly allowed.')
      await demo.pause(18_000)
    })
  })

  await test.step('Explicitly allow the configured extraction provider', async () => {
    await demo.step('Grant remote consent', async () => {
      const consentGate = page.getByTestId('event-consent')
      const consent = page.getByTestId('event-consent-grant')
      await expect(consent).toBeVisible()
      await demo.click(consent, 'Allow remote extraction')
      await expect(consentGate).toHaveCount(0)
      await expect(checklist).toContainText('4/5 complete', { timeout: 30_000 })
      const providerGate = checklist.getByRole('listitem').filter({ hasText: 'Extraction provider' })
      await expect(providerGate).toHaveAttribute('data-state', 'done')
      await demo.verify(providerGate, 'Provider readiness after explicit consent')
      await demo.caption('Consent recorded', 'Verify: provider access is enabled; evidence-linked claims remain a separate step.')
      await demo.pause(18_000)
    })
  })

  await test.step('Extract evidence-linked claims from the transcript', async () => {
    await demo.step('Extract claims', async () => {
      await demo.click(page.getByRole('button', { name: 'Extract claims' }), 'Extract claims from this origin')
      const extractionStatus = page.getByTestId('extraction-status')
      await expect(extractionStatus.getByText('1 claim committed with source evidence.')).toBeVisible()
      await expect(checklist).toContainText('5/5 complete')
      await demo.verify(extractionStatus, 'Committed claim extraction result')
      await demo.caption('Claims', 'Verify: every claim points back to the retained event and quote.')
      await demo.pause(18_000)
    })
  })

  await test.step('Review the claim and its source evidence', async () => {
    await demo.step('Claim Explorer', async () => {
      await page.getByRole('tab', { name: 'Claim Explorer' }).click()
      await expect(page.getByRole('heading', { name: /Maya Chen expects policy to remain restrictive until inflation cools/ })).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Source evidence' })).toBeVisible()
      await expect(page.getByTestId('claim-no-tier')).toHaveCount(0)
      await expect(page.locator('[data-testid^="claim-tier-"]').first()).toContainText(/tier2/i)
      await demo.verify(page.locator('.claim-detail'), 'Claim, evidence quote and derivation provenance')
      await demo.caption('Claim Explorer', 'Verify: confidence, provider/model, prompt version and linked evidence.')
      await demo.pause(18_000)
    })
  })

  await test.step('Rebuild the cluster and graph projections', async () => {
    await demo.step('Graph projection', async () => {
      await page.getByRole('tab', { name: 'Graph' }).click()
      await demo.click(page.getByRole('button', { name: 'Rebuild clusters' }), 'Cluster retained events')
      await expect(page.getByText(/narrative cluster.* rebuilt from canonical events/)).toBeVisible()
      await demo.pause(18_000)
      await demo.click(page.getByRole('button', { name: 'Rebuild graph' }), 'Rebuild the evidence-linked projection')
      await expect(page.getByText(/evidence-linked edges/)).toBeVisible()
      await demo.verify(page.getByText('Retained origins').first(), 'Every origin node is a retained event')
      await demo.caption('Narrative Graph', 'Verify: origin nodes, claim nodes and evidence edges; every edge cites its source event.')
      await demo.pause(18_000)
    })
  })

  await test.step('Follow a graph edge back to the immutable source event', async () => {
    await demo.step('Graph → origin', async () => {
      await demo.click(page.getByRole('button', { name: /Origin / }).first(), 'Follow an evidence link')
      await expect(page.getByText(/Source-linked record/)).toBeVisible()
      await demo.caption('Origin record', 'Verify: the graph reference opens the immutable event, not a copy.')
      await demo.pause(18_000)
    })
  })

  await test.step('Review the descriptive NIP Radar', async () => {
    await demo.step('Weekly NIP narrative Radar', async () => {
      await page.getByRole('tab', { name: 'Radar' }).click()
      await expect(page.getByRole('heading', { name: 'Radar — hourly, per entity' })).toBeVisible()
      await page.getByTestId('radar-tab-weekly').click()
      const weeklyRadar = page.getByTestId('radar-weekly')
      await expect(weeklyRadar).toContainText('Weekly narrative-cluster radar')
      await expect(weeklyRadar).toContainText('Counts only')
      await demo.verify(weeklyRadar, 'NIP weekly narrative counts')
      await demo.caption('NIP weekly Radar', 'Verify: this is a narrative-count projection, not entity sentiment, a score, or a trading signal.')
      await demo.pause(18_000)
    })
  })

  await test.step('Review the retained-event Timeline', async () => {
    await demo.step('NIP event Timeline', async () => {
      await page.getByRole('tab', { name: 'Timeline' }).click()
      await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible()
      await demo.verify(page.locator('.narrative-card-body').first(), 'Dated retained evidence and descriptive changes')
      await demo.caption('NIP Timeline', 'Verify: inspect event dates and evidence provenance; no forecast or entity-level backtest is implied.')
      await demo.pause(18_000)
    })
  })

  await test.step('Review the ETF mapping boundary', async () => {
    await demo.step('ETF research boundary', async () => {
      await page.getByRole('tab', { name: 'ETF Themes' }).click()
      await expect(page.getByRole('heading', { name: 'ETF Themes' })).toBeVisible()
      await demo.verify(page.getByText(/No manual ETF mappings yet/), 'Mappings require a dated rationale')
      await demo.caption('ETF Themes', 'Verify: no mappings, ticker validation or market-data coverage are invented.')
      await demo.pause(18_000)
    })
  })

  await test.step('State the NIP-to-TAC export boundary', async () => {
    await demo.step('NIP symbol-feature export boundary', async () => {
      await expect(page.getByRole('heading', { name: 'ETF Themes' })).toBeVisible()
      await demo.verify(page.getByText(/No manual ETF mappings yet/), 'No reviewed NIP-to-symbol export is available here')
      await demo.caption('NIP-to-TAC boundary', 'Verify: TAC/Qlib narr-v1 support is from fina-scraper; NIP symbol mapping and export remain unbuilt.')
      await demo.pause(20_000)
    })
  })

  await test.step('Review the human editorial gate', async () => {
    await demo.step('Editorial human review', async () => {
      await page.getByRole('tab', { name: 'Editorial' }).click()
      await expect(page.getByRole('heading', { name: 'Editorial Planning' })).toBeVisible()
      await expect(page.getByText(/Awaiting human review|No editorial candidates yet/)).toBeVisible()
      await demo.caption('Editorial', 'Verify: candidates stay unreviewed until a human decision is recorded.')
      await demo.pause(18_000)
    })
  })

  await test.step('Review cached audio and the transcription step log', async () => {
    await demo.step('Cached media review', async () => {
      await page.getByRole('tab', { name: 'Event review' }).click()
      await expect(checklist).toContainText('5/5 complete')
      await demo.verify(page.getByText('Cached media').first(), 'Replay the audio NIP downloaded')
      await demo.caption('Cached media', 'Verify: the exact downloaded audio and transcript preview are reviewable and deletable.')
      await demo.pause(18_000)
    })
  })

  await test.step('Return to the completed setup checklist', async () => {
    await demo.step('Close', async () => {
      await demo.verify(checklist, 'All five steps complete')
      await demo.caption('Narrative Intelligence', 'Synthetic fixture run for a repeatable demo: rights → discovery → transcription → evidence → derived projections.')
      await demo.pause(25_000)
    })
  })
})
