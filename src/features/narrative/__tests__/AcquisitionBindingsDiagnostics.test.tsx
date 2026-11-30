import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AcquisitionBindingsDiagnostics } from '../components/AcquisitionBindingsDiagnostics'
import type { NipAcquisitionSourceBinding } from '../types'

const narrativeApiMock = vi.hoisted(() => ({ listAcquisitionSourceBindings: vi.fn(async () => [] as NipAcquisitionSourceBinding[]) }))
vi.mock('../api', () => ({ narrativeApi: narrativeApiMock }))

const bindings: NipAcquisitionSourceBinding[] = [
  { worker_site_id: 'bound-profile', worker_kind: 'podcast', worker_locator: 'https://example.test/feed.xml', source_id: 'source-a', state: 'bound', match_basis: 'explicit_review_exact_feed_url_source_kind_rights', detail: 'Reviewer-approved mapping', explicit: true, reviewed_by: 'reviewer@example.test', review_note: 'Verified source rights.' },
  { worker_site_id: 'stale-profile', worker_kind: 'podcast', worker_locator: 'https://stale.test/feed.xml', source_id: null, state: 'unresolved', match_basis: 'explicit_review_stale_evidence', detail: 'Source locator changed', explicit: true, reviewed_by: 'reviewer@example.test', review_note: 'Needs re-review.' },
  { worker_site_id: 'missing-profile', worker_kind: 'podcast', worker_locator: 'https://missing.test/feed.xml', source_id: null, state: 'unresolved', match_basis: 'explicit_review_profile_missing', detail: 'Worker profile no longer exists', explicit: true, reviewed_by: 'reviewer@example.test', review_note: null },
  { worker_site_id: 'ambiguous-profile', worker_kind: 'podcast', worker_locator: 'https://ambiguous.test/feed.xml', source_id: null, state: 'ambiguous', match_basis: 'multiple_exact_sources', detail: 'Multiple compatible NIP sources', explicit: false, reviewed_by: null, review_note: null },
  { worker_site_id: 'unbound-profile', worker_kind: 'podcast', worker_locator: 'https://unbound.test/feed.xml', source_id: null, state: 'unbound', match_basis: 'explicit_review_unbound', detail: 'Explicitly left unbound', explicit: true, reviewed_by: 'reviewer@example.test', review_note: 'Do not acquire yet.' },
]

describe('AcquisitionBindingsDiagnostics', () => {
  it('renders binding state, stale provenance, and explicit unbound records without write controls', async () => {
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
    expect(screen.queryByRole('button', { name: /bind|unbind|edit/i })).toBeNull()
  })

  it('fails closed and does not infer a mapping when the NIP report is unavailable', async () => {
    narrativeApiMock.listAcquisitionSourceBindings.mockRejectedValue(new Error('NIP unavailable'))
    render(<AcquisitionBindingsDiagnostics />)
    const error = await screen.findByTestId('acquisition-bindings-error')
    expect(error.textContent).toContain('No worker-to-source mapping was inferred')
    expect(screen.queryByTestId('acquisition-bindings-table')).toBeNull()
  })
})
