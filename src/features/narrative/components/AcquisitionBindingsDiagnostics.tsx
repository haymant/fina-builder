import { useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import { narrativeApi } from '../api'
import type { NipAcquisitionSourceBinding } from '../types'

function stateLabel(binding: NipAcquisitionSourceBinding): string {
  if (binding.state === 'unresolved' && binding.match_basis?.includes('stale')) return 'stale · unresolved'
  if (binding.state === 'unresolved' && binding.match_basis?.includes('profile_missing')) return 'stale · profile missing'
  return binding.state
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

export function AcquisitionBindingsDiagnostics() {
  const [bindings, setBindings] = useState<NipAcquisitionSourceBinding[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = async () => {
    setLoading(true)
    setError(null)
    try {
      setBindings(await narrativeApi.listAcquisitionSourceBindings())
    } catch (reason) {
      setError(messageOf(reason))
      setBindings(null)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void refresh() }, [])

  return (
    <PanelCard
      title="Acquisition worker bindings"
      subtitle="Read-only NIP report · source identity and reviewed mapping stay in NIP"
      collapsible={false}
      bodyClassName="narrative-card-body"
      actions={<Button size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()} data-testid="refresh-acquisition-bindings">{loading ? 'Refreshing…' : 'Refresh'}</Button>}
    >
      <p className="text-[10px] text-muted">Unresolved and ambiguous profiles are not active sources. Stale reviewed mappings lose authority; this panel never infers a replacement or edits worker YAML/schedules.</p>
      {error ? <p className="mt-2 text-[11px] text-amber-700" role="alert" data-testid="acquisition-bindings-error">NIP binding report unavailable: {error}. No worker-to-source mapping was inferred.</p> : null}
      {bindings?.length ? (
        <div className="mt-2 overflow-x-auto">
          <table className="narrative-table" data-testid="acquisition-bindings-table">
            <thead><tr><th>Worker profile</th><th>Kind</th><th>Canonical locator</th><th>NIP source</th><th>Binding state</th><th>Review provenance</th><th>Details</th></tr></thead>
            <tbody>
              {bindings.map((binding) => (
                <tr key={binding.worker_site_id} data-testid={`acquisition-binding-row-${binding.worker_site_id}`}>
                  <td>{binding.worker_site_id}</td>
                  <td>{binding.worker_kind}</td>
                  <td className="max-w-56 break-all">{binding.worker_locator ?? 'No canonical locator'}</td>
                  <td>{binding.source_id ?? '—'}</td>
                  <td><span className="narrative-chip" data-testid={`acquisition-binding-state-${binding.worker_site_id}`}>{stateLabel(binding)}</span>{binding.explicit ? <span className="ml-1 narrative-chip">reviewed</span> : null}</td>
                  <td>{binding.reviewed_by ?? (binding.explicit ? 'reviewer unavailable' : 'derived exact-evidence report')}{binding.review_note ? <span className="block text-[10px] text-muted">{binding.review_note}</span> : null}</td>
                  <td className="max-w-64 whitespace-normal">{binding.detail}{binding.match_basis ? <span className="block text-[10px] text-muted">Basis: {binding.match_basis}</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : bindings ? <p className="mt-2 text-[11px] text-muted" data-testid="acquisition-bindings-empty">No worker profiles were reported by NIP.</p> : !error ? <p className="mt-2 text-[11px] text-muted" role="status">Loading the NIP binding report…</p> : null}
    </PanelCard>
  )
}
