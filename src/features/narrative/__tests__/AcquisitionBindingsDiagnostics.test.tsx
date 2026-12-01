import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AcquisitionBindingsDiagnostics } from '../components/AcquisitionBindingsDiagnostics'
import type { NipAcquisitionSourceBinding, NipSource } from '../types'
import type { ScraperSiteInventory } from '../scraperTypes'

const narrativeApiMock = vi.hoisted(() => ({ listAcquisitionSourceBindings: vi.fn(async () => [] as NipAcquisitionSourceBinding[]), bindAcquisitionSource: vi.fn(async () => ({})), unbindAcquisitionSource: vi.fn(async () => ({})) }))
vi.mock('../api', () => ({ narrativeApi: narrativeApiMock }))

const bindings: NipAcquisitionSourceBinding[] = [
  { worker_site_id: 'bound-profile', worker_kind: 'podcast', worker_locator: 'https://example.test/feed.xml', source_id: 'source-a', state: 'bound', match_basis: 'explicit_review_exact_feed_url_source_kind_rights', detail: 'Reviewer-approved mapping', explicit: true, reviewed_by: 'reviewer@example.test', review_note: 'Verified source rights.' },
  { worker_site_id: 'stale-profile', worker_kind: 'podcast', worker_locator: 'https://stale.test/feed.xml', source_id: null, state: 'unresolved', match_basis: 'explicit_review_stale_evidence', detail: 'Source locator changed', explicit: true, reviewed_by: 'reviewer@example.test', review_note: 'Needs re-review.' },
  { worker_site_id: 'missing-profile', worker_kind: 'podcast', worker_locator: 'https://missing.test/feed.xml', source_id: null, state: 'unresolved', match_basis: 'explicit_review_profile_missing', detail: 'Worker profile no longer exists', explicit: true, reviewed_by: 'reviewer@example.test', review_note: null },
  { worker_site_id: 'ambiguous-profile', worker_kind: 'podcast', worker_locator: 'https://ambiguous.test/feed.xml', source_id: null, state: 'ambiguous', match_basis: 'multiple_exact_sources', detail: 'Multiple compatible NIP sources', explicit: false, reviewed_by: null, review_note: null },
  { worker_site_id: 'unbound-profile', worker_kind: 'podcast', worker_locator: 'https://unbound.test/feed.xml', source_id: null, state: 'unbound', match_basis: 'explicit_review_unbound', detail: 'Explicitly left unbound', explicit: true, reviewed_by: 'reviewer@example.test', review_note: 'Do not acquire yet.' },
]

