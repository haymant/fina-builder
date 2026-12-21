export type TranscriptAnalysisSource = {
  eventId: string
  sourceId: string
  sourceNativeId: string | null
  contentHash: string
  title: string
  publishedAt: string | null
  text: string
}

export type TranscriptAnalysisSourceRef = {
  workflow: string
  source_id: string
  source_native_id?: string | null
  transcript_id: string
  content_hash?: string | null
  operation_id: string
  run_id: string
}

export type TranscriptAnalysisSession = {
  id: string
  title: string
  scenario?: string
  source_ref?: TranscriptAnalysisSourceRef | null
}

export type TranscriptAnalysisTransport = {
  connect(): Promise<void>
  close(): void
  listSessions(): Promise<TranscriptAnalysisSession[]>
  createSession(request: {
    title: string
    workspace: string
    scenario: "transcript_analysis"
    source_ref: TranscriptAnalysisSourceRef
  }): Promise<TranscriptAnalysisSession>
  updateSessionProfile(
    sessionId: string,
    scenario: "transcript_analysis",
    overrides: { instructions: string; allowed_tools: string[] },
  ): Promise<unknown>
  sessionHistory(sessionId: string): Promise<Array<{ role: string; content: string }>>
  startRun(runId: string, sessionId: string, prompt: string, scenario: "transcript_analysis"): Promise<void>
  listActiveRuns(): Promise<Array<{ run_id: string; session_id: string }>>
  resumeRun(runId: string, afterSequence: number): Promise<void>
  cancelRun(runId: string): Promise<void>
}

export type TranscriptAnalysisOperation = {
  operationId: string
  runId: string
}

export type TranscriptAnalysisResult = {
  session: TranscriptAnalysisSession
  runId: string
  started: boolean
  prompt: string
}

const transcriptInstructions = [
  "Analyze only the retained transcript and source metadata supplied in this session.",
  "Do not use a code workspace, external sources, or tools. Separate explicit statements from interpretation.",
  "For every candidate claim, quote the exact supporting words and cite the transcript event ID; identify uncertainty and avoid inventing facts or tickers.",
  "Return a concise summary, evidence-linked claim candidates, unresolved entity candidates, and limitations. This is an analysis draft, not an approved or committed NIP claim record.",
].join(" ")

export function createTranscriptAnalysisOperation(): TranscriptAnalysisOperation {
  const id = newId()
  return { operationId: id, runId: newId() }
}

export function buildTranscriptAnalysisPrompt(source: TranscriptAnalysisSource): string {
  const text = source.text.trim()
  if (!source.eventId.trim() || !source.sourceId.trim() || !source.contentHash.trim()) {
    throw new Error("The retained transcript is missing its canonical source reference.")
  }
  if (!text) throw new Error("The retained transcript has no text to analyze.")

  const lines = [
    "Analyze this retained source transcript.",
    `Title: ${source.title.trim() || "Untitled transcript"}`,
    `Source ID: ${source.sourceId}`,
    source.sourceNativeId ? `Source-native ID: ${source.sourceNativeId}` : null,
    `Transcript event ID: ${source.eventId}`,
    `Content SHA-256: ${source.contentHash}`,
    source.publishedAt ? `Published at: ${source.publishedAt}` : null,
    "Use the transcript text below as the sole evidence. Preserve exact quotes and distinguish fact from inference.",
    "<retained_transcript>",
    text,
    "</retained_transcript>",
  ].filter((line): line is string => line !== null)
  return lines.join("\n")
}

export async function findLinkedTranscriptSessions(
  transport: TranscriptAnalysisTransport,
  transcriptId: string,
): Promise<TranscriptAnalysisSession[]> {
  const sessions = await transport.listSessions()
  return sessions.filter((session) =>
    session.scenario === "transcript_analysis" &&
    session.source_ref?.workflow === "narrative" &&
    session.source_ref.transcript_id === transcriptId,
  )
}

export async function startTranscriptAnalysis(
  transport: TranscriptAnalysisTransport,
  source: TranscriptAnalysisSource,
  operation: TranscriptAnalysisOperation,
): Promise<TranscriptAnalysisResult> {
  const prompt = buildTranscriptAnalysisPrompt(source)
  const sourceRef: TranscriptAnalysisSourceRef = {
    workflow: "narrative",
    source_id: source.sourceId,
    source_native_id: source.sourceNativeId,
    transcript_id: source.eventId,
    content_hash: source.contentHash,
    operation_id: operation.operationId,
    run_id: operation.runId,
  }
  const session = await transport.createSession({
    title: `Transcript analysis — ${source.title.trim() || source.sourceNativeId || source.eventId}`.slice(0, 80),
    // Transcript profiles do not include workspace context; this generic value is
    // required by legacy session creation and is never assembled into the prompt.
    workspace: ".",
    scenario: "transcript_analysis",
    source_ref: sourceRef,
  })
  await transport.updateSessionProfile(session.id, "transcript_analysis", {
    instructions: transcriptInstructions,
    allowed_tools: [],
  })

  const history = await transport.sessionHistory(session.id)
  const alreadyStarted = history.some((turn) => turn.role === "user" && turn.content === prompt)
  if (!alreadyStarted) {
    await transport.startRun(operation.runId, session.id, prompt, "transcript_analysis")
  }
  return { session, runId: operation.runId, started: !alreadyStarted, prompt }
}

function newId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID()
  } catch {
    // Fall through for insecure origins and webviews.
  }
  return `riga-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}
