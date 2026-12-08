import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ClaimExplorer, EpisodePanel, EvidencePanel, GraphExplorer, NarrativeWorkflowGuide, NarrativeWorkspace, OperationalMonitor, ProviderStatusPanel, SetupChecklist, TranscriptDialog } from '../components/NarrativeWorkspace'
import type { NarrativeEvidencePage } from '../repository'
import type { NipClaim, NipEvent, NipExtractionStatus, NipNarrativeGraph, NipPodcastEpisode, NipPodcastSubscription, NipProviderStatus, NipResourceStatus } from '../types'

const narrativeApiMock = vi.hoisted(() => ({
  health: vi.fn(), capabilities: vi.fn(), searchEvents: vi.fn(), getEvent: vi.fn(), listClaims: vi.fn(),
  listPodcastSubscriptions: vi.fn(), listSources: vi.fn(), listNarrativeClusters: vi.fn(),
  signalSnapshot: vi.fn(), listEtfMappings: vi.fn(), listEditorialCandidates: vi.fn(),
  resourceStatus: vi.fn(), extractionStatus: vi.fn(), listNarrativeGraph: vi.fn(),
  providerStatus: vi.fn(), listPodcastTranscriptionJobs: vi.fn(), asrStatus: vi.fn(),
  extractClaimsFromEvent: vi.fn(), listNipEntities: vi.fn(), listNipEntityMentions: vi.fn(),
  findPodcastEpisodeEvent: vi.fn(), startPodcastTranscription: vi.fn(),
  listMediaArtifacts: vi.fn(), listEpisodePage: vi.fn(), rebuildNarrativeClusters: vi.fn(),
  rebuildNarrativeGraph: vi.fn(), refreshDuePodcastFeeds: vi.fn(),
}))

vi.mock('../api', () => ({ narrativeApi: narrativeApiMock }))

describe('NarrativeWorkflowGuide', () => {
  it('explains the separate source paths and navigates to the workflow views', () => {
    const onOpen = vi.fn()
    render(<NarrativeWorkflowGuide onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: /From acquired source to research views/ }))
    expect(screen.getByText(/separate fina-scraper entity lake table and Radar still require/)).toBeTruthy()
    expect(screen.getAllByRole('listitem')[3].textContent).toContain('Run triage')
    expect(screen.getAllByRole('listitem')[3].textContent).toContain('it does not create a thesis')
    for (const [label, view] of [['Schedules', 'schedules'], ['Graph', 'graph'], ['Entities', 'entities'], ['Radar', 'radar'], ['Thesis', 'thesis']] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      expect(onOpen).toHaveBeenLastCalledWith(view)
    }
  })
})

const event: NipEvent = {
  schema_version: 1,
  event_id: 'event-fixture-1',
  source_id: 'fixture-show',
  source_native_id: 'episode-1',
  canonical_url: 'fixture://episode-1',
  content_hash: 'abc123',
  content_text: 'Rates remain restrictive until inflation cools.',
  times: { published_at: '2026-11-15T12:00:00Z', source_updated_at: null, captured_at: '2026-11-16T09:00:00Z', ingested_at: '2026-11-16T09:00:01Z' },
  revision_of: null,
}

const claim: NipClaim = {
  claim_id: 'claim-fixture-1',
  claim_text: 'Policy remains restrictive.',
  speaker_or_author: 'Synthetic analyst',
  confidence_millis: 920,
  extraction_run_id: 'run-fixture-1',
  provider: 'deterministic_fake',
  model: 'fixture-claim-model',
  prompt_version: 'nip-claims-v1',
  extracted_at: '2026-11-16T09:01:00Z',
  evidence: [{ event_id: 'event-fixture-1', quote: 'Rates remain restrictive until inflation cools.', start_offset: 0, end_offset: 48 }],
}