describe('AcquisitionBindingsDiagnostics', () => {
  it('renders binding state and gates unbinding on explicit reviewer confirmation', async () => {
    narrativeApiMock.listAcquisitionSourceBindings.mockResolvedValue(bindings)
    render(<AcquisitionBindingsDiagnostics />)
    await waitFor(() => expect(screen.getByTestId('acquisition-bindings-table')).toBeTruthy())
    expect(screen.getByTestId('acquisition-binding-state-bound-profile').textContent).toContain('bound')
    expect(screen.getByTestId('acquisition-binding-state-stale-profile').textContent).toContain('stale')
    expect(screen.getByTestId('acquisition-binding-state-missing-profile').textContent).toContain('stale')
    expect(screen.getByTestId('acquisition-binding-state-ambiguous-profile').textContent).toContain('ambiguous')
    expect(screen.getByTestId('acquisition-binding-state-unbound-profile').textContent).toContain('unbound')
    expect(screen.getByTestId('acquisition-binding-row-bound-profile').textContent).toContain('reviewer@example.test')
    expect(screen.getByTestId('acquisition-binding-row-unbound-profile').textContent).toContain('Do not acquire yet.')
    expect(screen.getByTestId('binding-submit').hasAttribute('disabled')).toBe(true)
    const unbindButton = screen.getByTestId('unbind-bound-profile')
    expect(unbindButton.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByTestId('binding-reviewed-by'), { target: { value: 'operator@example.test' } })
    expect(unbindButton.hasAttribute('disabled')).toBe(false)
    fireEvent.click(unbindButton)
    expect(screen.getByText(/Confirm unbinding bound-profile from source-a/i)).toBeTruthy()
    fireEvent.click(screen.getByTestId('confirm-unbind-bound-profile'))
    await waitFor(() => expect(narrativeApiMock.unbindAcquisitionSource).toHaveBeenCalledWith({ workerSiteId: 'bound-profile', reviewedBy: 'operator@example.test', reviewNote: undefined }))
  })

  it('fails closed and does not infer a mapping when the NIP report is unavailable', async () => {
    narrativeApiMock.listAcquisitionSourceBindings.mockRejectedValue(new Error('NIP unavailable'))
    render(<AcquisitionBindingsDiagnostics />)
    const error = await screen.findByTestId('acquisition-bindings-error')
    expect(error.textContent).toContain('NIP unavailable')
    expect(screen.queryByTestId('acquisition-bindings-table')).toBeNull()
  })

  it('binds only after selecting the exact eligible pair and confirming reviewer consent', async () => {
    narrativeApiMock.listAcquisitionSourceBindings.mockResolvedValue([])
    const source: NipSource = { source_id: 'source-a', kind: 'podcast', display_name: 'Example Show', locator: 'https://example.test/feed.xml', rights_status: 'approved', rights_statement: 'Approved access', topics: [], state: 'active', poll_interval_minutes: 30, per_scan_limit: 3, notes: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', event_count: 0, episode_count: 0 }
    const site: ScraperSiteInventory = { site_id: 'profile-a', display_name: 'Example Worker', kind: 'podcast', enabled: true, poll_interval_min: 30, feed_url: 'https://example.test/feed.xml', source_seed_status: 'seeded', schedule_seed_status: 'recorded', credential_status: 'not_required' }
    render(<AcquisitionBindingsDiagnostics sources={[source]} siteInventory={[site]} />)
    fireEvent.change(await screen.findByTestId('binding-worker-select'), { target: { value: site.site_id } })
    fireEvent.change(screen.getByTestId('binding-source-select'), { target: { value: source.source_id } })
    expect(screen.getByTestId('binding-review-summary').textContent).toContain('https://example.test/feed.xml')
    expect(screen.getByTestId('binding-submit').hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByTestId('binding-reviewed-by'), { target: { value: 'reviewer@example.test' } })
    fireEvent.click(screen.getByTestId('binding-confirm'))
    fireEvent.click(screen.getByTestId('binding-submit'))
    await waitFor(() => expect(narrativeApiMock.bindAcquisitionSource).toHaveBeenCalledWith({ workerSiteId: 'profile-a', sourceId: 'source-a', reviewedBy: 'reviewer@example.test', reviewNote: undefined }))
  })

  it('explains why podcast sources are absent from eligible binding choices without weakening eligibility', async () => {
    narrativeApiMock.listAcquisitionSourceBindings.mockResolvedValue([])
    const base: NipSource = { source_id: 'paused-source', kind: 'podcast', display_name: 'Paused Show', locator: 'https://paused.test/feed.xml', rights_status: 'approved', rights_statement: 'Approved access', topics: [], state: 'paused', poll_interval_minutes: 30, per_scan_limit: 3, notes: null, created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z', event_count: 0, episode_count: 0 }
    const unapproved: NipSource = { ...base, source_id: 'rights-source', display_name: 'Rights Pending', state: 'active', rights_status: 'pending' }
    render(<AcquisitionBindingsDiagnostics sources={[base, unapproved]} />)
    const sourceSelect = await screen.findByTestId('binding-source-select') as HTMLSelectElement
    expect(sourceSelect.options[1].textContent).toContain('source is paused')
    expect(sourceSelect.options[1].disabled).toBe(true)
    expect(sourceSelect.options[2].textContent).toContain('rights are pending')
    expect(sourceSelect.options[2].disabled).toBe(true)
    expect(screen.getByTestId('binding-source-eligibility').textContent).toContain('active, approved for rights')
    expect(screen.getByTestId('binding-submit').hasAttribute('disabled')).toBe(true)
  })
})
