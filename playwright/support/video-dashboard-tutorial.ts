import type { Page } from '@playwright/test'

export const tutorialEvent = {
  event_id: 'event-video-tutorial-1',
  title: 'Policy outlook fixture',
  source_id: 'podcast-demo',
  source_native_id: 'episode-1',
  canonical_url: null,
  content_hash: 'tutorial-event-hash',
  content_text: 'The retained research team expects policy to remain restrictive until inflation cools.',
}

const quote = 'policy to remain restrictive until inflation cools'
const start = tutorialEvent.content_text.indexOf(quote)

export const tutorialClaims = [
  {
    claim_id: 'claim-video-tutorial-1',
    claim_text: 'Policy is expected to remain restrictive until inflation cools.',
    speaker_or_author: 'Retained research team',
    confidence_millis: 900,
    extraction_run_id: 'tutorial-fixture-run',
    provider: 'fixture-only',
    model: 'fixture-model',
    prompt_version: 'fixture-v1',
    extracted_at: '2026-11-18T09:00:00Z',
    evidence: [{ event_id: tutorialEvent.event_id, quote, start_offset: start, end_offset: start + quote.length }],
  },
  {
    claim_id: 'claim-video-tutorial-2',
    claim_text: 'The policy stance is tied to inflation cooling.',
    speaker_or_author: 'Retained research team',
    confidence_millis: 850,
    extraction_run_id: 'tutorial-fixture-run',
    provider: 'fixture-only',
    model: 'fixture-model',
    prompt_version: 'fixture-v1',
    extracted_at: '2026-11-18T09:01:00Z',
    evidence: [{ event_id: tutorialEvent.event_id, quote: 'until inflation cools', start_offset: start + 29, end_offset: start + quote.length }],
  },
]

export interface VideoTutorialState {
  project: Record<string, unknown> | null
  episode: Record<string, unknown> | null
  evidenceLinks: Array<Record<string, unknown>>
  visualSpecs: Array<Record<string, unknown>>
  captureModes: string[]
  polls: number
  asset: Record<string, unknown> | null
}

export async function stubVideoDashboardTutorial(page: Page): Promise<VideoTutorialState> {
  const state: VideoTutorialState = {
    project: null,
    episode: null,
    evidenceLinks: [],
    visualSpecs: [],
    captureModes: [],
    polls: 0,
    asset: null,
  }

  await page.route('**/nip/mcp', async (route) => {
    const body = route.request().postDataJSON() as {
      id?: number
      method?: string
      params?: { name?: string; arguments?: Record<string, unknown> }
    }
    if (body.method === 'notifications/initialized') return route.fulfill({ status: 202, body: '' })
    let value: unknown = {}
    if (body.method === 'initialize') {
      value = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'video-dashboard-tutorial', version: '0.1.0' } }
    } else if (body.method === 'tools/call') {
      const name = body.params?.name
      const args = body.params?.arguments ?? {}
      if (name === 'video_capabilities') value = { planning: 'ready', evidence_linkage: 'ready', deterministic_renderer: 'linkzag_adapter', generative_video: 'not_configured', tts: 'not_configured', asr: 'not_configured', disclosure: 'Fixture-backed product demo; tutorial narration is exported separately.' }
      else if (name === 'list_video_projects') value = state.project ? [state.project] : []
      else if (name === 'create_video_project') { state.project = args.project as Record<string, unknown>; value = state.project }
      else if (name === 'list_video_episodes') value = state.episode ? [state.episode] : []
      else if (name === 'create_video_episode') { state.episode = args.episode as Record<string, unknown>; value = state.episode }
      else if (name === 'get_video_episode') value = state.episode ?? {}
      else if (name === 'list_video_assets' || name === 'list_video_project_assets') value = state.asset ? [state.asset] : []
      else if (name === 'list_video_workflows') value = [{ workflow_id: 'linkzag.commentary.v1', revision: 1, capability: 'deterministic_segment', provider_adapter: 'linkzag', schema_version: '1', model_identity: null, parameters: {}, created_at: '2026-11-18T09:00:00Z' }]
      else if (name === 'list_podcast_episodes') value = [{ title: tutorialEvent.title, state: 'transcribed', source_id: tutorialEvent.source_id }]
      else if (name === 'transcribe_podcast_episode' || name === 'extract_claims_from_event') value = { state: 'succeeded', event_id: tutorialEvent.event_id, claim_id: tutorialClaims[0]?.claim_id }
      else if (name === 'search_events' || name === 'agent_search_evidence') value = { events: [tutorialEvent], next_cursor: null }
      else if (name === 'get_event') value = tutorialEvent
      else if (name === 'list_claims') value = tutorialClaims
      else if (name === 'list_video_evidence') value = state.evidenceLinks
      else if (name === 'link_video_evidence') { state.evidenceLinks.push(args.evidence as Record<string, unknown>); value = args }
      else if (name === 'list_video_episode_visual_specs') value = state.visualSpecs
      else if (name === 'save_video_visual_spec') { state.visualSpecs.push(args.spec as Record<string, unknown>); value = args.spec }
      else if (name === 'render_video_linkzag') {
        state.captureModes.push(String(args.capture_mode ?? 'flash'))
        value = { job_id: 'video-tutorial-job-1', operation: 'linkzag.segment', status: 'queued', input_revision: args.visual_spec_revision, progress_millis: 0, cancellation_requested: false, resource_estimate: args, output_manifest: null, safe_error_message: null, started_at: null, finished_at: null, created_at: '2026-11-18T09:00:00Z' }
      } else if (name === 'video_job_status') {
        state.polls += 1
        if (state.polls < 2) value = { job_id: 'video-tutorial-job-1', operation: 'linkzag.segment', status: 'running', input_revision: 1, progress_millis: 42000, cancellation_requested: false, resource_estimate: {}, output_manifest: null, safe_error_message: null, started_at: '2026-11-18T09:00:00Z', finished_at: null, created_at: '2026-11-18T09:00:00Z' }
        else {
          state.asset = { asset_id: 'linkzag-video-tutorial', revision: 1, asset_kind: 'linkzag_segment', relative_path: 'video/linkzag/video-tutorial-job-1/output/commentary.mp4', mime_type: 'video/mp4', content_hash: 'video-tutorial-checksum', width: 1280, height: 720, duration_ms: 12000, provider: 'linkzag', workflow_id: 'linkzag.commentary.v1', model: null, reproducibility: 'deterministic', capability_state: 'ready', license_state: 'fixture_only', job_id: 'video-tutorial-job-1', created_at: '2026-11-18T09:00:00Z' }
          value = { job_id: 'video-tutorial-job-1', operation: 'linkzag.segment', status: 'succeeded', input_revision: 1, progress_millis: 100000, cancellation_requested: false, resource_estimate: { capture_mode: 'full' }, output_manifest: { asset: state.asset, capture_mode: 'full', deterministic: true }, safe_error_message: null, started_at: '2026-11-18T09:00:00Z', finished_at: '2026-11-18T09:00:10Z', created_at: '2026-11-18T09:00:00Z' }
        }
      } else if (name?.startsWith('save_video_')) value = args
      const result = { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] }
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Mcp-Session-Id': 'video-tutorial-session' }, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }) })
  })

  return state
}

export async function callVideoTutorialTool(page: Page, name: string, args: Record<string, unknown> = {}) {
  await page.evaluate(async ({ name, args }) => {
    await fetch('/nip/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }),
    })
  }, { name, args })
}