describe('ClaimExplorer', () => {
  it('renders provenance and evidence for the selected claim', () => {
    render(<ClaimExplorer claims={[claim]} events={[event]} onSelectClaim={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Policy remains restrictive.' })).toBeTruthy()
    expect(screen.getByText('“Rates remain restrictive until inflation cools.”')).toBeTruthy()
    expect(screen.getByText('deterministic_fake')).toBeTruthy()
    expect(screen.getByText(/fixture-show · published/)).toBeTruthy()
  })

  it('selects another claim from the list', () => {
    const second = { ...claim, claim_id: 'claim-fixture-2', claim_text: 'Inflation is cooling.', evidence: [] }
    const onSelectClaim = vi.fn()
    render(<ClaimExplorer claims={[claim, second]} events={[event]} onSelectClaim={onSelectClaim} />)
    fireEvent.click(screen.getByRole('button', { name: /Inflation is cooling/ }))
    expect(onSelectClaim).toHaveBeenCalledWith(second)
  })

  it('filters claims by all words across claim and cited event text', () => {
    const second = { ...claim, claim_id: 'claim-fixture-2', claim_text: 'NVDA guidance improved.', evidence: [{ ...claim.evidence[0], event_id: 'event-fixture-2', quote: 'Company outlook improved.' }] }
    const other = { ...claim, claim_id: 'claim-fixture-3', claim_text: 'AMD guidance improved.', evidence: [] }
    render(<ClaimExplorer claims={[claim, second, other]} events={[event, { ...event, event_id: 'event-fixture-2', source_id: 'edgar-nvda' }]} onSelectClaim={vi.fn()} />)
    fireEvent.change(screen.getByTestId('claim-filter-text'), { target: { value: 'edgar nvda' } })
    expect(screen.getByTestId('claim-row-claim-fixture-2')).toBeTruthy()
    expect(screen.queryByTestId('claim-row-claim-fixture-1')).toBeNull()
    expect(screen.queryByTestId('claim-row-claim-fixture-3')).toBeNull()
  })

  it('shows the canonical event ID and opens cited events that are outside the loaded page', () => {
    const missingEventClaim = { ...claim, evidence: [{ ...claim.evidence[0], event_id: 'event-not-on-current-page' }] }
    const onOpenEvent = vi.fn()
    render(<ClaimExplorer claims={[missingEventClaim]} events={[]} onSelectClaim={vi.fn()} onOpenEvent={onOpenEvent} />)
    expect(screen.getByText('Event ID: event-not-on-current-page')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open source event' }))
    expect(onOpenEvent).toHaveBeenCalledWith('event-not-on-current-page')
  })
})

const providerStatus: NipProviderStatus = {
  configured: true,
  bridge_state: 'ready',
  provider_kind: 'remote',
  provider_id: 'provider-a',
  model: 'model-a',
  reasoning_effort: 'low',
  provider_api: 'chat',
  remote: true,
  consent: 'missing',
  consent_recorded_at: null,
  disclosure: 'Transcript text and the claim-extraction prompt will be sent to provider-a (model-a) for remote claim extraction.',
  extraction_state: 'consent_required',
  warnings: ['remote_consent_missing'],
}

describe('ProviderStatusPanel', () => {
  it('shows the selected remote binding, disclosure, and consent action before extraction', () => {
    render(<ProviderStatusPanel status={providerStatus} busy={false} onGrant={vi.fn()} onRevoke={vi.fn()} />)
    expect(screen.getByText('model-a')).toBeTruthy()
    expect(screen.getByText('provider-a')).toBeTruthy()
    expect(screen.getByText('remote')).toBeTruthy()
    expect(screen.getByText(/will be sent to provider-a \(model-a\)/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Allow remote extraction/ })).toBeTruthy()
  })

  it('documents how to start the OpenCode adapter when that provider type cannot run', () => {
    render(<ProviderStatusPanel status={{ ...providerStatus, provider_type: 'opencode_open_ai_compatible', consent: 'granted', extraction_state: 'unavailable' }} busy={false} onGrant={vi.fn()} onRevoke={vi.fn()} />)
    expect(screen.getByText('How to start the OpenCode adapter')).toBeTruthy()
    expect(screen.getByText(/npm run build --workspace @rigai\/opencode/)).toBeTruthy()
    expect(screen.getByText(/RIGA_OPENCODE_PORT=8791/)).toBeTruthy()
    expect(screen.getByText(/127\.0\.0\.1:8791\/v1/)).toBeTruthy()
  })

  it('shows unavailable bridge state without falling back to a fake provider', () => {
    render(<ProviderStatusPanel status={{ ...providerStatus, configured: false, bridge_state: 'not_configured', provider_kind: null, provider_id: null, model: null, remote: false, consent: 'not_required', extraction_state: 'unavailable', warnings: ['riga_bridge_not_configured'] }} busy={false} onGrant={vi.fn()} onRevoke={vi.fn()} />)
    expect(screen.getByText('Provider bridge not configured')).toBeTruthy()
    expect(screen.getByText(/does not fall back/)).toBeTruthy()
    expect(screen.getByText(/riga_bridge_not_configured/)).toBeTruthy()
  })
})

const resource: NipResourceStatus = {
  observed_at: '2026-11-17T12:00:00Z', database_path: '/tmp/nip.duckdb', database_bytes: 4096,
  event_count: 12, claim_count: 4, extraction_run_count: 2, cluster_count: 2, graph_edge_count: 7,
  scheduler_interval_seconds: 21600, scheduler_state: 'process_lifetime', semantic_index_state: 'ready',
  semantic_model: 'benchmark-financial-hash', warnings: [],
}

const extraction: NipExtractionStatus = {
  observed_at: '2026-11-17T12:00:00Z', state: 'succeeded', claim_count: 4, extraction_run_count: 2,
  latest_run_id: 'run-2', latest_provider: 'deterministic_fake', latest_model: 'fixture-claim-model',
  latest_prompt_version: 'nip-claims-v1', latest_extracted_at: '2026-11-17T11:59:00Z',
  evidence_linked_claim_count: 4, warnings: [],
}

describe('OperationalMonitor', () => {
  it('shows local resource counts, extraction provenance, graph edges, and scheduler cadence', () => {
    render(<OperationalMonitor resource={resource} extraction={extraction} />)
    expect(screen.getByText('12 events · 4096 B')).toBeTruthy()
    expect(screen.getByText('4 claims · 2 runs')).toBeTruthy()
    expect(screen.getByText('7 evidence edges')).toBeTruthy()
    expect(screen.getByText('Every 6h · process_lifetime')).toBeTruthy()
    expect(screen.getByText(/deterministic_fake \/ fixture-claim-model/)).toBeTruthy()
  })

  it('shows safe unavailable and warning states instead of fabricated success', () => {
    render(<OperationalMonitor resource={{ ...resource, semantic_index_state: 'not_built', warnings: ['semantic_index_not_built', 'graph_projection_not_built'] }} extraction={{ ...extraction, state: 'idle', claim_count: 0, extraction_run_count: 0, latest_run_id: null, latest_provider: null, latest_model: null, warnings: [] }} />)
    expect(screen.getByText('0 claims · 0 runs')).toBeTruthy()
    expect(screen.getByText('No extraction run has committed claims yet.')).toBeTruthy()
    expect(screen.getByText(/semantic_index_not_built · graph_projection_not_built/)).toBeTruthy()
  })

  it('renders a loading state when both status calls are pending', () => {
    render(<OperationalMonitor resource={null} extraction={null} />)
    expect(screen.getAllByText('Checking…')).toHaveLength(4)
    expect(screen.getByText('No extraction run has committed claims yet.')).toBeTruthy()
  })
})

describe('EvidencePanel', () => {
  it('renders both native origins and opens only canonical NIP events', () => {
    const onOpenNipEvent = vi.fn()
    const onRunScraperProfile = vi.fn()
    const page: NarrativeEvidencePage = {
      nip_next_cursor: null,
      unavailable_origins: [],
      records: [
        { origin: 'nip_event', native_id: event.event_id, event },
        { origin: 'scraper_item', native_id: 'scraper-item-1', item: {
          id: 'scraper-item-1', site_id: 'site-a', source_url: 'https://example.test/item', title: 'Scraper-only item',
          published_at: '2026-11-16T08:00:00Z', ingested_at: '2026-11-16T08:01:00Z', valid_from: null, valid_to: null,
          version: 1, content_hash: 'scraper-hash', extraction_path: ['rss'], run_id: 'run-1', availability_mode: 'live',
        } },
      ],
    }
    render(<EvidencePanel page={page} loading={false} error={null} onRetry={vi.fn()} onOpenNipEvent={onOpenNipEvent} onRunScraperProfile={onRunScraperProfile} />)
    expect(screen.getByText('NIP event')).toBeTruthy()
    expect(screen.getByText('Scraper item')).toBeTruthy()
    expect(screen.getByText('Scraper-only item')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /episode-1/ }))
    expect(onOpenNipEvent).toHaveBeenCalledWith(event)
    fireEvent.click(screen.getByRole('button', { name: 'Run site-a profile' }))
    expect(onRunScraperProfile).toHaveBeenCalledWith('site-a')
    expect(screen.getByText(/once per site, not per episode/)).toBeTruthy()
  })

  it('explains that same-site evidence rows share one running profile state', () => {
    const item = {
      id: 'scraper-item-a', site_id: 'site-a', source_url: 'https://example.test/a', title: 'Episode A',
      published_at: null, ingested_at: '2026-11-16T08:01:00Z', valid_from: null, valid_to: null,
      version: 1, content_hash: 'hash-a', extraction_path: ['rss'], run_id: 'run-a', availability_mode: 'live',
    }
    const page: NarrativeEvidencePage = {
      nip_next_cursor: null,
      unavailable_origins: [],
      records: [
        { origin: 'scraper_item', native_id: 'scraper-item-a', item },
        { origin: 'scraper_item', native_id: 'scraper-item-b', item: { ...item, id: 'scraper-item-b', title: 'Episode B' } },
      ],
    }
    render(<EvidencePanel page={page} loading={false} error={null} onRetry={vi.fn()} onOpenNipEvent={vi.fn()} onRunScraperProfile={vi.fn()} busySiteId="site-a" />)
    expect(screen.getAllByRole('button', { name: 'Running site-a profile…' })).toHaveLength(1)
    expect(screen.getByTestId('scraper-profile-actions').querySelectorAll('button')).toHaveLength(1)
    expect(screen.getByTestId('scraper-profile-running-scope').textContent).toContain('single profile control')
  })

  it('reports unavailable origins without hiding available evidence', () => {
    const page: NarrativeEvidencePage = {
      nip_next_cursor: null,
      unavailable_origins: ['scraper_item'],
      records: [{ origin: 'nip_event', native_id: event.event_id, event }],
    }
    render(<EvidencePanel page={page} loading={false} error={null} onRetry={vi.fn()} onOpenNipEvent={vi.fn()} />)
    expect(screen.getByText(/Unavailable origins: scraper_item/)).toBeTruthy()
    expect(screen.getByText('NIP event')).toBeTruthy()
  })
})

