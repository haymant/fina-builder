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

export type TranscriptAnalysisClaimCandidate = {
  claim_text: string
  speaker_or_author: string | null
  event_id: string
  quote: string
  basis: "explicit" | "inference"
  confidence: number
  caveat: string | null
}

export type TranscriptAnalysisEntityCandidate = {
  surface_form: string
  entity_type: "company" | "security" | "person" | "product" | "theme" | "index" | "other"
  canonical_name_hint: string | null
  ticker_hint: string | null
  event_id: string
  quote: string
}

export type TranscriptAnalysisOutput = {
  summary: string
  claims: TranscriptAnalysisClaimCandidate[]
  entities: TranscriptAnalysisEntityCandidate[]
  limitations: string[]
}

export type TranscriptAnalysisParseResult =
  | { ok: true; value: TranscriptAnalysisOutput; incomplete?: boolean; warning?: string }
  | { ok: false; error: string }

export const TRANSCRIPT_ANALYSIS_RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "claims", "entities", "limitations"],
  properties: {
    summary: { type: "string" },
    claims: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["claim_text", "speaker_or_author", "event_id", "quote", "basis", "confidence", "caveat"],
        properties: {
          claim_text: { type: "string" },
          speaker_or_author: { type: ["string", "null"] },
          event_id: { type: "string" },
          quote: { type: "string" },
          basis: { type: "string", enum: ["explicit", "inference"] },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          caveat: { type: ["string", "null"] },
        },
      },
    },
    entities: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["surface_form", "entity_type", "canonical_name_hint", "ticker_hint", "event_id", "quote"],
        properties: {
          surface_form: { type: "string" },
          entity_type: { type: "string", enum: ["company", "security", "person", "product", "theme", "index", "other"] },
          canonical_name_hint: { type: ["string", "null"] },
          ticker_hint: { type: ["string", "null"] },
          event_id: { type: "string" },
          quote: { type: "string" },
        },
      },
    },
    limitations: { type: "array", items: { type: "string" } },
  },
} as const

const transcriptInstructions = [
  "Analyze only the retained transcript and source metadata supplied in this session.",
  "Do not use a code workspace, external sources, or tools. Separate explicit statements from interpretation.",
  "For every candidate claim, quote an exact contiguous substring from the transcript and cite the exact Transcript event ID. Identify uncertainty and avoid inventing facts or tickers.",
  "Return exactly one valid JSON object: no Markdown fences, headings, or prose outside the object. Use empty arrays when there are no supported candidates; do not invent candidates to fill the schema.",
  "This is an analysis draft, not an approved or committed NIP claim record. The JSON Schema for the required response is:",
  JSON.stringify(TRANSCRIPT_ANALYSIS_RESPONSE_SCHEMA, null, 2),
  "Illustrative JSON sample (replace every placeholder with transcript-backed content; event_id must equal the supplied Transcript event ID):",
  '{"summary":"A concise transcript-only summary.","claims":[{"claim_text":"A concise evidence-backed proposition.","speaker_or_author":null,"event_id":"exact transcript event ID","quote":"An exact contiguous quote from the retained transcript.","basis":"explicit","confidence":0.75,"caveat":null}],"entities":[{"surface_form":"Exact entity mention","entity_type":"company","canonical_name_hint":null,"ticker_hint":null,"event_id":"exact transcript event ID","quote":"An exact contiguous quote containing the mention."}],"limitations":[]}',
].join("\n\n")

