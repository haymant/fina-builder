import { useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import { narrativeApi } from '../api'
import type { NipAcquisitionSourceBinding, NipSource } from '../types'
import type { ScraperSiteInventory } from '../scraperTypes'

function stateLabel(binding: NipAcquisitionSourceBinding): string {
  if (binding.state === 'unresolved' && binding.match_basis?.includes('stale')) return 'stale · unresolved'
  if (binding.state === 'unresolved' && binding.match_basis?.includes('profile_missing')) return 'stale · profile missing'
  return binding.state
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function sourceEligibilityReason(source: NipSource): string | null {
  if (source.state !== 'active') return `source is ${source.state}`
  if (source.rights_status !== 'approved') return `rights are ${source.rights_status}`
  if (!source.locator) return 'feed locator is missing'
  return null
}

export function AcquisitionBindingsDiagnostics({ sources = [], siteInventory = [] }: { sources?: NipSource[]; siteInventory?: ScraperSiteInventory[] }) {
  const [bindings, setBindings] = useState<NipAcquisitionSourceBinding[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busyProfile, setBusyProfile] = useState<string | null>(null)
  const [workerSiteId, setWorkerSiteId] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [reviewedBy, setReviewedBy] = useState('')
  const [reviewNote, setReviewNote] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [pendingUnbindProfile, setPendingUnbindProfile] = useState<string | null>(null)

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

  useEffect(() => {
    let cancelled = false
    void narrativeApi.listAcquisitionSourceBindings().then((nextBindings) => {
      if (!cancelled) setBindings(nextBindings)
    }).catch((reason: unknown) => {
      if (cancelled) return
      setError(messageOf(reason))
      setBindings(null)
    })
    return () => { cancelled = true }
  }, [])

  const candidateSites = siteInventory.filter((site) => site.kind === 'podcast' && site.enabled)
  const podcastSources = sources.filter((source) => source.kind === 'podcast')
  const candidateSources = podcastSources.filter((source) => sourceEligibilityReason(source) === null)
  const selectedSite = candidateSites.find((site) => site.site_id === workerSiteId)
  const selectedSource = candidateSources.find((source) => source.source_id === sourceId)
  const canReview = Boolean(reviewedBy.trim() && confirmed && selectedSite && selectedSource)

  const bind = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selectedSite || !selectedSource || !canReview) return
    setBusyProfile(selectedSite.site_id)
    setError(null)
    setNotice(null)
    try {
      await narrativeApi.bindAcquisitionSource({ workerSiteId: selectedSite.site_id, sourceId: selectedSource.source_id, reviewedBy: reviewedBy.trim(), reviewNote: reviewNote.trim() || undefined })
      setNotice(`Bound worker profile ${selectedSite.site_id} to NIP source ${selectedSource.source_id}.`)
      setConfirmed(false)
      await refresh()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusyProfile(null)
    }
  }

  const unbind = async (binding: NipAcquisitionSourceBinding) => {
    if (!reviewedBy.trim() || pendingUnbindProfile !== binding.worker_site_id) return
    setBusyProfile(binding.worker_site_id)
    setError(null)
    setNotice(null)
    try {
      await narrativeApi.unbindAcquisitionSource({ workerSiteId: binding.worker_site_id, reviewedBy: reviewedBy.trim(), reviewNote: reviewNote.trim() || undefined })
      setNotice(`Unbound worker profile ${binding.worker_site_id}.`)
      setConfirmed(false)
      setPendingUnbindProfile(null)
      await refresh()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusyProfile(null)
    }
  }

  return (
    <PanelCard
      title="Acquisition worker bindings"
      subtitle="Reviewed NIP mapping · source identity and rights remain owned by NIP"
      collapsible={false}
      bodyClassName="narrative-card-body"
      actions={<Button size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()} data-testid="refresh-acquisition-bindings">{loading ? 'Refreshing…' : 'Refresh'}</Button>}
    >
      <p className="text-[10px] text-muted">A worker profile does not become an NIP source automatically. Bind only after checking the exact feed URL and rights. Stale mappings lose authority and need a fresh review.</p>
      {error ? <p className="mt-2 text-[11px] text-red-600" role="alert" data-testid="acquisition-bindings-error">NIP binding operation failed: {error}</p> : null}
      {notice ? <p className="mt-2 text-[11px] text-muted" role="status">{notice}</p> : null}
      <form className="mt-3 space-y-2 rounded border border-line bg-panel p-3" onSubmit={(event) => void bind(event)} data-testid="acquisition-binding-form">
        <h3 className="text-xs font-semibold text-main">Review a source ↔ worker profile binding</h3>
        <p className="text-[10px] text-muted">Only enabled podcast profiles and active, rights-approved NIP podcast sources are offered. NIP re-validates kind, canonical feed URL, rights and profile state before saving.</p>
        <label className="block text-[10px] text-muted">Worker profile<select className="mt-1 w-full" aria-label="Worker profile" value={workerSiteId} onChange={(event) => setWorkerSiteId(event.target.value)} data-testid="binding-worker-select"><option value="">Select an enabled podcast profile…</option>{candidateSites.map((site) => <option key={site.site_id} value={site.site_id}>{site.display_name} · {site.site_id}</option>)}</select></label>
        <label className="block text-[10px] text-muted">NIP source<select className="mt-1 w-full" aria-label="NIP source" value={sourceId} onChange={(event) => setSourceId(event.target.value)} data-testid="binding-source-select"><option value="">{podcastSources.length ? 'Select an eligible podcast source…' : 'No podcast sources registered'}</option>{podcastSources.map((source) => { const reason = sourceEligibilityReason(source); return <option key={source.source_id} value={source.source_id} disabled={Boolean(reason)}>{source.display_name} · {source.source_id}{reason ? ` — unavailable: ${reason}` : ''}</option> })}</select></label>
        {!candidateSources.length ? <p className="text-[10px] text-muted" data-testid="binding-source-eligibility">{podcastSources.length ? <>Podcast sources are listed but cannot be bound until active, approved for rights, and supplied with a feed locator. Edit or resume the source as needed; NIP intentionally does not infer or override rights.</> : <>No NIP podcast source exists yet. Add one in Sources with its feed URL and rights confirmation, then return here.</>}</p> : null}
        {selectedSite || selectedSource ? <div className="rounded bg-muted/10 p-2 text-[10px] text-main" data-testid="binding-review-summary"><div>Worker feed: <code className="break-all">{selectedSite?.feed_url || 'not selected'}</code></div><div className="mt-1">NIP locator: <code className="break-all">{selectedSource?.locator || 'not selected'}</code></div></div> : null}
        <label className="block text-[10px] text-muted">Reviewed by<input className="mt-1 w-full" aria-label="Reviewed by" autoComplete="name" value={reviewedBy} onChange={(event) => setReviewedBy(event.target.value)} placeholder="Your name or email" data-testid="binding-reviewed-by" /></label>
        <label className="block text-[10px] text-muted">Review note (optional)<input className="mt-1 w-full" aria-label="Review note" value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} placeholder="Why this mapping is correct" data-testid="binding-review-note" /></label>
        <label className="flex items-start gap-2 text-[10px] text-muted"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} data-testid="binding-confirm" /><span>I checked that these are the same source and that NIP has approved rights to acquire it.</span></label>
        <Button type="submit" size="sm" disabled={!canReview || Boolean(busyProfile)} data-testid="binding-submit">{busyProfile === workerSiteId ? 'Saving…' : 'Review and bind'}</Button>
        {!candidateSites.length ? <p className="text-[10px] text-muted" data-testid="binding-no-worker-candidates">No enabled podcast worker profile was reported. Enable a podcast site in the worker YAML, then refresh the inventory.</p> : null}
      </form>
      {bindings?.length ? (
        <div className="mt-2 overflow-x-auto">
          <table className="narrative-table" data-testid="acquisition-bindings-table">
            <thead><tr><th>Worker profile</th><th>Kind</th><th>Canonical locator</th><th>NIP source</th><th>Binding state</th><th>Review provenance</th><th>Details / action</th></tr></thead>
            <tbody>
              {bindings.map((binding) => (
                <tr key={binding.worker_site_id} data-testid={`acquisition-binding-row-${binding.worker_site_id}`}>
                  <td>{binding.worker_site_id}</td>
                  <td>{binding.worker_kind}</td>
                  <td className="max-w-56 break-all">{binding.worker_locator ?? 'No canonical locator'}</td>
                  <td>{binding.source_id ?? '—'}</td>
                  <td><span className="narrative-chip" data-testid={`acquisition-binding-state-${binding.worker_site_id}`}>{stateLabel(binding)}</span>{binding.explicit ? <span className="ml-1 narrative-chip">reviewed</span> : null}</td>
                  <td>{binding.reviewed_by ?? (binding.explicit ? 'reviewer unavailable' : 'derived exact-evidence report')}{binding.review_note ? <span className="block text-[10px] text-muted">{binding.review_note}</span> : null}</td>
                  <td className="max-w-64 whitespace-normal">{binding.detail}{binding.match_basis ? <span className="block text-[10px] text-muted">Basis: {binding.match_basis}</span> : null}{binding.explicit && binding.state !== 'unbound' ? pendingUnbindProfile === binding.worker_site_id ? <span className="mt-1 block"><span className="block text-[10px] text-amber-700">Confirm unbinding {binding.worker_site_id} from {binding.source_id ?? 'its previous source mapping'}; this does not delete the source or edit worker YAML.</span><Button className="mt-1" size="sm" variant="outline" disabled={!reviewedBy.trim() || Boolean(busyProfile)} onClick={() => void unbind(binding)} data-testid={`confirm-unbind-${binding.worker_site_id}`}>{busyProfile === binding.worker_site_id ? 'Saving…' : 'Confirm unbind'}</Button><Button className="ml-1 mt-1" size="sm" variant="ghost" onClick={() => setPendingUnbindProfile(null)}>Cancel</Button></span> : <Button className="mt-1" size="sm" variant="outline" disabled={!reviewedBy.trim() || Boolean(busyProfile)} onClick={() => setPendingUnbindProfile(binding.worker_site_id)} data-testid={`unbind-${binding.worker_site_id}`}>Unbind</Button> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : bindings ? <p className="mt-2 text-[11px] text-muted" data-testid="acquisition-bindings-empty">No worker profiles were reported by NIP.</p> : !error ? <p className="mt-2 text-[11px] text-muted" role="status">Loading the NIP binding report…</p> : null}
    </PanelCard>
  )
}