const subscription: NipPodcastSubscription = {
  source_id: 'fixture-show',
  feed_url: 'http://127.0.0.1:8795/fixture/feed.xml',
  show_name: 'Illustrative Test Corpus',
  rights_statement: 'Approved for local processing.',
  rights_confirmed_at: '2026-11-16T09:00:00Z',
  state: 'active',
  last_checked_at: '2026-11-16T09:00:00Z',
  next_poll_at: '2026-11-16T15:00:00Z',
  last_error_code: null,
  consecutive_failures: 0,
}

const episode: NipPodcastEpisode = {
  source_id: 'fixture-show',
  source_native_id: 'nip-fixture-episode-1',
  canonical_url: 'http://127.0.0.1:8795/fixture/episode-1',
  title: 'Policy outlook fixture',
  enclosure_url: 'http://127.0.0.1:8795/fixture/episode-1.mp3',
  published_at: '2026-11-15T12:00:00Z',
  discovered_at: '2026-11-16T09:00:00Z',
  state: 'awaiting_local_transcription',
}

const health = { service: 'nip-engine', api_version: 1, readiness: 'ready' as const, schema_version: 8 }

describe('SetupChecklist', () => {
  it('shows the first-run steps and the next action when the provider needs consent', () => {
    render(<SetupChecklist health={health} provider={providerStatus} subscriptions={[]} events={[]} claims={[]} />)
    expect(screen.getByRole('region', { name: 'NIP setup checklist' })).toBeTruthy()
    expect(screen.getByText('Local service')).toBeTruthy()
    expect(screen.getByText('Extraction provider')).toBeTruthy()
    expect(screen.getByText('Consent needed')).toBeTruthy()
    expect(screen.getByText('Next')).toBeTruthy()
    expect(screen.getByText('1/5 complete')).toBeTruthy()
  })

  it('marks every step complete once claims retain source evidence', () => {
    render(<SetupChecklist health={health} provider={{ ...providerStatus, consent: 'granted', extraction_state: 'available' }} subscriptions={[subscription]} events={[event]} claims={[claim]} />)
    expect(screen.getByText('5/5 complete')).toBeTruthy()
    expect(screen.getAllByText('Complete')).toHaveLength(5)
  })
})

