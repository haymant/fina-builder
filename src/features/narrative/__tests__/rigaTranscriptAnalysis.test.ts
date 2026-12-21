import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  findLinkedTranscriptSessions,
  parseTranscriptAnalysisOutput,
  startTranscriptAnalysis,
  type TranscriptAnalysisOutput,
  type TranscriptAnalysisSession,
  type TranscriptAnalysisSource,
  type TranscriptAnalysisTransport,
} from '../rigaTranscriptAnalysis'

const source: TranscriptAnalysisSource = {
  eventId: 'canonical-transcript-event-42',
  sourceId: 'market-podcast',
  sourceNativeId: 'episode-42',
  contentHash: 'sha256:transcript-42',
  title: 'Rates and inflation outlook',
  publishedAt: '2026-11-15T12:00:00Z',
  text: 'Rates remain restrictive until inflation cools.',
}

const structuredOutput: TranscriptAnalysisOutput = {
  summary: 'The speaker says rates remain restrictive until inflation cools.',
  claims: [{
    claim_text: 'Rates remain restrictive until inflation cools.',
    speaker_or_author: null,
    event_id: source.eventId,
    quote: source.text,
    basis: 'explicit',
    confidence: 0.95,
    caveat: null,
  }],
  entities: [],
  limitations: [],
}

const structuredOutputText = JSON.stringify(structuredOutput)

function fakeTransport() {
  const sessions: TranscriptAnalysisSession[] = []
  const history = new Map<string, Array<{ role: string; content: string }>>()
  const journals = new Map<string, Array<Record<string, unknown>>>()
  const createSession = vi.fn(async (request: Parameters<TranscriptAnalysisTransport['createSession']>[0]) => {
    const key = `${request.source_ref.workflow}:${request.source_ref.transcript_id}:${request.source_ref.operation_id}`
    const existing = sessions.find((session) => `${session.source_ref?.workflow}:${session.source_ref?.transcript_id}:${session.source_ref?.operation_id}` === key)
    if (existing) {
      if (existing.source_ref?.run_id !== request.source_ref.run_id) throw new Error('operation id was reused for another run')
      return existing
    }
    const session: TranscriptAnalysisSession = {
      id: `riga-session-${sessions.length + 1}`,
      title: request.title,
      scenario: request.scenario,
      source_ref: request.source_ref,
    }
    sessions.push(session)
    history.set(session.id, [])
    return session
  })
  const updateSessionProfile = vi.fn(async (_sessionId: string, _scenario: 'transcript_analysis', _overrides: { instructions: string; allowed_tools: string[] }) => undefined)
  const startRun = vi.fn(async (runId: string, sessionId: string, prompt: string, scenario: 'transcript_analysis') => {
    if (scenario !== 'transcript_analysis') throw new Error('wrong scenario')
    history.get(sessionId)!.push({ role: 'user', content: prompt }, { role: 'assistant', content: structuredOutputText })
    journals.set(runId, [
      { RunStarted: null },
      { TextDelta: { delta: structuredOutputText } },
      { RunCompleted: { output: structuredOutputText } },
    ])
  })
  const transport: TranscriptAnalysisTransport = {
    connect: vi.fn(async () => undefined),
    close: vi.fn(),
    listSessions: vi.fn(async () => [...sessions]),
    createSession,
    updateSessionProfile,
    sessionHistory: vi.fn(async (sessionId: string) => [...(history.get(sessionId) ?? [])]),
    startRun,
    listActiveRuns: vi.fn(async () => []),
    resumeRun: vi.fn(async () => undefined),
    cancelRun: vi.fn(async () => undefined),
  }
  return { transport, sessions, history, journals, createSession, updateSessionProfile, startRun }
}

