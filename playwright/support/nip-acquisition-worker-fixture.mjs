import { createHash } from 'node:crypto'

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex')
let pending = ''

function fixtureBatch(request) {
  const startedAt = new Date().toISOString()
  const quote = 'Atlas Quant reports strong inflows.'
  const transcript = `Synthetic Top Trader Unplugged Playwright fixture transcript. ${quote}`
  const quoteStart = transcript.indexOf(quote)
  const provenance = {
    tier: 'tier2_llm',
    model: 'fixture-worker-model',
    model_version: 'v1',
    prompt_version: 'nip-acquisition-playwright-v1',
    confidence_millis: 900,
    extracted_at: startedAt,
  }
  const claims = [{
    worker_claim_id: 'fixture-claim-atlas-inflows',
    subject: 'Atlas Quant',
    predicate: 'reports',
    object: 'strong inflows',
    confidence_millis: 900,
    review_status: 'fast_glance',
    extraction: provenance,
    evidence: {
      payload: 'transcript',
      quote,
      start_offset: quoteStart,
      end_offset: quoteStart + quote.length,
    },
    claim_text: quote,
    claim_type: 'assertion',
    polarity: 'positive',
    certainty_millis: 850,
    attribution: 'Synthetic fixture speaker',
    valid_from: startedAt,
    entity_refs: [{ worker_entity_id: 'fixture-entity-atlas-quant', role: 'subject' }],
  }]
  const entities = [{
    worker_entity_id: 'fixture-entity-atlas-quant',
    canonical_id: 'fixture:atlas-quant',
    name: 'Atlas Quant',
    entity_type: 'company',
    ticker: null,
    extraction: provenance,
    evidence: [{
      payload: 'transcript',
      quote: 'Atlas Quant',
      start_offset: transcript.indexOf('Atlas Quant'),
      end_offset: transcript.indexOf('Atlas Quant') + 'Atlas Quant'.length,
    }],
  }]
  const contentHash = sha256(transcript)
  return {
    contract_version: 2,
    producer: { name: 'fina-scraper', version: 'playwright-synthetic-worker-1' },
    run_id: `fixture-${request.job_id}`,
    started_at: startedAt,
    completed_at: startedAt,
    items: [{
      source_id: request.source_id,
      worker_source_key: request.worker_site_id,
      worker_item_id: `fixture-item-${request.job_id}`,
      source_url: 'https://nip-e2e-binding.test/episodes/synthetic-atlas-quant',
      title: 'Synthetic episode: Atlas Quant inflows',
      content_kind: 'transcript',
      content_text: transcript,
      content_hash: contentHash,
      published_at: startedAt,
      ingested_at: startedAt,
      valid_from: startedAt,
      valid_to: null,
      availability: 'live',
      transcript: {
        transcript_text: transcript,
        content_hash: contentHash,
        language: 'en',
        method: 'fixture_transcript',
        model: 'fixture-worker-model',
        model_version: 'v1',
        transcribed_at: startedAt,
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
}

function send(message) {
  if (message.method === 'notifications/initialized') return
  let result
  if (message.method === 'initialize') {
    result = {
      protocolVersion: '2025-11-25',
      capabilities: { tools: {} },
      serverInfo: { name: 'nip-playwright-synthetic-worker', version: '1.0.0' },
    }
  } else if (message.method === 'tools/list') {
    result = { tools: [{ name: 'nip_acquire', description: 'nip-acquire-v1 synthetic fixture worker' }] }
  } else if (message.method === 'tools/call' && message.params?.name === 'nip_acquire') {
    const request = message.params.arguments
    const timestamp = new Date().toISOString()
    const acquisition = {
      protocol: 'nip-acquire-v1',
      job_id: request.job_id,
      source_id: request.source_id,
      worker_site_id: request.worker_site_id,
      status: 'succeeded',
      worker_run_id: `fixture-${request.job_id}`,
      producer: { name: 'fina-scraper', version: 'playwright-synthetic-worker-1' },
      started_at: timestamp,
      completed_at: timestamp,
      batches: [fixtureBatch(request)],
      diagnostics: [],
    }
    result = {
      content: [{ type: 'text', text: JSON.stringify(acquisition) }],
      structuredContent: acquisition,
    }
  } else {
    process.stdout.write(`${JSON.stringify({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32601, message: 'Unsupported synthetic fixture worker request' },
    })}\n`)
    return
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`)
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  pending += chunk
  let newline
  while ((newline = pending.indexOf('\n')) >= 0) {
    const line = pending.slice(0, newline).trim()
    pending = pending.slice(newline + 1)
    if (!line) continue
    try {
      send(JSON.parse(line))
    } catch (error) {
      process.stderr.write(`synthetic fixture worker: ${error.message}\n`)
      process.exitCode = 1
    }
  }
})