describe('EpisodePanel', () => {
  function renderPanel(overrides: Record<string, unknown> = {}) {
    const props = {
      subscriptions: [subscription],
      episodes: [episode],
      total: 1,
      loading: false,
      hasMore: false,
      filters: { sort: 'published_desc' as const, sourceId: 'all', title: '' },
      onFiltersChange: vi.fn(),
      onLoadMore: vi.fn(),
      busyKey: null,
      message: null,
      onTranscribe: vi.fn(),
      transcriptionAvailable: true,
      ...overrides,
    }
    return { props, ...render(<EpisodePanel {...props} />) }
  }

  it('offers local transcription for a discovered episode without implying a remote ASR fallback', () => {
    const { props } = renderPanel()
    expect(screen.getByText('Policy outlook fixture')).toBeTruthy()
    expect(screen.getByText('awaiting local transcription')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Transcribe locally/ }))
    expect(props.onTranscribe).toHaveBeenCalledWith(episode)
  })

  it('shows a disabled transcribe control when local ASR is not configured', () => {
    renderPanel({ transcriptionAvailable: false })
    expect(screen.getByText(/Local ASR is unavailable/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Transcribe locally/ })).toBeDisabled()
  })

  it('offers a publisher transcript even when local ASR is unavailable', () => {
    const onTranscribe = vi.fn()
    renderPanel({ episodes: [{ ...episode, transcript_url: 'https://cdn.test/episode-1.vtt', transcript_type: 'text/vtt' }], transcriptionAvailable: false, onTranscribe })
    expect(screen.getByText(/can still be transcribed without it/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Use publisher transcript/ }))
    expect(onTranscribe).toHaveBeenCalled()
  })

  it('shows the exact ASR blockers and a disabled local transcription control when capability is stale', () => {
    const asrStatus = {
      ready: false, configured: true, comfyui_url: 'http://127.0.0.1:8190', workspace: '/repo/modules/comfy',
      workspace_present: true, render_script: '/repo/modules/comfy/scripts/render.py', render_script_present: true,
      repo_url: 'https://github.com/haymant/comfyui-flows.git', chunk_seconds: 45, python: 'python3',
      python_present: true, ffmpeg_present: true, server_reachable: false, server_device: null,
      asr_nodes_present: false, pack_commit: '3de8194',
      blockers: ['ComfyUI is not reachable at http://127.0.0.1:8190'],
      next_actions: ['Start ComfyUI Desktop (or scripts/open_comfyui.sh) and retry.'],
    }
    renderPanel({ asrStatus, onPrepareWorkspace: vi.fn(), onRefreshAsr: vi.fn() })
    expect(screen.getByTestId('asr-blockers').textContent).toContain('ComfyUI is not reachable')
    expect(screen.getByRole('button', { name: /Transcribe locally/ }).hasAttribute('disabled')).toBe(true)
  })

  it('shows the failing step and cached audio for a job attached to the episode', () => {
    const job = {
      job_id: 'job-9', source_id: 'fixture-show', source_native_id: 'nip-fixture-episode-1', canonical_url: null,
      title: 'Policy outlook fixture', state: 'failed', step: 'transcribe', detail: 'chunk 3/7',
      error_code: 'transcription_oom', error_message: 'local ASR ran out of GPU memory', audio_bytes: 31457280,
      audio_content_type: 'audio/mpeg', audio_path: '/tmp/source.mp3', audio_url_path: 'job-9/source.mp3',
      audio_duration_seconds: 1500, chunks_total: 7, chunks_completed: 2, transcript_characters: null,
      transcript_preview: null, transcript_path: null, event_id: null, warnings: [], started_at: '2026-11-18T01:00:00Z',
      updated_at: '2026-11-18T01:01:00Z', finished_at: '2026-11-18T01:01:00Z', events: [],
    }
    renderPanel({ jobs: [job], mediaBase: 'http://127.0.0.1:1/media' })
    expect(screen.getByText(/Failed at transcribe/)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('local ASR ran out of GPU memory')
    expect(screen.getByTestId('cached-audio-player').getAttribute('src')).toBe('http://127.0.0.1:1/media/job-9/source.mp3')
  })

  it('offers a retry after the local provider reported unavailable', () => {
    renderPanel({ episodes: [{ ...episode, state: 'transcription_unavailable' }] })
    expect(screen.getByRole('button', { name: /Retry local transcription/ })).toBeTruthy()
    expect(screen.queryByText(/will not upload audio/)).toBeNull()
  })

  it('explains a non-retryable transcription state without implying a remote fallback', () => {
    renderPanel({ episodes: [{ ...episode, state: 'not_eligible' }] })
    expect(screen.getByText(/will not upload audio or substitute a remote ASR service/)).toBeTruthy()
  })

  it('links a transcribed episode to its retained transcript event', () => {
    const onOpenTranscript = vi.fn()
    renderPanel({ episodes: [{ ...episode, state: 'transcribed' }], onOpenTranscript })
    fireEvent.click(screen.getByRole('button', { name: /Open retained transcript/ }))
    expect(onOpenTranscript).toHaveBeenCalledWith({ ...episode, state: 'transcribed' })
  })

  it('selects a discovered episode for the Notebook', () => {
    const onSelectEpisode = vi.fn()
    const selectedKey = 'fixture-show:nip-fixture-episode-1'
    renderPanel({ selectedEpisodeKey: selectedKey, onSelectEpisode })
    expect(screen.getByRole('button', { name: 'Selected' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Selected' }))
    expect(onSelectEpisode).toHaveBeenCalledWith(episode)
  })

  it('sends sort, source and title changes to the server-side query', () => {
    const { props } = renderPanel({ filters: { sort: 'published_desc', sourceId: 'all', title: '' } })
    fireEvent.change(screen.getByLabelText('Sort episodes'), { target: { value: 'title_asc' } })
    expect(props.onFiltersChange).toHaveBeenCalledWith({ sort: 'title_asc', sourceId: 'all', title: '' })
    fireEvent.change(screen.getByLabelText('Filter episodes by source'), { target: { value: 'fixture-show' } })
    expect(props.onFiltersChange).toHaveBeenCalledWith({ sort: 'published_desc', sourceId: 'fixture-show', title: '' })
    fireEvent.change(screen.getByLabelText('Filter episodes by title'), { target: { value: 'policy' } })
    expect(props.onFiltersChange).toHaveBeenCalledWith({ sort: 'published_desc', sourceId: 'all', title: 'policy' })
  })

  it('shows the next-page sentinel and reports the page count', () => {
    renderPanel({ total: 128, hasMore: true })
    expect(screen.getByText(/Showing 1 of 128 episodes/)).toBeTruthy()
    expect(screen.getByText(/Scroll for more episodes/)).toBeTruthy()
  })
})

const graph: NipNarrativeGraph = {
  graph_id: 'graph-1',
  derivation_run_id: 'graph-run-1',
  algorithm_version: 'nip-graph-v1',
  created_at: '2026-11-18T01:00:00Z',
  nodes: [
    { node_id: 'event:event-fixture-1', node_type: 'event', label: 'episode-1', evidence_event_ids: ['event-fixture-1'] },
    { node_id: 'claim:claim-fixture-1', node_type: 'claim', label: 'Policy remains restrictive.', evidence_event_ids: ['event-fixture-1'] },
  ],
  edges: [
    { edge_id: 'edge:claim:1', from_node_id: 'claim:claim-fixture-1', to_node_id: 'event:event-fixture-1', edge_type: 'claim_support', evidence_event_ids: ['event-fixture-1'], confidence_millis: 920, derivation_run_id: 'graph-run-1' },
  ],
}

describe('GraphExplorer', () => {
  it('shows retained origins and links each node and edge back to its event', () => {
    const onOpenEvent = vi.fn()
    render(<GraphExplorer graph={graph} events={[event]} onOpenEvent={onOpenEvent} />)
    fireEvent.click(screen.getByTestId('graph-tab-origins'))
    expect(screen.getByText('Retained origins')).toBeTruthy()
    expect(screen.getByTestId('graph-tab-origins').textContent).toContain('1')
    fireEvent.click(screen.getByRole('button', { name: 'episode-1' }))
    expect(onOpenEvent).toHaveBeenCalledWith('event-fixture-1')
    fireEvent.click(screen.getByTestId('graph-tab-claims'))
    fireEvent.click(screen.getAllByRole('button', { name: /Origin episode-1/ })[0])
    expect(onOpenEvent).toHaveBeenCalledWith('event-fixture-1')
  })

  it('filters graph records only when every search word matches', () => {
    const view = render(<GraphExplorer graph={graph} events={[event]} onOpenEvent={vi.fn()} filter="episode-1 event-fixture-1" />)
    fireEvent.click(screen.getByTestId('graph-tab-origins'))
    expect(screen.getByRole('button', { name: 'episode-1' })).toBeTruthy()
    view.rerender(<GraphExplorer graph={graph} events={[event]} onOpenEvent={vi.fn()} filter="episode-1 missing-word" />)
    expect(screen.getByText('No retained origins match this filter.')).toBeTruthy()
  })
  it('explains the prerequisites when the projection has no origin nodes', () => {
    const onBackToEvents = vi.fn()
    render(<GraphExplorer graph={{ ...graph, nodes: [], edges: [] }} events={[event]} onOpenEvent={vi.fn()} onBackToEvents={onBackToEvents} />)
    expect(screen.getByTestId('graph-empty').textContent).toContain('no origin nodes yet')
    fireEvent.click(screen.getByRole('button', { name: /Open retained events/ }))
    expect(onBackToEvents).toHaveBeenCalled()
  })

  it('renders an interactive map and keeps edge labels quiet until asked', () => {
    render(<GraphExplorer graph={graph} events={[event]} onOpenEvent={vi.fn()} />)
    fireEvent.click(screen.getByTestId('graph-tab-map'))
    expect(screen.getByTestId('narrative-graph')).toBeTruthy()
    const nodeLabels = screen.getByRole('button', { name: 'Node labels' })
    const edgeLabels = screen.getByRole('button', { name: 'Edge labels' })
    const colourByCluster = screen.getByRole('button', { name: 'Colour by cluster' })
    expect(nodeLabels.getAttribute('aria-pressed')).toBe('true')
    expect(edgeLabels.getAttribute('aria-pressed')).toBe('false')
    expect(colourByCluster.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(edgeLabels)
    fireEvent.click(nodeLabels)
    fireEvent.click(colourByCluster)
    expect(edgeLabels.getAttribute('aria-pressed')).toBe('true')
    expect(nodeLabels.getAttribute('aria-pressed')).toBe('false')
    expect(colourByCluster.getAttribute('aria-pressed')).toBe('false')
  })
})

describe('TranscriptDialog', () => {
  it('shows the full transcript in a card and closes on Escape', () => {
    const onClose = vi.fn()
    render(<TranscriptDialog event={event} busy={false} status={null} extractionAvailable={false} onClose={onClose} onExtract={vi.fn()} onOpenInList={vi.fn()} />)
    expect(screen.getByRole('dialog', { name: 'Retained transcript' })).toBeTruthy()
    expect(screen.getByText('Rates remain restrictive until inflation cools.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Extract claims/ })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('offers extraction and a link to the event list only when available', () => {
    const onExtract = vi.fn()
    const onOpenInList = vi.fn()
    render(<TranscriptDialog event={event} busy={false} status="3 claims committed" extractionAvailable onClose={vi.fn()} onExtract={onExtract} onOpenInList={onOpenInList} />)
    fireEvent.click(screen.getByRole('button', { name: 'Extract claims + equity entities' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show in event list' }))
    expect(onExtract).toHaveBeenCalled()
    expect(onOpenInList).toHaveBeenCalled()
    expect(screen.getByText('3 claims committed')).toBeTruthy()
  })
})

const completedJob = {
  job_id: 'job-1', source_id: 'fixture-show', source_native_id: 'episode-1', canonical_url: null,
  title: 'Policy outlook fixture', state: 'transcribed', step: 'transcribed', detail: null,
  error_code: null, error_message: null, audio_bytes: null, audio_content_type: null, audio_path: null,
  audio_url_path: null, audio_duration_seconds: null, chunks_total: null, chunks_completed: 0,
  transcript_characters: 120, transcript_preview: 'Rates remain restrictive…', transcript_path: '/tmp/transcript.txt',
  event_id: 'event-fixture-1', warnings: [], started_at: '2026-11-18T01:00:00Z',
  updated_at: '2026-11-18T01:01:00Z', finished_at: '2026-11-18T01:01:00Z', events: [],
}

function stubWorkspaceApi() {
  narrativeApiMock.health.mockResolvedValue({ schema_version: 10, api_version: '0.1.0' })
  narrativeApiMock.capabilities.mockResolvedValue({ features: { local_audio_transcription: true } })
  narrativeApiMock.searchEvents.mockResolvedValue({ events: [event], next_cursor: null })
  narrativeApiMock.listClaims.mockResolvedValue([])
  narrativeApiMock.listPodcastSubscriptions.mockResolvedValue([])
  narrativeApiMock.listSources.mockResolvedValue([])
  narrativeApiMock.listNarrativeClusters.mockResolvedValue([])
  narrativeApiMock.signalSnapshot.mockResolvedValue(null)
  narrativeApiMock.listEtfMappings.mockResolvedValue([])
  narrativeApiMock.listEditorialCandidates.mockResolvedValue([])
  narrativeApiMock.resourceStatus.mockResolvedValue(null)
  narrativeApiMock.extractionStatus.mockResolvedValue(null)
  narrativeApiMock.listNarrativeGraph.mockResolvedValue(null)
  narrativeApiMock.providerStatus.mockResolvedValue(null)
  narrativeApiMock.asrStatus.mockResolvedValue({ ready: true })
  narrativeApiMock.listMediaArtifacts.mockResolvedValue([])
  narrativeApiMock.listEpisodePage.mockResolvedValue({ episodes: [], total: 0, limit: 50, offset: 0, next_offset: null })
  narrativeApiMock.rebuildNarrativeClusters.mockResolvedValue([])
  narrativeApiMock.rebuildNarrativeGraph.mockResolvedValue(null)
  narrativeApiMock.extractClaimsFromEvent.mockResolvedValue({ extraction_run_id: 'run-test', model: 'gpt-test', claims_count: 0, entity_candidates_count: 0, entity_candidates_require_review: true })
  narrativeApiMock.listNipEntities.mockResolvedValue([])
  narrativeApiMock.listNipEntityMentions.mockResolvedValue([])
  narrativeApiMock.listPodcastTranscriptionJobs.mockResolvedValue([])
  narrativeApiMock.findPodcastEpisodeEvent.mockResolvedValue({ event: null })
}

const availableProvider = {
  configured: true, bridge_state: 'ready' as const, provider_kind: 'remote', provider_id: 'provider-a',
  model: 'gpt-test', reasoning_effort: 'low', provider_api: 'chat', remote: true,
  consent: 'granted' as const, consent_recorded_at: '2026-11-18T01:00:00Z', disclosure: null,
  extraction_state: 'available' as const, warnings: [],
}

describe('claim extraction feedback', () => {
  it('filters the long Event review retained-events list by all words', async () => {
    stubWorkspaceApi()
    narrativeApiMock.searchEvents.mockResolvedValue({ events: [event, { ...event, event_id: 'event-edgar-nvda', source_id: 'edgar', source_native_id: 'nvda-filing', content_text: 'NVDA filing retained.' }], next_cursor: null })
    render(<NarrativeWorkspace />)
    fireEvent.click(screen.getByTestId('event-review-tab-events'))
    const filter = await screen.findByTestId('event-review-filter')
    fireEvent.change(filter, { target: { value: 'edgar nvda' } })
    expect(screen.getByText('nvda-filing')).toBeTruthy()
    expect(screen.queryByText('episode-1')).toBeNull()
  })

  it('reports a provider failure next to the action instead of failing silently', async () => {
    stubWorkspaceApi()
    narrativeApiMock.providerStatus.mockResolvedValue(availableProvider)
    narrativeApiMock.extractClaimsFromEvent.mockRejectedValueOnce(new Error('the provider run did not complete'))
    render(<NarrativeWorkspace />)
    fireEvent.click(screen.getByTestId('event-review-tab-events'))
    await waitFor(() => expect(screen.getByText('episode-1')).toBeTruthy())
    fireEvent.click(screen.getByText('episode-1'))
    const extract = await screen.findByRole('button', { name: 'Extract claims + equity entities' })
    fireEvent.click(extract)
    const alerts = await screen.findAllByRole('alert')
    const alert = alerts.find((node) => node.textContent?.includes('provider run did not complete'))!
    expect(alert.textContent).toContain('the provider run did not complete')
    expect(alert.textContent).toContain('Check that the active provider')
    // The failed run re-reads the provider state instead of leaving the panel
    // claiming extraction is ready.
    await waitFor(() => expect(narrativeApiMock.providerStatus).toHaveBeenCalledTimes(2))
  })

  it('calls the configured provider and reports zero claims and entity candidates', async () => {
    stubWorkspaceApi()
    narrativeApiMock.providerStatus.mockResolvedValue(availableProvider)
    narrativeApiMock.extractClaimsFromEvent.mockResolvedValueOnce({ extraction_run_id: 'run-test', model: 'gpt-test', claims_count: 0, entity_candidates_count: 0, entity_candidates_require_review: true })
    render(<NarrativeWorkspace />)
    fireEvent.click(screen.getByTestId('event-review-tab-events'))
    await waitFor(() => expect(screen.getByText('episode-1')).toBeTruthy())
    fireEvent.click(screen.getByText('episode-1'))
    fireEvent.click(await screen.findByRole('button', { name: 'Extract claims + equity entities' }))
    await waitFor(() => expect(narrativeApiMock.extractClaimsFromEvent).toHaveBeenCalledWith(event.event_id))
    expect((await screen.findAllByText(/0 claims and 0 equity candidates saved from gpt-test/)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/no provider call was made/i)).toBeNull()
  })

  it('shows elapsed time while the provider run is in flight', async () => {
    stubWorkspaceApi()
    narrativeApiMock.providerStatus.mockResolvedValue(availableProvider)
    narrativeApiMock.extractClaimsFromEvent.mockReturnValue(new Promise(() => {}))
    render(<NarrativeWorkspace />)
    fireEvent.click(screen.getByTestId('event-review-tab-events'))
    await waitFor(() => expect(screen.getByText('episode-1')).toBeTruthy())
    fireEvent.click(screen.getByText('episode-1'))
    fireEvent.click(await screen.findByRole('button', { name: 'Extract claims + equity entities' }))
    const waiting = await screen.findByTestId('extraction-waiting')
    expect(waiting.textContent).toContain('host-selected claim provider')
  })

  it('shows a failed extraction inside the transcript dialog as an alert', () => {
    render(<TranscriptDialog event={event} busy={false} status="the provider run did not complete" statusIsError extractionAvailable onClose={vi.fn()} onExtract={vi.fn()} onOpenInList={vi.fn()} />)
    expect(screen.getByRole('alert').textContent).toContain('the provider run did not complete')
  })
})

describe('NarrativeWorkspace derived projections', () => {
  it('resolves a selected discovered episode to its retained transcript for Notebook context', async () => {
    stubWorkspaceApi()
    narrativeApiMock.listPodcastSubscriptions.mockResolvedValue([subscription])
    narrativeApiMock.listEpisodePage.mockResolvedValue({ episodes: [{ ...episode, state: 'transcribed' }], total: 1, limit: 50, offset: 0, next_offset: null })
    narrativeApiMock.findPodcastEpisodeEvent.mockResolvedValue({ event })
    const onNipEpisodeSelection = vi.fn()
    render(<NarrativeWorkspace onNipEpisodeSelection={onNipEpisodeSelection} />)
    fireEvent.click(screen.getByTestId('event-review-tab-episodes'))
    // The workspace mounts a large tree and loads ~15 endpoints plus the episode
    // page before the row appears (~1.5s on this VM, more under parallel load),
    // past the 1000ms default findByRole budget — wait longer instead.
    fireEvent.click(await screen.findByRole('button', { name: 'Use in Notebook' }, { timeout: 5000 }))
    await waitFor(() => expect(onNipEpisodeSelection).toHaveBeenLastCalledWith({ ...episode, state: 'transcribed' }, event, { loading: false, error: null }), { timeout: 5000 })
    expect(narrativeApiMock.findPodcastEpisodeEvent).toHaveBeenCalledWith({ sourceId: episode.source_id, sourceNativeId: episode.source_native_id, canonicalUrl: undefined })
  }, 10000)

  it('rebuilds clusters and the graph after a background transcription commits', async () => {
    stubWorkspaceApi()
    const running = { ...completedJob, state: 'download', step: 'download', transcript_characters: null, event_id: null }
    narrativeApiMock.listPodcastTranscriptionJobs.mockResolvedValueOnce([running]).mockResolvedValue([completedJob])
    render(<NarrativeWorkspace />)
    await waitFor(() => expect(narrativeApiMock.rebuildNarrativeClusters).toHaveBeenCalled(), { timeout: 4000 })
    expect(narrativeApiMock.rebuildNarrativeGraph).toHaveBeenCalled()
    await waitFor(() => expect(screen.getByTestId('derived-refresh').textContent).toContain('Radar, Timeline, Graph and clusters'))
  }, 10000)

  it('uses one shared all-words search in Graph and exposes its record subtabs', async () => {
    stubWorkspaceApi()
    narrativeApiMock.listNarrativeGraph.mockResolvedValue(graph)
    render(<NarrativeWorkspace />)
    fireEvent.click(screen.getByTestId('nav-graph'))
    await screen.findByTestId('graph-tab-summary')
    expect(screen.getAllByTestId('narrative-view-search')).toHaveLength(1)
    fireEvent.change(screen.getByTestId('narrative-view-search'), { target: { value: 'episode-1 event-fixture-1' } })
    fireEvent.click(screen.getByTestId('graph-tab-origins'))
    expect(screen.getByRole('button', { name: 'episode-1' })).toBeTruthy()
    expect(screen.getAllByTestId('narrative-view-search')).toHaveLength(1)
  })

  it('shows Events and accurate entity and Radar count summaries in the navigation', async () => {
    stubWorkspaceApi()
    narrativeApiMock.listNipEntities.mockResolvedValue([{}, {}])
    narrativeApiMock.listNipEntityMentions.mockResolvedValue([{}, {}, {}])
    narrativeApiMock.signalSnapshot.mockResolvedValue({ signals: Array.from({ length: 20 }, (_, index) => ({ signal_id: `signal-${index}` })), as_of: null, current_week_start: null, current_week_end: null } as never)
    render(<NarrativeWorkspace />)

    const events = await screen.findByTestId('nav-overview')
    expect(events).toHaveTextContent('Events')
    expect(events.getAttribute('title')).toContain('Canonical evidence:')
    const entities = await screen.findByTestId('nav-entities')
    await waitFor(() => expect(entities.querySelector('span')).toHaveTextContent('2'))
    expect(entities.getAttribute('title')).toContain('Canonical NIP entities: 2')
    expect(entities.getAttribute('title')).toContain('unresolved mentions: 3')
    const radar = screen.getByTestId('nav-radar')
    expect(radar.getAttribute('title')).toContain('weekly narrative signals: 20')
    expect(screen.getByTestId('nav-sources').getAttribute('title')).toContain('worker profiles:')
    expect(screen.getByTestId('nav-workers-schedules').getAttribute('title')).toContain('Defined workers:')
  })

  it('does not re-derive jobs that finished before the workspace opened', async () => {
    stubWorkspaceApi()
    narrativeApiMock.listPodcastTranscriptionJobs.mockResolvedValue([completedJob])
    render(<NarrativeWorkspace />)
    await waitFor(() => expect(narrativeApiMock.listPodcastTranscriptionJobs).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(narrativeApiMock.rebuildNarrativeClusters).not.toHaveBeenCalled()
    expect(narrativeApiMock.rebuildNarrativeGraph).not.toHaveBeenCalled()
  })
})