describe('RIGA transcript analysis orchestration', () => {
  it('creates a provenance-linked transcript_analysis session with a JSON schema, no tools, and a persisted result/event trace', async () => {
    const fake = fakeTransport()
    const operation = { operationId: 'operation-42', runId: 'run-42' }
    const result = await startTranscriptAnalysis(fake.transport, source, operation)

    expect(result.started).toBe(true)
    expect(result.session.scenario).toBe('transcript_analysis')
    expect(result.session.source_ref).toEqual({
      workflow: 'narrative',
      source_id: source.sourceId,
      source_native_id: source.sourceNativeId,
      transcript_id: source.eventId,
      content_hash: source.contentHash,
      operation_id: operation.operationId,
      run_id: operation.runId,
    })
    expect(fake.updateSessionProfile).toHaveBeenCalledWith(result.session.id, 'transcript_analysis', expect.objectContaining({
      allowed_tools: [],
      instructions: expect.stringContaining('JSON Schema'),
    }))
    const instructions = fake.updateSessionProfile.mock.calls[0][2].instructions
    expect(instructions).toContain('Illustrative JSON sample')
    expect(instructions).toContain('additionalProperties')
    expect(instructions).toContain('confidence')
    expect(instructions).toContain('Return exactly one valid JSON object')
    expect(fake.startRun).toHaveBeenCalledWith(operation.runId, result.session.id, result.prompt, 'transcript_analysis')
    expect(result.prompt).toContain(source.eventId)
    expect(result.prompt).toContain(source.contentHash)
    expect(result.prompt).toContain(source.sourceNativeId)
    expect(result.prompt).toContain(source.text)
    expect(result.prompt).toContain('Return the JSON object required by the transcript-analysis system instructions')
    expect(result.prompt).not.toMatch(/worktree|\/Users\/|workspace|MCP schema|coding agent/i)
    expect(await fake.transport.sessionHistory(result.session.id)).toEqual([
      { role: 'user', content: result.prompt },
      { role: 'assistant', content: structuredOutputText },
    ])
    expect(fake.journals.get(operation.runId)).toEqual([
      { RunStarted: null },
      { TextDelta: { delta: structuredOutputText } },
      { RunCompleted: { output: structuredOutputText } },
    ])
  })

  it('reuses the same linked session on retry/reopen and never starts the same run twice', async () => {
    const fake = fakeTransport()
    const operation = { operationId: 'stable-operation', runId: 'stable-run' }
    const first = await startTranscriptAnalysis(fake.transport, source, operation)
    const reopened = await startTranscriptAnalysis(fake.transport, source, operation)

    expect(reopened.session.id).toBe(first.session.id)
    expect(reopened.started).toBe(false)
    expect(fake.createSession).toHaveBeenCalledTimes(2)
    expect(fake.sessions).toHaveLength(1)
    expect(fake.startRun).toHaveBeenCalledTimes(1)
    expect(await findLinkedTranscriptSessions(fake.transport, source.eventId)).toEqual([first.session])
  })

  it('parses JSON and optional JSON fences only when quotes and event IDs match the retained source', () => {
    expect(parseTranscriptAnalysisOutput(structuredOutputText, source)).toEqual({ ok: true, value: structuredOutput })
    expect(parseTranscriptAnalysisOutput(`\`\`\`json\n${structuredOutputText}\n\`\`\``, source)).toEqual({ ok: true, value: structuredOutput })

    const wrongQuote = JSON.stringify({ ...structuredOutput, claims: [{ ...structuredOutput.claims[0], quote: 'Rates are falling.' }] })
    expect(parseTranscriptAnalysisOutput(wrongQuote, source)).toMatchObject({ ok: false, error: expect.stringContaining('quote not present') })

    const wrongEvent = JSON.stringify({ ...structuredOutput, claims: [{ ...structuredOutput.claims[0], event_id: 'another-event' }] })
    expect(parseTranscriptAnalysisOutput(wrongEvent, source)).toMatchObject({ ok: false, error: expect.stringContaining('invalid event ID') })
    expect(parseTranscriptAnalysisOutput('Summary: policy remains restrictive.', source)).toMatchObject({ ok: false, error: 'The model response is not valid JSON.' })
  })

  it('recovers complete fields when the provider truncates at the entities key', () => {
    const truncated = `{
      "summary": "Rates remain restrictive until inflation cools.",
      "claims": [{"claim_text":"Rates remain restrictive until inflation cools.","speaker_or_author":null,"event_id":"${source.eventId}","quote":"${source.text}","basis":"explicit","confidence":0.95,"caveat":null}],
      "entities`
    const result = parseTranscriptAnalysisOutput(truncated, source)
    expect(result).toMatchObject({ ok: true, incomplete: true, value: { claims: structuredOutput.claims, entities: [], limitations: [] } })
    if (result.ok) expect(result.warning).toContain('stream ended')
  })

  it('does not fabricate a structured result from malformed prose', () => {
    expect(parseTranscriptAnalysisOutput('The provider stopped while explaining the entities.', source)).toMatchObject({
      ok: false,
      error: 'The model response is not valid JSON.',
    })
  })

  it('keeps RIGA analysis on its shared no-tools transport and leaves NIP extraction as a separate user-triggered handoff', () => {
    const helperSource = readFileSync(resolve(process.cwd(), 'src/features/narrative/rigaTranscriptAnalysis.ts'), 'utf8')
    const featureSource = readFileSync(resolve(process.cwd(), 'src/features/narrative/components/NarrativeWorkspace.tsx'), 'utf8')
    expect(helperSource).not.toContain('extractClaimsFromEvent')
    expect(featureSource).toContain('narrativeApi.extractClaimsFromEvent')
    expect(helperSource).not.toMatch(/OpenCode|OpenAI|createOpenAI|fetch\s*\(/i)
  })
})
