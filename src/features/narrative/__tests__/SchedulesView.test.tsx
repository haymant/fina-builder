import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SchedulesView } from '../components/SchedulesView'
import type { ScraperStatus } from '../scraperTypes'
import type { NipPodcastSubscription, NipResourceStatus, NipSource } from '../types'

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
const resource: NipResourceStatus = {
  observed_at: '2026-11-24T16:00:00Z', database_path: '/data/nip.duckdb', database_bytes: 100, event_count: 2, claim_count: 1,
  extraction_run_count: 1, cluster_count: 0, graph_edge_count: 0, scheduler_interval_seconds: 21600, scheduler_state: 'running',
  semantic_index_state: 'disabled', semantic_model: null, warnings: [],
}

function renderView(input: { status?: ScraperStatus | null; sidecarError?: string | null } = {}) {
  return render(<SchedulesView status={input.status === undefined ? status : input.status} sidecarError={input.sidecarError ?? null} resource={resource} subscriptions={subscriptions} sources={sources} />)
}

describe('SchedulesView (NIP authority)', () => {
  it('shows NIP subscription state and its owning source interval', () => {
    renderView()
    const row = screen.getByTestId('nip-subscription-row-nip-show')
    expect(row.textContent).toContain('paused')
    expect(row.textContent).toContain('30 min')
    expect(row.textContent).toContain('FEED_500 · 2 failures')
    expect(screen.getByTestId('nip-scheduler-status').textContent).toContain('running')
  })

  it('shows legacy worker schedule details as a read-only diagnostic only', () => {
    renderView()
    const row = screen.getByTestId('legacy-schedule-row-alpaca-news')
    expect(row.textContent).toContain('every 5 min')
    expect(row.textContent).toContain('finished')
    expect(row.textContent).toContain('new 4')
    expect(screen.getByText(/No create, edit, pause, trigger, or backload operations are exposed/i)).toBeTruthy()
    expect(screen.queryByTestId('schedule-form')).toBeNull()
    expect(screen.queryByTestId('backload-form')).toBeNull()
    expect(screen.queryByRole('button', { name: /run now|pause|backload/i })).toBeNull()
  })

  it('shows compatibility budgets and storage paths without implying NIP event import', () => {
    renderView()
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

  it('handles a legacy status response without schedules or storage metadata', () => {
    const legacyStatus: ScraperStatus = { last_run: null, lake: status.lake, schedules: [], budgets: status.budgets }
    renderView({ status: legacyStatus })
    expect(screen.getByTestId('legacy-schedules-empty').textContent).toContain('No compatibility schedules')
    expect(screen.getByTestId('scraper-storage-unavailable').textContent).toContain('legacy status response')
  })

  it('shows worker unavailability without exposing a worker operation', () => {
    renderView({ status: null, sidecarError: 'connect ECONNREFUSED 127.0.0.1:8798' })
    expect(screen.getByTestId('legacy-schedule-sidecar-error').textContent).toContain('No worker schedule can be edited or triggered')
    expect(screen.getByTestId('scraper-storage-unavailable').textContent).toContain('Unavailable')
    expect(screen.queryByRole('button')).toBeNull()
  })
})
