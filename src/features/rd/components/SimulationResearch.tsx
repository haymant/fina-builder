import { useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'
import { scraperApi } from '../../narrative/scraperApi'

type Worker = { worker_id: string; display_name: string; enabled: boolean }
type FeatureSet = { feature_set_id: string; display_name: string; version: number; feature_keys: string[] }
type Variant = { id: string; key: string; kind: string; group: string }
type Experiment = { experiment_id: string; state: string; worker_id: string; feature_set_id: string; feature_set_version: number; reproducibility_hash: string; variants: Array<{ variant_id: string; variant_key: string; variant_kind: string; feature_group?: string | null; state: string; metrics?: unknown }> }

export function SimulationResearch() {
  const [workers, setWorkers] = useState<Worker[]>([])
  const [featureSets, setFeatureSets] = useState<FeatureSet[]>([])
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [workerId, setWorkerId] = useState('')
  const [featureSetId, setFeatureSetId] = useState('')
  const [variants, setVariants] = useState<Variant[]>([])
  const [experiment, setExperiment] = useState<Experiment | null>(null)
  const [comparing, setComparing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => { void Promise.all([scraperApi.listFinaWorkers(), scraperApi.listNarrativeFeatureSets()]).then(([ws, fs]) => { setWorkers(ws.filter((w) => w.enabled)); setFeatureSets(fs); setWorkerId(ws.find((w) => w.enabled)?.worker_id ?? ''); setFeatureSetId(fs[0]?.feature_set_id ?? '') }).catch((error) => setMessage(error instanceof Error ? error.message : String(error))) }, [])
  const addVariant = () => setVariants((current) => [...current, { id: crypto.randomUUID(), key: `variant-${current.length + 1}`, kind: current.length === 0 ? 'baseline' : 'control', group: '' }])
  const updateVariant = (id: string, patch: Partial<Variant>) => setVariants((current) => current.map((variant) => variant.id === id ? { ...variant, ...patch } : variant))
  const save = async () => {
    const featureSet = featureSets.find((row) => row.feature_set_id === featureSetId)
    if (!name.trim() || !workerId || !featureSet || variants.length < 4) { setMessage('Choose a worker and feature set and provide all four required simulation variants.'); return }
    setBusy(true); setMessage('')
    try {
      const result = await scraperApi.createResearchExperiment({
        experiment_id: `research-${crypto.randomUUID()}`, display_name: name.trim(), worker_id: workerId,
        feature_set_id: featureSet.feature_set_id, feature_set_version: featureSet.version, execution_mode: 'simulation',
        variants: variants.map((variant) => ({ variant_id: variant.id, variant_key: variant.key, variant_kind: variant.kind, feature_group: variant.group || undefined, config: {} })),
      }) as Experiment
      setExperiment(result); setMessage(`Saved ${result.experiment_id} with feature revision v${result.feature_set_version}.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const run = async () => {
    if (!experiment) return
    setBusy(true); setMessage('')
    try { const result = await scraperApi.runResearchSimulation(experiment.experiment_id) as Experiment; setExperiment(result); setComparing(false) }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  return <section className="mt-4 space-y-3 rounded-lg border border-line bg-panel p-4" data-testid="rd-simulation-research">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-base font-semibold text-main">Simulation-only R&amp;D</h2><p className="text-xs text-muted">Canonical, reproducible experiment definitions. No live orders, market-performance claims, or external data mutation.</p></div><Button size="sm" data-testid="rd-experiment-create" onClick={() => { setCreating(true); setExperiment(null); setName(''); setVariants([]); setMessage('') }}>New experiment</Button></div>
    {message ? <p className="text-xs text-muted" role="status">{message}</p> : null}
    {creating ? <div className="space-y-3 rounded border border-line p-3" data-testid="rd-experiment-form">
      <label className="block text-xs">Experiment name<input className="field mt-1 w-full" data-testid="rd-experiment-name" value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="block text-xs">Dataset worker<select className="field mt-1 w-full" data-testid="rd-dataset-source" value={workerId} onChange={(event) => setWorkerId(event.target.value)}><option value="">Select worker</option>{workers.map((worker) => <option key={worker.worker_id} value={worker.worker_id}>{worker.display_name} ({worker.worker_id})</option>)}</select></label>
      <label className="block text-xs">Feature set<select className="field mt-1 w-full" data-testid="rd-feature-set" value={featureSetId} onChange={(event) => setFeatureSetId(event.target.value)}><option value="">Select feature set</option>{featureSets.map((row) => <option key={row.feature_set_id} value={row.feature_set_id}>{row.display_name}</option>)}</select></label>
      <label className="block text-xs">Execution mode<select className="field mt-1 w-full" data-testid="rd-execution-mode" value="simulation" disabled><option value="simulation">Simulation only</option></select></label>
      <div className="space-y-2"><div className="flex items-center justify-between"><strong className="text-xs">Experiment variants</strong><Button size="sm" variant="outline" data-testid="rd-variant-add" onClick={addVariant}>Add variant</Button></div>{variants.map((variant, index) => <div key={variant.id} className="grid gap-2 sm:grid-cols-2"><label className="text-xs">Variant {index + 1}<select className="field mt-1 w-full" data-testid={index === 0 ? 'rd-variant-baseline' : `rd-variant-kind-${index + 1}`} value={variant.kind} onChange={(event) => updateVariant(variant.id, { kind: event.target.value })}><option value="baseline">baseline</option><option value="ablation">ablation</option><option value="control">control</option><option value="treatment">treatment</option></select></label>{variant.kind === 'ablation' ? <label className="text-xs">Feature group<select className="field mt-1 w-full" data-testid={`rd-variant-feature-group-${index + 1}`} value={variant.group} onChange={(event) => updateVariant(variant.id, { group: event.target.value })}><option value="">Choose group</option>{(featureSets.find((row) => row.feature_set_id === featureSetId)?.feature_keys ?? []).map((key) => <option key={key} value={key}>{key}</option>)}</select></label> : <div className="self-end text-[10px] text-muted">{variant.key}</div>}</div>)}</div>
      <div className="flex gap-2"><Button size="sm" data-testid="rd-experiment-save" disabled={busy || variants.length < 4} onClick={() => void save()}>{busy ? 'Saving…' : 'Save experiment'}</Button><Button size="sm" variant="outline" onClick={() => setCreating(false)}>Cancel</Button></div>
    </div> : null}
    {experiment ? <div className="space-y-2" data-testid="rd-experiment-detail"><div className="flex flex-wrap items-center gap-2"><span data-testid="rd-experiment-state" className="narrative-chip">{experiment.state}</span>{experiment.state === 'draft' ? <Button size="sm" data-testid="rd-experiment-run" disabled={busy} onClick={() => void run()}>{busy ? 'Running simulation…' : 'Run simulation'}</Button> : <Button size="sm" variant="outline" data-testid="rd-experiment-compare" onClick={() => setComparing(true)}>Compare variants</Button>}</div>
      {comparing ? <><div className="evidence-card" data-testid="rd-baseline-results"><strong>Baseline results</strong><p>Simulation output: configuration replay only; no market-price series or backtest metrics were generated.</p></div><div className="evidence-card" data-testid="rd-ablation-results"><strong>Ablation results</strong><p>Simulation output: feature-group membership and reproducibility metadata only; no returns or performance metrics were generated.</p></div><div className="evidence-card" data-testid="rd-ab-results"><strong>Control and treatment</strong><p>control · treatment · simulation only</p></div></> : null}
      <p className="text-[10px] text-muted" data-testid="rd-reproducibility-metadata">Reproducibility hash {experiment.reproducibility_hash} · feature revision v{experiment.feature_set_version}</p><p className="text-[10px] text-muted" data-testid="rd-live-order-indicator">Live order execution: disabled</p>
    </div> : null}
  </section>
}
