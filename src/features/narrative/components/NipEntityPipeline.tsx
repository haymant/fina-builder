import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { PanelCard } from '../../shared/components/PanelCard'
import { narrativeApi } from '../api'
import type { NipCanonicalEntity, NipEntityMention, NipFeatureSnapshot } from '../types'

const entityKinds = ['company', 'security', 'person', 'product', 'theme', 'index', 'other']
type PipelineSection = 'all' | 'mentions' | 'snapshots' | 'hidden'

export function NipEntityPipeline({ onCountsChange, section = 'all' }: { onCountsChange?: (counts: { canonicalEntities: number; unresolvedMentions: number }) => void; section?: PipelineSection }) {
  const [mentions, setMentions] = useState<NipEntityMention[]>([])
  const [entities, setEntities] = useState<NipCanonicalEntity[]>([])
  const [selectedEntity, setSelectedEntity] = useState('')
  const [snapshots, setSnapshots] = useState<NipFeatureSnapshot[]>([])
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [reviewer, setReviewer] = useState('local-user')
  const [reason, setReason] = useState('Reviewed against the cited event evidence.')
  const [targetByMention, setTargetByMention] = useState<Record<string, string>>({})
  const [nameByMention, setNameByMention] = useState<Record<string, string>>({})
  const [kindByMention, setKindByMention] = useState<Record<string, string>>({})

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [nextMentions, nextEntities] = await Promise.all([
        narrativeApi.listNipEntityMentions({ unresolvedOnly: true, limit: 100 }),
        narrativeApi.listNipEntities(100),
      ])
      setMentions(nextMentions)
      setEntities(nextEntities)
      onCountsChange?.({ canonicalEntities: nextEntities.length, unresolvedMentions: nextMentions.length })
      setSelectedEntity((current) => current || nextEntities[0]?.entity_id || '')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [onCountsChange])

  useEffect(() => { void reload() }, [reload])

  const review = async (mention: NipEntityMention, decisionKind: 'resolve' | 'reject') => {
    if (!reviewer.trim() || !reason.trim()) {
      setError('Reviewer and decision reason are required.')
      return
    }
    const target = targetByMention[mention.mention_id] ?? '__new__'
    if (decisionKind === 'resolve' && target === '__new__' && !(nameByMention[mention.mention_id] ?? mention.surface_form).trim()) {
      setError('Enter a display name for a new canonical entity.')
      return
    }
    setBusyId(mention.mention_id)
    setError('')
    setMessage('')
    try {
      const createdEntity = await narrativeApi.reviewNipEntityMention({
        mentionId: mention.mention_id,
        decisionKind,
        reviewer: reviewer.trim(),
        reason: reason.trim(),
        ...(decisionKind === 'resolve' && target !== '__new__'
          ? { entityId: target }
          : decisionKind === 'resolve'
            ? { entityKind: kindByMention[mention.mention_id] ?? 'company', displayName: (nameByMention[mention.mention_id] ?? mention.surface_form).trim() }
            : {}),
      })
      setMessage(decisionKind === 'resolve' ? `Resolved “${mention.surface_form}”.` : `Rejected mention “${mention.surface_form}”.`)
      await reload()
      if (decisionKind === 'resolve') setSelectedEntity((target !== '__new__' ? target : createdEntity?.entity_id) || selectedEntity)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyId(null)
    }
  }

  const loadSnapshots = useCallback(async (entityId: string) => {
    if (!entityId) { setSnapshots([]); return }
    try {
      setSnapshots(await narrativeApi.listNipFeatureSnapshots(entityId, 20))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])
  useEffect(() => { void loadSnapshots(selectedEntity) }, [selectedEntity, loadSnapshots])

  const computeSnapshot = async () => {
    if (!selectedEntity) return
    const end = new Date()
    const start = new Date(end.getTime() - 24 * 60 * 60 * 1000)
    setError('')
    setMessage('')
    try {
      const snapshot = await narrativeApi.computeNipFeatureSnapshot({
        entityId: selectedEntity,
        windowStart: start.toISOString(),
        windowEnd: end.toISOString(),
        asOf: end.toISOString(),
      })
      setSnapshots((current) => [snapshot, ...current.filter((item) => item.feature_run_id !== snapshot.feature_run_id)])
      setMessage(`Computed NIP snapshot ${snapshot.feature_run_id} (${snapshot.claim_count} accepted claims, ${snapshot.source_count} sources).`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  if (section === 'hidden') return null

  return <div className="space-y-3" data-testid="nip-entity-pipeline">
    {section !== 'snapshots' ? <PanelCard title="Canonical NIP entity mentions" subtitle="Worker and LLM candidates → human resolution → NIP feature snapshots" collapsible={false} bodyClassName="narrative-card-body" actions={<Button size="sm" variant="outline" onClick={() => void reload()} disabled={loading}>{loading ? 'Loading…' : 'Refresh candidates'}</Button>}>
      <p className="mb-3 text-[10px] text-muted">Yahoo RSS acquisition alone does not create canonical entities. The combined claims + entities extraction adds evidence-linked company/security candidates to this review queue. Model ticker/name hints are suggestions only, never symbol mappings; inspect the quoted retained event before resolving or rejecting.</p>
      <div className="mb-3 grid gap-2 sm:grid-cols-2">
        <label className="text-[10px]">Reviewer<input className="narrative-input mt-1 w-full" value={reviewer} onChange={(event) => setReviewer(event.target.value)} /></label>
        <label className="text-[10px]">Decision reason<input className="narrative-input mt-1 w-full" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      </div>
      {error ? <p className="mb-2 text-xs text-amber-700" role="alert">{error}</p> : null}
      {message ? <p className="mb-2 text-xs text-muted" role="status">{message}</p> : null}
      {mentions.length ? <div className="space-y-2">{mentions.map((mention) => {
        const target = targetByMention[mention.mention_id] ?? '__new__'
        return <article key={mention.mention_id} className="evidence-card" data-testid={`nip-mention-${mention.mention_id}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs text-main">{mention.surface_form}</strong><span className="narrative-chip">{mention.producer_entity_type} · {mention.resolution_status}</span></div>
          {mention.model_provenance ? <p className="mt-1 text-[10px] text-muted">Model {mention.model_provenance.model} · {mention.model_provenance.provider_kind} · confidence {(mention.model_provenance.confidence_millis / 10).toFixed(1)}% · prompt {mention.model_provenance.prompt_version}</p> : null}
          <p className="mt-1 text-[10px] text-muted">Source {mention.source_id} · event {mention.event_id} · hint {mention.canonical_id_hint}{mention.ticker_hint ? ` · ticker hint ${mention.ticker_hint}` : ''}</p>
          {mention.evidence.map((item, index) => <blockquote key={`${item.payload_hash}-${index}`} className="mt-1 border-l-2 pl-2 text-[10px] text-main">“{item.quote}”</blockquote>)}
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            <label className="text-[10px]">Resolution<select className="narrative-input mt-1 w-full" value={target} onChange={(event) => setTargetByMention((current) => ({ ...current, [mention.mention_id]: event.target.value }))}><option value="__new__">Create new canonical entity…</option>{entities.map((entity) => <option key={entity.entity_id} value={entity.entity_id}>{entity.display_name} · {entity.entity_id}</option>)}</select></label>
            {target === '__new__' ? <>
              <label className="text-[10px]">Display name<input className="narrative-input mt-1 w-full" value={nameByMention[mention.mention_id] ?? mention.surface_form} onChange={(event) => setNameByMention((current) => ({ ...current, [mention.mention_id]: event.target.value }))} /></label>
              <label className="text-[10px]">Entity kind<select className="narrative-input mt-1 w-full" value={kindByMention[mention.mention_id] ?? 'company'} onChange={(event) => setKindByMention((current) => ({ ...current, [mention.mention_id]: event.target.value }))}>{entityKinds.map((kind) => <option key={kind}>{kind}</option>)}</select></label>
            </> : null}
          </div>
          <div className="mt-2 flex gap-2"><Button size="sm" disabled={busyId === mention.mention_id} onClick={() => void review(mention, 'resolve')}>{busyId === mention.mention_id ? 'Saving…' : 'Resolve mention'}</Button><Button size="sm" variant="outline" disabled={busyId === mention.mention_id} onClick={() => void review(mention, 'reject')}>Reject mention</Button></div>
        </article>
      })}</div> : <p className="text-[10px] text-muted">{loading ? 'Loading canonical mentions…' : 'No unresolved NIP mentions were returned. Either all imported mentions are already resolved, or the RSS article produced none. Tier-0 is gazetteer-based: it only emits a candidate when a configured company/entity name or ticker appears in the acquired text; an event can be retained without any entity mention.'}</p>}
    </PanelCard> : null}

    {section !== 'mentions' ? <>
    <PanelCard title="NIP feature snapshots" subtitle="Canonical point-in-time entity features · separate from the fina-scraper per-symbol feature vector" collapsible={false} bodyClassName="narrative-card-body" data-testid="nip-feature-snapshots-card">
      <div className="flex flex-wrap items-end gap-2"><label className="min-w-64 flex-1 text-[10px]">Resolved canonical entity<select className="narrative-input mt-1 w-full" value={selectedEntity} onChange={(event) => setSelectedEntity(event.target.value)}><option value="">Select an entity</option>{entities.map((entity) => <option key={entity.entity_id} value={entity.entity_id}>{entity.display_name} · {entity.entity_id}</option>)}</select></label><Button size="sm" disabled={!selectedEntity} onClick={() => void computeSnapshot()}>Compute 24h snapshot</Button></div>
      <p className="mt-2 text-[10px] text-muted">Snapshots include only NIP-accepted claims linked through an accepted entity resolution as of the snapshot time; an empty/insufficient snapshot is expected until those reviews exist.</p>
      {snapshots.length ? <div className="mt-2 space-y-2">{snapshots.map((snapshot) => <article className="evidence-card" key={snapshot.feature_run_id} data-testid={`nip-snapshot-${snapshot.feature_run_id}`}><p className="text-xs font-semibold">{snapshot.feature_run_id} · {snapshot.claim_count} claims · {snapshot.source_count} sources</p><p className="mt-1 text-[10px] text-muted">Window {snapshot.window_start} → {snapshot.window_end} · as_of {snapshot.as_of} · input hash {snapshot.input_hash}</p><ul className="mt-1 grid gap-1 sm:grid-cols-2">{snapshot.features.map((feature) => <li key={`${feature.feature_key}-${feature.definition_version}`} className="text-[10px]">{feature.feature_key}: {feature.value_numeric ?? '—'} ({feature.availability}, n={feature.sample_count})</li>)}</ul></article>)}</div> : <p className="mt-2 text-[10px] text-muted">No snapshots for this entity yet.</p>}
    </PanelCard>

    <PanelCard title="R&amp;D handoff status" subtitle="No automatic NIP → R&amp;D ingestion is currently wired" collapsible defaultCollapsed bodyClassName="narrative-card-body">
      <p className="text-[11px] text-main">The existing fina-scraper export writes NIP-owned staging Parquet and a lineage manifest; its MCP contract explicitly does not write the TAC lake. The current R&amp;D frontend/API exposes no NIP import operation, so computing a snapshot here does not make it selectable in R&amp;D experiments.</p>
      <p className="mt-2 text-[10px] text-muted">A safe bridge still needs an agreed R&amp;D feature schema and ingestion contract, point-in-time trading-calendar inputs, and an explicit import/provenance path. Until then, these snapshots remain NIP-native.</p>
    </PanelCard>
    </> : null}
  </div>
}
