import { useCallback, useEffect, useState } from 'react'
import { Button } from '../../../components/ui/button'

type FeatureFamily = 'entities' | 'sentiment' | 'radar' | 'timeline' | 'graph' | 'claims' | 'hypotheses' | 'engineered_features'
type BuildResult = { family: FeatureFamily; state: string; event_ids: string[]; provenance?: Record<string, unknown>; values?: Record<string, unknown> }
type Build = { build_id: string; state: string; results: BuildResult[]; message?: string }
const families: FeatureFamily[] = ['entities', 'sentiment', 'radar', 'timeline', 'graph', 'claims', 'hypotheses', 'engineered_features']
const buildStateLabel = (state: string) => state === 'succeeded' ? 'completed' : state
const familyStateLabel = (state: string) => state === 'succeeded' ? 'ready' : state

export function NarrativeFeatureBuilder() {
  const [events, setEvents] = useState<Array<{ event_id: string; title?: string | null; source_id: string }>>([])
  const [eventSelection, setEventSelection] = useState('worker-latest')
  const [selected, setSelected] = useState<FeatureFamily[]>(families)
  const [eventsLoaded, setEventsLoaded] = useState(false)
  const [latest, setLatest] = useState<Build | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const reload = useCallback(async () => {
    try {
      const [eventResult, build] = await Promise.all([scraperApi.listNarrativeEvents(), scraperApi.latestNarrativeFeatures()])
      setEvents(eventResult.events)
      setEventsLoaded(true)
      setLatest(build as Build | null)
      setMessage('')
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
  }, [])
  useEffect(() => { void reload() }, [reload])

  const start = async () => {
    setBusy(true); setMessage('')
    try {
      if (!eventsLoaded || events.length === 0) throw new Error('Wait for canonical events to load before building.')
      const targetEvent = eventSelection === 'worker-latest' ? events[0]?.event_id : eventSelection
      if (!targetEvent) throw new Error('Select an available canonical event before building.')
      const result = await scraperApi.buildNarrativeFeatures({ buildId: crypto.randomUUID(), eventIds: [targetEvent], featureFamilies: selected, idempotencyKey: crypto.randomUUID() }) as Build
      setLatest(result)
      setMessage(`Build ${result.build_id} ${result.state}.`)
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }

  return <section className="space-y-3" data-testid="narrative-feature-builder">
    <header><h2 className="text-sm font-semibold text-main">Narrative feature families</h2><p className="text-[10px] text-muted">Build versioned, event-linked outputs in the canonical fina-scraper store. Results must retain input hashes, algorithm versions and point-in-time provenance.</p></header>
    <label className="block text-xs">Event selection<select className="narrative-input mt-1 w-full" aria-label="Event selection" data-testid="feature-event-selection" value={eventSelection} onChange={(event) => setEventSelection(event.target.value)}><option value="worker-latest">Latest event from selected worker</option>{events.map((event) => <option key={event.event_id} value={event.event_id}>{event.title || event.event_id} · {event.source_id}</option>)}</select></label>
    <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-xs font-semibold">Families to build</legend>{families.map((family) => <label key={family} className="flex items-center gap-2 text-xs"><input type="checkbox" data-testid={`feature-family-${family}`} checked={selected.includes(family)} onChange={(event) => setSelected((current) => event.target.checked ? [...current, family] : current.filter((item) => item !== family))} />{family.replaceAll('_', ' ')}</label>)}</fieldset>
    <div className="flex flex-wrap gap-2"><Button size="sm" data-testid="feature-build-start" disabled={busy || !eventsLoaded || events.length === 0 || selected.length === 0} onClick={() => void start()}>{busy ? 'Queueing build…' : eventsLoaded ? 'Build selected families' : 'Loading events…'}</Button><Button size="sm" variant="outline" onClick={() => void reload()}>Refresh builds</Button></div>
    {message ? <p role="status" className="text-xs text-muted">{message}</p> : null}
    <section className="evidence-card" data-testid="feature-build-latest"><h3 className="text-xs font-semibold">Latest build</h3>{latest ? <><p className="mt-1 text-xs">{buildStateLabel(latest.state)} · {latest.build_id}</p>{latest.results.map((result) => <article key={result.family} className="mt-2 border-t pt-2 text-xs" data-testid={`feature-result-${result.family}`}><strong>{result.family} · {familyStateLabel(result.state)}</strong><p className="mt-1 text-muted" data-testid={`feature-result-${result.family}-event-links`}>{result.event_ids.join(', ')}</p>{result.provenance ? <pre className="mt-1 whitespace-pre-wrap text-[10px] text-muted">{JSON.stringify(result.provenance, null, 2)}</pre> : null}</article>)}</> : <p className="mt-1 text-[10px] text-muted">No persisted feature build is available yet.</p>}</section>
  </section>
}
import { scraperApi } from '../scraperApi'