export function parseTranscriptAnalysisOutput(
  raw: string,
  source: Pick<TranscriptAnalysisSource, "eventId" | "text">,
): TranscriptAnalysisParseResult {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  let parsed: unknown
  try {
    parsed = JSON.parse(fenced?.[1] ?? trimmed)
  } catch {
    const recovered = recoverTruncatedOutput(fenced?.[1] ?? trimmed)
    if (!recovered) return { ok: false, error: "The model response is not valid JSON." }
    parsed = recovered
  }
  const incomplete = isRecord(parsed) && parsed.__incomplete === true
  if (isRecord(parsed)) delete parsed.__incomplete
  if (!isRecord(parsed) || typeof parsed.summary !== "string" || !Array.isArray(parsed.claims) || !Array.isArray(parsed.entities) || !isStringArray(parsed.limitations)) {
    return { ok: false, error: "The JSON does not match the required summary/claims/entities/limitations shape." }
  }

  const claims: TranscriptAnalysisClaimCandidate[] = []
  for (const value of parsed.claims) {
    if (!isRecord(value)
      || !isNonEmptyString(value.claim_text)
      || !isNullableString(value.speaker_or_author)
      || value.event_id !== source.eventId
      || !isExactQuote(value.quote, source.text)
      || (value.basis !== "explicit" && value.basis !== "inference")
      || typeof value.confidence !== "number"
      || !Number.isFinite(value.confidence)
      || value.confidence < 0
      || value.confidence > 1
      || !isNullableString(value.caveat)) {
      return { ok: false, error: "A claim candidate has an invalid event ID, confidence, required field, or quote not present in the retained transcript." }
    }
    claims.push({
      claim_text: value.claim_text,
      speaker_or_author: value.speaker_or_author,
      event_id: value.event_id,
      quote: value.quote,
      basis: value.basis,
      confidence: value.confidence,
      caveat: value.caveat,
    })
  }

  const entities: TranscriptAnalysisEntityCandidate[] = []
  const entityTypes = new Set(["company", "security", "person", "product", "theme", "index", "other"])
  for (const value of parsed.entities) {
    if (!isRecord(value)
      || !isNonEmptyString(value.surface_form)
      || typeof value.entity_type !== "string"
      || !entityTypes.has(value.entity_type)
      || !isNullableString(value.canonical_name_hint)
      || !isNullableString(value.ticker_hint)
      || value.event_id !== source.eventId
      || !isExactQuote(value.quote, source.text)
      || !value.quote.includes(value.surface_form)) {
      return { ok: false, error: "An entity candidate has an invalid event ID, entity type, required field, or quote not present in the retained transcript." }
    }
    entities.push({
      surface_form: value.surface_form,
      entity_type: value.entity_type as TranscriptAnalysisEntityCandidate["entity_type"],
      canonical_name_hint: value.canonical_name_hint,
      ticker_hint: value.ticker_hint,
      event_id: value.event_id,
      quote: value.quote,
    })
  }

  return {
    ok: true,
    value: {
      summary: parsed.summary,
      claims,
      entities,
      limitations: parsed.limitations,
    },
    ...(incomplete ? { incomplete: true, warning: "The provider stream ended before the complete JSON object was received. Complete fields were recovered; missing arrays were left empty." } : {}),
  }
}

/**
 * Recover only the completed prefix of an object whose provider stream ended
 * mid-field (the common failure is ending at `"entities`). We deliberately do
 * not attempt to repair a partial claim/entity object: already-complete fields
 * are retained and missing arrays are represented as empty, with an explicit
 * incomplete marker for the UI.
 */
function recoverTruncatedOutput(raw: string): Record<string, unknown> | null {
  const original = raw.trim()
  const danglingKey = original.match(/,\s*"(?:summary|claims|entities|limitations)\s*$/u)
  const text = danglingKey && danglingKey.index !== undefined ? original.slice(0, danglingKey.index) + "}" : original
  if (!text.startsWith("{") || !text.includes('"summary"')) return null
  const fieldStarts = [...text.matchAll(/"(summary|claims|entities|limitations)"\s*:/g)]
  if (!fieldStarts.length) return null
  const parsed: Record<string, unknown> = {}
  for (let index = 0; index < fieldStarts.length; index += 1) {
    const match = fieldStarts[index]
    const key = match[1]
    const valueStart = (match.index ?? 0) + match[0].length
    const valueEnd = index + 1 < fieldStarts.length ? (fieldStarts[index + 1].index ?? text.length) : text.length - 1
    const rawValue = text.slice(valueStart, valueEnd).replace(/,\s*$/u, '').trim()
    if (!rawValue) continue
    try {
      parsed[key] = JSON.parse(rawValue)
    } catch {
      // This field is the truncated one; retain earlier complete fields only.
      break
    }
  }
  if (typeof parsed.summary !== "string" || !Array.isArray(parsed.claims)) return null
  if (!Array.isArray(parsed.entities)) parsed.entities = []
  if (!isStringArray(parsed.limitations)) parsed.limitations = []
  parsed.__incomplete = true
  return parsed
}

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
    "Use the transcript text below as the sole evidence. Preserve exact quotes and distinguish fact from inference. Return the JSON object required by the transcript-analysis system instructions; every candidate event_id must exactly match the Transcript event ID above.",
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string"
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

function isExactQuote(value: unknown, text: string): value is string {
  return isNonEmptyString(value) && text.includes(value)
}

function newId(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID()
  } catch {
    // Fall through for insecure origins and webviews.
  }
  return `riga-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}
