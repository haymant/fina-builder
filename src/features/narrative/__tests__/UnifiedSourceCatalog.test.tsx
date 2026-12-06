import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setScraperTransport, type ScraperTransport } from '../../../api/scraperTransport'
import { UnifiedSourceCatalog } from '../components/UnifiedSourceCatalog'

const activeProfile = {
  source_id: 'ttu',
  site_kind: 'podcast',
  profile_schema_version: 1,
  revision: 'revision-1',
  enabled: true,
  archived_at: null,
  profile: { id: 'ttu', name: 'Top Traders Unplugged', kind: 'podcast' },
}

afterEach(() => {
  setScraperTransport(null)
  vi.restoreAllMocks()
})

describe('UnifiedSourceCatalog', () => {
  it('archives an inline row through the canonical store and keeps it hidden after reload', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const calls: Array<{ name: string; args?: unknown }> = []
    let archived = false
    const callToolMock = vi.fn(async (name: string, args?: unknown) => {
      calls.push({ name, args })
      if (name === 'list_site_profiles') {
        return {
          status: 'ok',
          data: archived
            ? [{ ...activeProfile, enabled: false, archived_at: '2026-12-06T03:00:00Z' }]
            : [activeProfile],
        }
      }
      if (name === 'archive_canonical_site_profile') {
        archived = true
        return { status: 'ok', data: { ...activeProfile, enabled: false, archived_at: '2026-12-06T03:00:00Z' } }
      }
      throw new Error(`Unexpected scraper tool ${name}`)
    })
    setScraperTransport({ callTool: callToolMock } as unknown as ScraperTransport)

    render(<UnifiedSourceCatalog />)
    expect(await screen.findByTestId('source-row-ttu')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('source-archive'))

    await waitFor(() => expect(screen.queryByTestId('source-row-ttu')).not.toBeInTheDocument())
    expect(calls).toContainEqual({
      name: 'archive_canonical_site_profile',
      args: { source_id: 'ttu', expected_revision: 'revision-1', confirm: true },
    })
    expect(screen.getByText('Archived ttu.')).toBeInTheDocument()
  })
})
