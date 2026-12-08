import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setScraperTransport, type ScraperTransport } from '../../../api/scraperTransport'
import { UnifiedWorkersView } from '../components/UnifiedWorkersView'
import type { ScraperSiteInventory } from '../scraperTypes'

const partialInventory: ScraperSiteInventory[] = [{
  site_id: 'alpaca-bars',
  display_name: 'Alpaca Bars',
  kind: 'bars',
  enabled: true,
  poll_interval_min: 60,
  feed_url: null,
  source_seed_status: 'not_reported',
  schedule_seed_status: 'not_reported',
  credential_status: 'not_reported',
}]

afterEach(() => {
  setScraperTransport(null)
  vi.unstubAllGlobals()
})

describe('UnifiedWorkersView', () => {
  it('adds bundled YAML profiles to partial inventory and creates a worker from TTU', async () => {
    let createdWorker: Record<string, unknown> | null = null
    const calls: Array<{ name: string; args?: unknown }> = []
    const onWorkerCountChange = vi.fn()
    const callToolMock = vi.fn(async (name: string, args?: unknown) => {
      calls.push({ name, args })
      if (name === 'list_site_profiles') return { status: 'ok', data: [], count: 0 }
      if (name === 'create_site_profile') return { status: 'created', data: { source_id: 'toptradersunplugged' } }
      if (name === 'save_site_profile') return { status: 'ok', data: { source_id: 'toptradersunplugged' } }
      if (name === 'jobs__list') return { data: { items: [], next_cursor: null }, meta: {} }
      if (name === 'workers__list') return { data: { items: createdWorker ? [createdWorker] : [], next_cursor: null }, meta: {} }
      if (name === 'workers__create') {
        const worker = (args as { worker: Record<string, unknown> }).worker
        createdWorker = { ...worker, revision: 'revision-1', archived_at: null }
        return { data: createdWorker, meta: {} }
      }
      throw new Error(`Unexpected scraper tool ${name}`)
    })
    setScraperTransport({ callTool: callToolMock } as unknown as ScraperTransport)

    render(<UnifiedWorkersView onOpenEvent={vi.fn()} siteInventory={partialInventory} onWorkerCountChange={onWorkerCountChange} />)
    fireEvent.click(screen.getByTestId('worker-create'))
    expect(await screen.findByTestId('worker-source-toptradersunplugged')).toBeInTheDocument()
    expect(screen.getByTestId('worker-source-alpaca-bars')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Worker ID'), { target: { value: 'ttu-worker' } })
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'TTU Worker' } })
    fireEvent.click(screen.getByTestId('worker-source-toptradersunplugged'))
    expect(screen.getByText(/no separate rights-approval step is required/)).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Create worker' })[1])

    await waitFor(() => expect(screen.queryByTestId('worker-form')).not.toBeInTheDocument())
    expect(await screen.findByTestId('worker-row-ttu-worker')).toBeInTheDocument()
    await waitFor(() => expect(onWorkerCountChange).toHaveBeenLastCalledWith(1))
    const createCall = calls.find(({ name }) => name === 'workers__create')
    expect(createCall).toBeDefined()
    expect((createCall?.args as { worker: { source_ids: string[] } }).worker.source_ids).toEqual(['toptradersunplugged'])
    const profileCall = calls.find(({ name }) => name === 'create_site_profile')
    expect(profileCall).toBeDefined()
    expect(JSON.parse((profileCall?.args as { profile_json: string }).profile_json)).toMatchObject({ id: 'toptradersunplugged', kind: 'podcast' })
    expect(calls.findIndex(({ name }) => name === 'create_site_profile')).toBeLessThan(calls.findIndex(({ name }) => name === 'workers__create'))
  })

  it('attaches a bundled template to an existing NIP source when canonical source creation conflicts', async () => {
    const calls: Array<{ name: string; args?: unknown }> = []
    let createdWorker: Record<string, unknown> | null = null
    const callToolMock = vi.fn(async (name: string, args?: unknown) => {
      calls.push({ name, args })
      if (name === 'list_site_profiles') return { status: 'ok', data: [], count: 0 }
      if (name === 'create_site_profile') throw new Error('canonical source/profile create failed: unified site profile revision conflict')
      if (name === 'save_site_profile') return { status: 'ok', data: { source_id: 'toptradersunplugged' } }
      if (name === 'jobs__list') return { data: { items: [], next_cursor: null }, meta: {} }
      if (name === 'workers__list') return { data: { items: createdWorker ? [createdWorker] : [], next_cursor: null }, meta: {} }
      if (name === 'workers__create') {
        const worker = (args as { worker: Record<string, unknown> }).worker
        createdWorker = { ...worker, revision: 'revision-1', archived_at: null }
        return { data: createdWorker, meta: {} }
      }
      throw new Error(`Unexpected scraper tool ${name}`)
    })
    setScraperTransport({ callTool: callToolMock } as unknown as ScraperTransport)

    render(<UnifiedWorkersView onOpenEvent={vi.fn()} siteInventory={partialInventory} />)
    fireEvent.click(screen.getByTestId('worker-create'))
    fireEvent.change(await screen.findByLabelText('Worker ID'), { target: { value: 'ttu-worker' } })
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'TTU Worker' } })
    fireEvent.click(screen.getByTestId('worker-source-toptradersunplugged'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Create worker' })[1])

    await waitFor(() => expect(screen.queryByTestId('worker-form')).not.toBeInTheDocument())
    expect(calls.findIndex(({ name }) => name === 'save_site_profile')).toBeLessThan(calls.findIndex(({ name }) => name === 'workers__create'))
    expect((calls.find(({ name }) => name === 'save_site_profile')?.args as Record<string, unknown>)).not.toHaveProperty('expected_revision')
  })

  it('filters worker records when every shared-search word matches', async () => {
    const worker = {
      worker_id: 'sec-edgar-worker', display_name: 'SEC filings worker', enabled: true,
      schedule: { kind: 'manual' as const, timezone: 'UTC', interval_minutes: null, cron_expression: null },
      source_ids: ['sec-edgar'], max_items_per_source: 10, per_source_overrides: {}, revision: 'rev-1', archived_at: null,
    }
    const callToolMock = vi.fn(async (name: string) => {
      if (name === 'list_site_profiles') return { status: 'ok', data: [], count: 0 }
      if (name === 'jobs__list') return { data: { items: [], next_cursor: null }, meta: {} }
      if (name === 'workers__list') return { data: { items: [worker], next_cursor: null }, meta: {} }
      throw new Error(`Unexpected scraper tool ${name}`)
    })
    setScraperTransport({ callTool: callToolMock } as unknown as ScraperTransport)
    const view = render(<UnifiedWorkersView onOpenEvent={vi.fn()} siteInventory={partialInventory} filter="sec filings" />)
    expect(await screen.findByTestId('worker-row-sec-edgar-worker')).toBeInTheDocument()
    view.rerender(<UnifiedWorkersView onOpenEvent={vi.fn()} siteInventory={partialInventory} filter="sec missing" />)
    await waitFor(() => expect(screen.queryByTestId('worker-row-sec-edgar-worker')).not.toBeInTheDocument())
    expect(screen.getByTestId('workers-empty').textContent).toContain('No workers match this search')
  })

  it('keeps the form open and explains how to start the backend when create cannot reach it', async () => {
    const callToolMock = vi.fn(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8794') })
    setScraperTransport({ callTool: callToolMock } as unknown as ScraperTransport)

    render(<UnifiedWorkersView onOpenEvent={vi.fn()} siteInventory={partialInventory} />)
    fireEvent.click(screen.getByTestId('worker-create'))
    fireEvent.change(screen.getByLabelText('Worker ID'), { target: { value: 'ttu-worker' } })
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'TTU Worker' } })
    fireEvent.click(await screen.findByTestId('worker-source-toptradersunplugged'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Create worker' })[1])

    expect(await screen.findByText(/npm run dev:http/)).toBeInTheDocument()
    expect(screen.getByTestId('worker-form')).toBeInTheDocument()
  })
})
