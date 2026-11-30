import { createHash } from 'node:crypto'
import { expect, test } from './fixtures/test'
import { NipMcpClient } from './support/nipMcpClient'

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')

test('a clean NIP lake builds reviewed entity features from evidence-backed acquisition data @journey-nip-entity-features', async () => {
  test.skip(process.env.PLAYWRIGHT_NIP !== 'on', 'run with PLAYWRIGHT_NIP=on and a fresh NIP_E2E_RUN_ID for the isolated NIP service')
  test.setTimeout(180_000)

  const runId = process.env.NIP_E2E_RUN_ID
  expect(runId, 'PLAYWRIGHT_NIP=on requires the launcher-provided fresh NIP_E2E_RUN_ID').toBeTruthy()
  const mcp = new NipMcpClient(process.env.NIP_MCP_URL ?? 'http://127.0.0.1:8794/mcp')
  const status = await mcp.callTool<{ event_count: number; claim_count: number; database_path: string }>('nip_resource_status')
  expect(status.event_count, 'start from an empirically empty disposable store').toBe(0)
  expect(status.claim_count).toBe(0)
  expect(status.database_path).toContain(`${runId}/_nip`)

  const sourceId = `nip-feature-${runId}`
  const workerSiteId = 'nip-e2e-binding-profile'
  const feedUrl = 'https://nip-e2e-binding.test/feed.xml'
  const sourceUrl = 'https://nip-e2e-binding.test/episodes/nip-feature-fixture'
  const rights = 'Synthetic fixture approved for local test processing and retention.'
  await mcp.callTool('create_source', {
    source_id: sourceId,
    kind: 'podcast',
    display_name: `Entity feature fixture ${runId}`,
    locator: feedUrl,
    rights_statement: rights,
    user_confirmed_rights: true,
    per_scan_limit: 1,
  })
  await mcp.callTool('bind_acquisition_source', {
    worker_site_id: workerSiteId,
    source_id: sourceId,
    reviewed_by: 'playwright-phase5-reviewer',
    review_note: 'Test-only fixture source and rights reviewed.',
    user_confirmed: true,
  })

  const now = new Date().toISOString()
  const claimQuote = 'Apex Inc. raises guidance.'
  const transcript = `Fixture transcript: ${claimQuote}`
  const quoteStart = transcript.indexOf(claimQuote)
  const provenance = {
    tier: 'tier2_llm',
    model: 'fixture-model',
    model_version: 'v1',
    prompt_version: 'phase5-playwright-v1',
    confidence_millis: 900,
    extracted_at: now,
  }
  const claims = [{
    worker_claim_id: 'claim-1',
    subject: 'Apex Inc.',
    predicate: 'raises',
    object: 'guidance',
    confidence_millis: 900,
    review_status: 'fast_glance',
    extraction: provenance,
    evidence: {
      payload: 'transcript',
      quote: claimQuote,
      start_offset: quoteStart,
      end_offset: quoteStart + claimQuote.length,
    },
    claim_text: 'Apex Inc. raises guidance.',
    claim_type: 'assertion',
    polarity: 'positive',
    certainty_millis: 850,
    attribution: 'Fixture speaker',
    valid_from: now,
    entity_refs: [{ worker_entity_id: 'entity-1', role: 'subject' }],
  }]
  const entities = [{
    worker_entity_id: 'entity-1',
    canonical_id: 'untrusted-fixture-id',
    name: 'Apex Inc.',
    entity_type: 'company',
    ticker: 'APX',
    extraction: provenance,
    evidence: [{
      payload: 'transcript',
      quote: 'Apex Inc.',
      start_offset: quoteStart,
      end_offset: quoteStart + 'Apex Inc.'.length,
    }],
  }]
  const batch = {
    contract_version: 2,
    producer: { name: 'fina-scraper', version: 'playwright-fixture-1' },
    run_id: `phase5-${runId}`,
    started_at: now,
    completed_at: now,
    items: [{
      source_id: sourceId,
      worker_source_key: workerSiteId,
      worker_item_id: `entity-feature-item-${runId}`,
      source_url: sourceUrl,
      title: 'Apex guidance fixture',
      content_kind: 'article',
      content_text: transcript,
      content_hash: sha256(transcript),
      published_at: now,
      ingested_at: now,
      valid_from: now,
      valid_to: null,
      availability: 'live',
      transcript: {
        transcript_text: transcript,
        content_hash: sha256(transcript),
        language: 'en',
        method: 'fixture_asr',
        model: 'fixture-model',
        model_version: 'v1',
        transcribed_at: now,
      },
      claims,
      entities,
      features: [],
      derivation_manifest: {
        claim_status: 'complete',
        entity_status: 'complete',
        claim_count: claims.length,
        entity_count: entities.length,
        claim_windows_covered: 1,
        entity_windows_covered: 1,
        output_hash: sha256(JSON.stringify([claims, entities])),
      },
    }],
  }

  const ingested = await mcp.callTool<{ event_id: string; derivation_run_id: string; replay: boolean }>('ingest_acquisition_item', {
    worker_site_id: workerSiteId,
    batch,
  })
  expect(ingested.event_id).toBeTruthy()
  expect(ingested.replay).toBe(false)

  const annotations = await mcp.callTool<Array<{
    claim_id: string
    event_id: string
    nip_review_status: string
    evidence_quote: string
  }>>('list_nip_claim_annotations', { limit: 20, offset: 0 })
  const claim = annotations.find((item) => item.event_id === ingested.event_id)
  expect(claim).toMatchObject({ nip_review_status: 'pending', evidence_quote: claimQuote })

  const unresolved = await mcp.callTool<Array<{
    mention_id: string
    event_id: string
    ticker_hint: string | null
    resolution_status: string
    evidence: Array<{ quote: string; start_offset: number; end_offset: number }>
  }>>('list_nip_entity_mentions', { limit: 20, unresolved_only: true })
  const mention = unresolved.find((item) => item.event_id === ingested.event_id)
  expect(mention).toBeTruthy()
  expect(mention?.resolution_status).toBe('unresolved')
  expect(mention?.ticker_hint).toBe('APX')
  expect(mention?.evidence[0]?.quote).toBe('Apex Inc.')

  const resolution = await mcp.callTool<{
    mention_id: string
    decision_kind: string
    entity: { entity_id: string; entity_kind: string; display_name: string }
  }>('review_nip_entity_mention', {
    mention_id: mention!.mention_id,
    decision_kind: 'resolve',
    entity_kind: 'company',
    display_name: 'Apex Inc.',
    reviewer: 'playwright-phase5-reviewer',
    reason: 'Fixture evidence explicitly names the company; ticker remains an untrusted hint.',
  })
  expect(resolution.decision_kind).toBe('resolve')
  expect(resolution.entity).toMatchObject({ entity_kind: 'company', display_name: 'Apex Inc.' })

  const resolutionHistory = await mcp.callTool<Array<{ known_at: string }>>('list_nip_entity_resolution_history', {
    mention_id: mention!.mention_id,
    limit: 10,
    offset: 0,
  })
  expect(resolutionHistory).toHaveLength(1)
  const windowStart = new Date(Date.now() - 60_000).toISOString()
  const windowEnd = new Date(Date.now() + 86_400_000).toISOString()
  const beforeSnapshot = await mcp.callTool<{ claim_count: number }>('compute_nip_feature_snapshot', {
    entity_id: resolution.entity.entity_id,
    window_start: windowStart,
    window_end: windowEnd,
    as_of: resolutionHistory[0]!.known_at,
  })
  expect(beforeSnapshot.claim_count, 'pending claims are excluded from the default snapshot').toBe(0)

  await mcp.callTool('review_nip_claim', {
    claim_id: claim!.claim_id,
    review_status: 'accepted',
    reviewer: 'playwright-phase5-reviewer',
    reason: 'Fixture claim quote verified against the retained transcript.',
  })
  const claimReviewHistory = await mcp.callTool<Array<{ known_at: string; review_status: string }>>('list_nip_claim_review_history', {
    claim_id: claim!.claim_id,
    limit: 10,
    offset: 0,
  })
  expect(claimReviewHistory[0]?.review_status).toBe('accepted')
  const snapshot = await mcp.callTool<{
    entity_id: string
    claim_count: number
    source_count: number
    input_hash: string
    features: Array<{ feature_key: string; value_numeric: number | null; sample_count: number; availability: string }>
  }>('compute_nip_feature_snapshot', {
    entity_id: resolution.entity.entity_id,
    window_start: windowStart,
    window_end: windowEnd,
    as_of: claimReviewHistory[0]!.known_at,
  })
  expect(snapshot).toMatchObject({ entity_id: resolution.entity.entity_id, claim_count: 1, source_count: 1 })
  expect(snapshot.features.find((feature) => feature.feature_key === 'nip.claim_observation_count')).toMatchObject({
    value_numeric: 1,
    sample_count: 1,
    availability: 'available',
  })
  const agentThesisText = 'Apex guidance rises, subject to human review.'
  const agentResult = await mcp.callTool<{
    analysis: {
      analysis_id: string
      event_id: string
      narrative_thesis: string
      provenance_status: string
      entities: Array<{
        canonical_name: string
        resolution_status: string
        evidence: { event_id: string; quote: string | null; start_offset: number | null; end_offset: number | null }
      }>
    }
    claims: Array<{
      claim_id: string
      claim_text: string
      provider_kind: string | null
      model: string
      extraction_tier: string | null
      review_status: string | null
      evidence: Array<{ event_id: string; quote: string | null; start_offset: number | null; end_offset: number | null }>
    }>
  }>('build_agent_narrative_graph', {
    event_id: ingested.event_id,
    producer: 'playwright-external-agent-fixture',
    model: 'fixture-agent-model',
    prompt_version: 'external-agent-parity-v1',
    narrative_title: 'Apex guidance change',
    narrative_thesis: agentThesisText,
    narrative_summary: 'A structured external-agent draft tied to the retained transcript.',
    entities: [{
      canonical_name: 'Apex Inc.',
      entity_type: 'company',
      surface_form: 'Apex Inc.',
      evidence_quote: claimQuote,
    }],
    claims: [{
      claim_text: claimQuote,
      claim_type: 'guidance',
      speaker_or_author: 'Fixture speaker',
      confidence_millis: 900,
      evidence_quote: claimQuote,
      entity_names: ['Apex Inc.'],
      polarity: 'positive',
      horizon: null,
      tier: 'tier2_llm',
    }],
  })
  expect(agentResult.analysis).toMatchObject({
    event_id: ingested.event_id,
    narrative_thesis: agentThesisText,
    provenance_status: 'caller_declared_external_agent_unattested',
  })
  expect(agentResult.analysis.entities[0]).toMatchObject({
    canonical_name: 'Apex Inc.',
    resolution_status: 'unresolved_candidate',
    evidence: { event_id: ingested.event_id, quote: claimQuote },
  })
  expect(agentResult.claims[0]).toMatchObject({
    claim_text: claimQuote,
    provider_kind: 'external_agent',
    model: 'fixture-agent-model',
    extraction_tier: 'tier2_llm',
    review_status: null,
    evidence: [{ event_id: ingested.event_id, quote: claimQuote }],
  })
  const agentAnalyses = await mcp.callTool<Array<{ analysis_id: string; narrative_thesis: string }>>('list_agent_narrative_analyses')
  expect(agentAnalyses).toEqual(expect.arrayContaining([
    expect.objectContaining({ analysis_id: agentResult.analysis.analysis_id, narrative_thesis: agentThesisText }),
  ]))

  const thesisTime = new Date().toISOString()
  const draftThesis = {
    thesis_id: `agent-thesis-${runId}`,
    title: 'Apex guidance — provisional external-agent draft',
    entity_symbol: null,
    direction: 'neutral',
    horizon: 'next quarter',
    as_of: thesisTime,
    thesis_basis: 'provisional_fast_glance',
    confidence_millis: 500,
    reason: 'External-agent draft; entity mapping and claim review are pending.',
    status: 'draft',
    invalidation_condition: 'A retained report revises guidance downward.',
    what_would_change_mind: 'A subsequent filing contradicts the guidance change.',
    claim_ids: [agentResult.claims[0]!.claim_id],
    rejected_claims: [],
    created_at: thesisTime,
    updated_at: thesisTime,
  }
  const storedThesis = await mcp.callTool<{ thesis_id: string; status: string; thesis_basis: string }>('save_thesis', { thesis: draftThesis })
  expect(storedThesis).toMatchObject({
    thesis_id: draftThesis.thesis_id,
    status: 'draft',
    thesis_basis: 'provisional_fast_glance',
  })
  const attemptedPromotion = await mcp.callToolRaw('save_thesis', {
    thesis: { ...draftThesis, status: 'backtested', updated_at: thesisTime },
  })
  expect(attemptedPromotion.isError, 'provisional external-agent drafts must not bypass the backtest gate').toBe(true)

  const persisted = await mcp.callTool<Array<{ feature_run_id: string; input_hash: string }>>('list_nip_feature_snapshots', {
    entity_id: resolution.entity.entity_id,
    limit: 10,
  })
  expect(persisted.some((item) => item.input_hash === snapshot.input_hash)).toBe(true)
})
