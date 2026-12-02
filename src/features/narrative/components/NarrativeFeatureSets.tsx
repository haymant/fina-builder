import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { scraperApi } from '../scraperApi'

const families = ['entities', 'sentiment', 'radar', 'timeline', 'graph', 'claims', 'hypotheses', 'engineered_features']
type SetRow = { feature_set_id: string; display_name: string; description?: string | null; version: number; revision_hash: string; feature_keys: string[] }
type Build = { results?: Array<{ family: string; state: string }> } | null

export function NarrativeFeatureSets() {
  const [sets, setSets] = useState<SetRow[]>([])
  const [build, setBuild] = useState<Build>(null)
  const [name, setName] = useState('')
  const [selection, setSelection] = useState<string[]>([])
  const [editing, setEditing] = useState<SetRow | null>(null)
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const ready = (build?.results ?? []).filter((row) => ['ready', 'succeeded', 'completed'].includes(row.state)).map((row) => row.family).filter((key) => families.includes(key))
  const reload = useCallback(async () => {
    try {
      const [rows, latest] = await Promise.all([scraperApi.listNarrativeFeatureSets(), scraperApi.latestNarrativeFeatures()])
      setSets(rows)
      setBuild(latest)
      setMessage('')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }, [])
  useEffect(() => { void reload() }, [reload])
  const startCreate = () => { setEditing(null); setName(''); setSelection([]); setCreating(true) }
  const edit = (row: SetRow) => { setEditing(row); setName(row.display_name); setSelection(row.feature_keys); setCreating(true) }
  const save = async () => {
    setBusy(true); setMessage('')
    try {
      const saved = await scraperApi.saveNarrativeFeatureSet({
        featureSetId: editing?.feature_set_id ?? `feature-set-${crypto.randomUUID()}`,
        displayName: name,
        description: editing?.description ?? 'Canonical, event-linked narrative feature families.',
        featureKeys: selection,
        expectedRevision: editing?.revision_hash,
      })
      setCreating(false)
      setMessage(`Saved revision ${saved.version}.`)
      await reload()
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <section className="space-y-3" data-testid="narrative-feature-sets">
    <header className="flex items-start justify-between gap-3"><div><h2 className="text-sm font-semibold text-main">Narrative feature sets</h2><p className="text-[10px] text-muted">Reusable, versioned collections of persisted feature definitions. All members remain in the canonical DuckDB.</p></div><Button size="sm" data-testid="feature-set-create" onClick={startCreate}>Create feature set</Button></header>
    {message ? <p role="status" className="text-xs text-muted">{message}</p> : null}
    {creating ? <section className="evidence-card space-y-3" data-testid="feature-set-form">
      <label className="block text-xs">Name<input className="narrative-input mt-1 w-full" data-testid="feature-set-name" value={name} onChange={(event) => setName(event.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" data-testid="feature-set-select-all-ready" disabled={!ready.length} onClick={() => setSelection(ready)}>Select all ready</Button><span className="self-center text-[10px] text-muted">{selection.length} selected from the latest persisted feature build.</span></div>
      <fieldset className="grid gap-2 sm:grid-cols-2">{families.map((family) => <label key={family} className="flex items-center gap-2 text-xs"><input type="checkbox" checked={selection.includes(family)} onChange={(event) => setSelection((current) => event.target.checked ? [...current, family] : current.filter((key) => key !== family))} />{family.replaceAll('_', ' ')}</label>)}</fieldset>
      <div className="flex gap-2"><Button size="sm" data-testid="feature-set-save" disabled={busy || !name.trim() || !selection.length} onClick={() => void save()}>{busy ? 'Saving…' : editing ? 'Save revision' : 'Save feature set'}</Button><Button size="sm" variant="outline" onClick={() => setCreating(false)}>Cancel</Button></div>
    </section> : null}
    <section className="evidence-card" data-testid="feature-set-latest"><h3 className="text-xs font-semibold">Latest feature set</h3>{sets.length ? <div className="mt-2 space-y-2">{sets.map((row) => <article className="border-t pt-2" key={row.feature_set_id}><div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-xs">{row.display_name}</strong><span className="text-[10px] text-muted">v{row.version} · {row.feature_keys.length} features</span></div><p className="mt-1 text-[10px] text-muted">{row.feature_keys.join(', ')}</p><div className="mt-2 flex gap-2"><Button size="sm" variant="outline" onClick={() => edit(row)}>Edit</Button></div></article>)}</div> : <p className="mt-1 text-[10px] text-muted">No feature sets saved.</p>}</section>
  </section>
}
