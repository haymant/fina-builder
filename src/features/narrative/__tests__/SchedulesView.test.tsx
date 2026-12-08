import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SchedulesView } from '../components/SchedulesView'
import type { ScraperStatus } from '../scraperTypes'
import type { NipAcquisitionJob, NipPodcastSubscription, NipResourceStatus, NipSource } from '../types'

const narrativeApiMock = vi.hoisted(() => ({
  listAcquisitionJobs: vi.fn(async () => [] as NipAcquisitionJob[]),
  triggerNipAcquisition: vi.fn(async () => ({ job_id: 'job-manual-1', source_id: 'nip-show', worker_site_id: 'podcast-profile', status: 'queued', poll_tool: 'acquisition_job_status' })),
}))
vi.mock('../api', () => ({ narrativeApi: narrativeApiMock }))

const status: ScraperStatus = {
  last_run: null,
  lake: { items: 120, entities: 9, claims: 40, edges: 60, prices: 0, backtests: 1, max_ingested_at: '2026-11-24T16:00:00Z' },
  schedules: [
    { site_id: 'alpaca-news', poll_interval_min: 5, enabled: true, llm_daily_budget: 15, thesis_daily_budget: 3, last_run: { run_id: 'run-1', started_at: '2026-11-24T15:55:00Z', finished_at: '2026-11-24T15:58:00Z', status: 'finished', summary: { new: 4 }, outputs: null, error: null }, next_run: '2026-11-24T16:03:00Z' },
  ],
  budgets: { date: '2026-11-24', llm_daily_budget: 15, llm_reviews_today: 7, thesis_daily_budget: 3, theses_today: 1 },
  storage: {
    lake_dir: '/data/fina/lake', data_dir: '/data/fina/lake/_nip', config_dir: '/home/user/.config/fina',
    schedules_dir: '/home/user/.config/fina/schedules', state_path: '/home/user/.local/state/fina/state.json',
    output_dir: '/data/fina/output', initialized: true, initialization_status: 'initialized', schema_version: '1',
  },
}
const subscriptions: NipPodcastSubscription[] = [
  { source_id: 'nip-show', feed_url: 'https://example.test/feed.xml', show_name: 'NIP Show', rights_statement: 'fixture rights', rights_confirmed_at: '2026-11-20T00:00:00Z', state: 'paused', last_checked_at: '2026-11-24T10:00:00Z', next_poll_at: '2026-11-24T11:00:00Z', last_error_code: 'FEED_500', consecutive_failures: 2 },
]
const sources: NipSource[] = [
  { source_id: 'nip-show', kind: 'podcast', display_name: 'NIP Show', locator: 'https://example.test/feed.xml', rights_status: 'approved', rights_statement: 'fixture rights', topics: [], state: 'paused', poll_interval_minutes: 30, per_scan_limit: 3, notes: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', event_count: 2, episode_count: 4 },
]
const matchedProfile = { site_id: 'podcast-profile', display_name: 'NIP Show profile', kind: 'podcast', enabled: true, poll_interval_min: 60, feed_url: 'https://example.test/feed.xml/', source_seed_status: 'observed', schedule_seed_status: 'observed', credential_status: 'not_required' }
const resource: NipResourceStatus = {
  observed_at: '2026-11-24T16:00:00Z', database_path: '/data/nip.duckdb', database_bytes: 100, event_count: 2, claim_count: 1,
  extraction_run_count: 1, cluster_count: 0, graph_edge_count: 0, scheduler_interval_seconds: 21600, scheduler_state: 'running',
  semantic_index_state: 'disabled', semantic_model: null, warnings: [],
}

async function renderView(input: { status?: ScraperStatus | null; sidecarError?: string | null; section?: 'all' | 'schedules' | 'diagnostics'; filter?: string } = {}) {
  const rendered = render(<SchedulesView status={input.status === undefined ? status : input.status} sidecarError={input.sidecarError ?? null} resource={resource} subscriptions={subscriptions} sources={sources} section={input.section} filter={input.filter} />)
  if (input.section === 'diagnostics') await screen.findByTestId('legacy-schedule-row-alpaca-news')
  else await screen.findByTestId('acquisition-jobs-empty')
  return rendered
}

beforeEach(() => {
  vi.clearAllMocks()
  narrativeApiMock.listAcquisitionJobs.mockResolvedValue([])
  narrativeApiMock.triggerNipAcquisition.mockResolvedValue({ job_id: 'job-manual-1', source_id: 'nip-show', worker_site_id: 'podcast-profile', status: 'queued', poll_tool: 'acquisition_job_status' })
})

describe('SchedulesView (NIP authority)', () => {
  it('shows NIP subscription state and its owning source interval', async () => {
    await renderView()
    const row = screen.getByTestId('nip-subscription-row-nip-show')
    expect(row.textContent).toContain('paused')
    expect(row.textContent).toContain('30 min')
    expect(row.textContent).toContain('FEED_500 · 2 failures')
    expect(screen.getByTestId('nip-scheduler-status').textContent).toContain('running')
  })

  it('separates NIP schedules from legacy diagnostics and filters each section by all words', async () => {
    const view = await renderView({ section: 'schedules', filter: 'nip show FEED_500' })
    expect(screen.getByTestId('nip-subscription-row-nip-show')).toBeTruthy()
    expect(screen.queryByTestId('legacy-schedule-row-alpaca-news')).toBeNull()
    view.rerender(<SchedulesView status={status} sidecarError={null} resource={resource} subscriptions={subscriptions} sources={sources} section="schedules" filter="missing record" />)
    expect(screen.queryByTestId('nip-subscription-row-nip-show')).toBeNull()
    view.rerender(<SchedulesView status={status} sidecarError={null} resource={resource} subscriptions={subscriptions} sources={sources} section="diagnostics" filter="alpaca new" />)
    expect(screen.getByTestId('legacy-schedule-row-alpaca-news')).toBeTruthy()
    expect(screen.queryByTestId('nip-subscription-row-nip-show')).toBeNull()
  })

  it('shows legacy worker schedule details as a read-only diagnostic only', async () => {
    await renderView()
    const row = screen.getByTestId('legacy-schedule-row-alpaca-news')
    expect(row.textContent).toContain('every 5 min')
    expect(row.textContent).toContain('finished')
    expect(row.textContent).toContain('new 4')
    expect(screen.getByText(/Legacy worker schedule CRUD, trigger and backload operations remain unavailable/i)).toBeTruthy()
    expect(screen.queryByTestId('schedule-form')).toBeNull()
    expect(screen.queryByTestId('backload-form')).toBeNull()
    expect((screen.getByTestId('acquisition-run-now-nip-show') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: /pause|backload/i })).toBeNull()
  })

  it('shows compatibility budgets and storage paths without implying NIP event import', async () => {
    await renderView()
    expect(screen.getByTestId('budget-llm').textContent).toContain('7/15')
    expect(screen.getByTestId('budget-thesis').textContent).toContain('1/3')
    expect(screen.getByTestId('scraper-storage-lake-dir').textContent).toBe('/data/fina/lake')
    expect(screen.getByTestId('scraper-storage-nip-path').textContent).toBe('/data/fina/lake/_nip')
    const storage = screen.getByTestId('scraper-storage-details')
    expect(storage.textContent).toContain('/home/user/.config/fina')
    expect(storage.textContent).toContain('/home/user/.config/fina/schedules')
    expect(storage.textContent).toContain('/home/user/.local/state/fina/state.json')
    expect(storage.textContent).toContain('/data/fina/output')
    expect(screen.getByTestId('scraper-storage-initialized').textContent).toBe('initialized · schema v1')
    expect(screen.getByText(/Legacy lake Parquet is not imported as NIP DuckDB event rows/i)).toBeTruthy()
  })

  it('handles a legacy status response without schedules or storage metadata', async () => {
    const legacyStatus: ScraperStatus = { last_run: null, lake: status.lake, schedules: [], budgets: status.budgets }
    await renderView({ status: legacyStatus })
    expect(screen.getByTestId('legacy-schedules-empty').textContent).toContain('No compatibility schedules')
    expect(screen.getByTestId('scraper-storage-unavailable').textContent).toContain('legacy status response')
  })

  it('shows worker unavailability without exposing a worker operation', async () => {
    await renderView({ status: null, sidecarError: 'connect ECONNREFUSED 127.0.0.1:8798' })
    expect(screen.getByTestId('legacy-schedule-sidecar-error').textContent).toContain('No worker schedule can be edited or triggered')
    expect(screen.getByTestId('scraper-storage-unavailable').textContent).toContain('Unavailable')
    expect((screen.getByTestId('acquisition-run-now-nip-show') as HTMLButtonElement).disabled).toBe(true)
  })

  it('runs a uniquely profile-matched eligible source without a reviewed binding and displays the job', async () => {
    const eligibleSource: NipSource = { ...sources[0], state: 'active', rights_status: 'approved' }
    const job: NipAcquisitionJob = { job_id: 'job-manual-1', source_id: eligibleSource.source_id, worker_site_id: matchedProfile.site_id, trigger_origin: 'manual', state: 'running', requested_since: null, requested_as_of: '2026-11-24T16:00:00Z', max_items: 3, worker_run_id: null, started_at: '2026-11-24T16:00:00Z', completed_at: null, accepted_items: 0, rejected_items: 0, item_outcomes: [], diagnostics: [] }
    narrativeApiMock.listAcquisitionJobs.mockResolvedValueOnce([]).mockResolvedValue([job])
    render(<SchedulesView status={{ ...status, site_inventory: [matchedProfile] }} sidecarError={null} resource={resource} subscriptions={subscriptions} sources={[eligibleSource]} />)
    const runButton = await screen.findByTestId('acquisition-run-now-nip-show')
    expect(runButton.textContent).toBe('Run now')
    fireEvent.click(runButton)
    await waitFor(() => expect(narrativeApiMock.triggerNipAcquisition).toHaveBeenCalledWith('nip-show'))
    expect((await screen.findByTestId('acquisition-job-job-manual-1')).textContent).toContain('running')
    expect(screen.getByTestId('acquisition-run-notice').textContent).toContain('Submitted NIP acquisition job')
  })

  it('disables Run now when no enabled podcast profile matches the source feed', async () => {
    const newSource: NipSource = { ...sources[0], source_id: 'new-source', display_name: 'New source', state: 'active', rights_status: 'approved', event_count: 0, episode_count: 0 }
    render(<SchedulesView status={status} sidecarError={null} resource={resource} subscriptions={[]} sources={[newSource]} />)
    const button = await screen.findByTestId('acquisition-run-now-new-source') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.getByTestId('acquisition-run-reason-new-source').textContent).toContain('No unique enabled podcast profile')
  })

  it('disables acquisition for ambiguous profile matches and preserves source-state and rights gates', async () => {
    const activeSource: NipSource = { ...sources[0], state: 'active', rights_status: 'approved' }
    const duplicateProfile = { ...matchedProfile, site_id: 'second-podcast-profile' }
    const { unmount } = render(<SchedulesView status={{ ...status, site_inventory: [matchedProfile, duplicateProfile] }} sidecarError={null} resource={resource} subscriptions={[]} sources={[activeSource]} />)
    const ambiguousButton = await screen.findByTestId('acquisition-run-now-nip-show') as HTMLButtonElement
    expect(ambiguousButton.disabled).toBe(true)
    expect(screen.getByTestId('acquisition-run-reason-nip-show').textContent).toContain('No unique enabled podcast profile')
    unmount()

    const pausedSource: NipSource = { ...activeSource, source_id: 'paused-source', state: 'paused' }
    const rightsPendingSource: NipSource = { ...activeSource, source_id: 'rights-pending-source', rights_status: 'pending' }
    render(<SchedulesView status={{ ...status, site_inventory: [matchedProfile] }} sidecarError={null} resource={resource} subscriptions={[]} sources={[pausedSource, rightsPendingSource]} />)
    expect((await screen.findByTestId('acquisition-run-now-paused-source') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('acquisition-run-reason-paused-source').textContent).toContain('Source is paused')
    expect((screen.getByTestId('acquisition-run-now-rights-pending-source') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('acquisition-run-reason-rights-pending-source').textContent).toContain('Rights are pending')
  })

  it('hides removed subscriptions from the polling table unless the archive is opened', async () => {
    const removedSubscription: NipPodcastSubscription = { ...subscriptions[0], state: 'removed' }
    const removedSource: NipSource = { ...sources[0], state: 'removed' }
    render(<SchedulesView status={status} sidecarError={null} resource={resource} subscriptions={[removedSubscription]} sources={[removedSource]} />)
    await screen.findByTestId('acquisition-jobs-empty')
    expect(screen.queryByTestId('nip-subscription-row-nip-show')).toBeNull()
    expect(screen.getByTestId('toggle-removed-subscriptions').textContent).toBe('Show removed subscriptions')
    fireEvent.click(screen.getByTestId('toggle-removed-subscriptions'))
    expect(screen.getByTestId('nip-subscription-row-nip-show').textContent).toContain('removed')
  })
})
