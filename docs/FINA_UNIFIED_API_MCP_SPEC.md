# FINA Unified Sidecar API and MCP Contract

**Status:** Draft contract for the full NIP + fina-scraper overhaul. This replaces the dual-backend IPC bridge; it is not a wrapper around the current two servers.

## 1. Non-negotiable runtime and persistence model

- Ship one executable: `fina-scraper`. It initializes one application service graph and one canonical DuckDB store. NIP acquisition, transcription, claims, entities, graph, hypotheses, site profiles, workers, schedules, feature sets, and research experiments use this same store and schema.
- DuckDB is the initial canonical-store choice because it is the persistence engine behind NIP's proven end-to-end workflows. Scraper Parquet outputs, its SQLite run state, profile YAML, and per-site schedule JSON become explicit import/export or migration inputs—not live parallel stores. Do not automatically ingest/replay/re-acquire those inputs.
- Distinct entities remain distinct tables/records where their semantics differ (source/profile, worker, event, transcript, feature definition/value, experiment). “One schema” means one versioned canonical model, not one denormalized table.
- All transports dispatch to the same application service functions. MCP, HTTP JSON API, and Tauri IPC must not each implement business logic or own persistence.
- Preserve event-level provenance, rights/consent, point-in-time availability, revision history, idempotency, and the existing NIP one-item/batch acquisition semantics.

## 2. Transports

### Browser/development HTTP JSON API

Loopback only by default, served by the unified host:

- `GET /api/v1/health` — readiness, runtime identity, canonical schema version, store readiness, supported feature families.
- `GET|POST /api/v1/sources` — list/create source-site records.
- `GET|PATCH|DELETE /api/v1/sources/{source_id}` — read/update/archive one source-site record. Deletion is soft/archive by default; hard deletion is a separate explicitly confirmed maintenance operation.
- `POST /api/v1/sources:validate-bulk` — validate up to 50 profiles without mutation.
- `POST /api/v1/sources:bulk-upsert` — commit a validated batch with an explicit atomicity mode and idempotency key.
- `GET|POST /api/v1/workers`, `GET|PATCH|DELETE /api/v1/workers/{worker_id}` — worker CRUD.
- `POST /api/v1/workers/{worker_id}:run` — manual trigger; `POST /api/v1/workers/{worker_id}:schedule` — create/update cadence.
- `GET /api/v1/jobs`, `GET /api/v1/jobs/{job_id}`, `POST /api/v1/jobs/{job_id}:cancel` — job state/progress/cancel.
- `GET /api/v1/events`, `GET /api/v1/events/{event_id}` — canonical evidence navigation/query.
- `POST /api/v1/events/{event_id}/transcription` — local transcription request (only when no suitable transcript exists or the user requests a replacement).
- `POST /api/v1/narrative/build` — request one or more narrative feature families for a bounded event/time selection.
- `GET /api/v1/narrative/status/{build_id}` — build progress/results.
- `GET|POST /api/v1/feature-sets`, `GET|PATCH|DELETE /api/v1/feature-sets/{feature_set_id}` — reusable feature-set CRUD.
- `GET|POST /api/v1/research/experiments`, `GET /api/v1/research/experiments/{experiment_id}`, `POST /api/v1/research/experiments/{experiment_id}:run`, `POST /api/v1/research/experiments/{experiment_id}:compare` — experiment/A-B/ablation lifecycle.

All JSON API responses use `{ "data": ..., "meta": { "request_id": "...", "schema_version": 1 } }`; errors use `{ "error": { "code": "...", "message": "...", "field_errors": [...], "retryable": false }, "meta": ... }`. Dates are RFC 3339 UTC. IDs are stable opaque strings. Mutating calls accept `Idempotency-Key`; updates accept `If-Match` with the current record revision. No endpoint accepts arbitrary executable paths, data-store paths, shell commands, or credentials.

### Desktop Tauri IPC

Replace renderer calls to `nip_mcp_*` and `fina_mcp_*` with one typed bridge to the same application service:

- `fina_runtime_status() -> RuntimeStatus`
- `fina_api_request({ operation, input, request_id }) -> ApiResponse`
- `fina_mcp_list_tools() -> UnifiedToolCatalog`
- `fina_mcp_call_tool({ name, arguments, request_id }) -> McpCallResult`
- `fina_runtime_reset({ scope }) -> ResetResult` (reset session/process state only; never deletes data)

`fina_api_request` takes a typed operation enum generated from the contract, not arbitrary URL forwarding. The desktop host owns the sole sidecar process and store; the renderer cannot select a different backend.

### MCP

One MCP server named `fina-scraper` on both `stdio` and Streamable HTTP (`/mcp`). The HTTP transport binds to loopback by default and enforces host/origin policy. Stdio protocol output is JSON-RPC only; logs go to stderr. Both transports expose identical tool names/schemas/results and share the application service/store.

Tool names use stable domain prefixes (double underscore separates domain and verb):

- `system__health`, `system__capabilities`
- `sources__list`, `sources__get`, `sources__create`, `sources__update`, `sources__archive`, `sources__validate_bulk`, `sources__bulk_upsert`
- `workers__list`, `workers__get`, `workers__create`, `workers__update`, `workers__delete`, `workers__run_now`, `workers__schedule`
- `jobs__list`, `jobs__get`, `jobs__cancel`
- `events__list`, `events__get`
- `transcripts__get`, `transcripts__transcribe`
- `narrative__build`, `narrative__build_status`, `narrative__query`
- `features__definitions`, `features__sets_list`, `features__sets_create`, `features__sets_update`, `features__sets_archive`, `features__values_query`
- `research__experiments_list`, `research__experiment_create`, `research__experiment_update`, `research__experiment_run`, `research__experiment_compare`, `research__experiment_results`

MCP tool descriptions must identify side effects, bounds, required rights/consent, and confirmation needs. Schema examples are maintained next to the handlers and tested against both transports.

#### Canonical MCP input shapes (catalog version 1)

All tools reject unknown fields and return the same typed `data` or `error` envelope as the HTTP API. Every list query accepts optional `{ cursor, limit }` with a maximum limit of 200. Revision-guarded updates require `expected_revision`; mutating tools accept an `idempotency_key` where retrying could otherwise duplicate work.

| Tool family | Canonical arguments |
|---|---|
| `system__health`, `system__capabilities` | `{}` |
| `sources__list` | `{ cursor?, limit?, query?, kinds?: SiteKind[], include_archived?: boolean }` |
| `sources__get` | `{ source_id }` |
| `sources__create` | `{ source: SourceSite, idempotency_key }` |
| `sources__update` | `{ source_id, expected_revision, source: SourceSite, idempotency_key }` |
| `sources__archive` | `{ source_id, expected_revision, confirm: true }` |
| `sources__validate_bulk` | `{ profiles: SourceSite[1..50], mode?: "all_or_nothing" | "valid_rows" }` → validation token and per-row results |
| `sources__bulk_upsert` | `{ validation_token, mode: "all_or_nothing" | "valid_rows", idempotency_key }` |
| `workers__list`, `workers__get` | `{ cursor?, limit?, include_archived?: boolean }` or `{ worker_id }` |
| `workers__create` | `{ worker: WorkerDefinition, idempotency_key }` |
| `workers__update` | `{ worker_id, expected_revision, worker: WorkerDefinition, idempotency_key }` |
| `workers__delete` | `{ worker_id, expected_revision, confirm: true }`; archives/disables the worker and retains jobs/history |
| `workers__run_now` | `{ worker_id, expected_revision?, idempotency_key, source_ids?: string[1..50] }` → `job_id` |
| `workers__schedule` | `{ worker_id, expected_revision, schedule: ScheduleDefinition }` |
| `jobs__list`, `jobs__get` | `{ cursor?, limit?, state?, kind?, worker_id?, source_id? }` or `{ job_id }` |
| `jobs__cancel` | `{ job_id, reason? }` |
| `events__list`, `events__get` | `{ cursor?, limit?, source_id?, from?, to?, text_query? }` or `{ event_id }` |
| `transcripts__get` | `{ event_id }` |
| `transcripts__transcribe` | `{ event_id, provider: "local_asr", force_replacement?: boolean, idempotency_key }` |
| `narrative__build` | `{ selection: EventSelection, families: FeatureFamily[1..9], version_policy, idempotency_key }` → `build_id`, `job_id` |
| `narrative__build_status` | `{ build_id }` |
| `narrative__query` | `{ event_id?, source_id?, family?, cursor?, limit? }` |
| `features__definitions`, `features__values_query` | `{ family?, cursor?, limit? }` or `{ event_ids?: string[], feature_keys?: string[], as_of? }` |
| `features__sets_list` | `{ cursor?, limit?, include_archived?: boolean }` |
| `features__sets_create` | `{ display_name, description?, members: FeatureRef[1..200], idempotency_key }` |
| `features__sets_update` | `{ feature_set_id, expected_version, display_name?, description?, members?, idempotency_key }` |
| `features__sets_archive` | `{ feature_set_id, expected_version, confirm: true }` |
| `research__experiments_list`, `research__experiment_results` | `{ cursor?, limit?, state? }` or `{ experiment_id }` |
| `research__experiment_create` | `{ experiment: ExperimentDefinition, idempotency_key }` |
| `research__experiment_update` | `{ experiment_id, expected_revision, experiment: ExperimentDefinition }` |
| `research__experiment_run` | `{ experiment_id, expected_revision, mode: "simulation", idempotency_key }` |
| `research__experiment_compare` | `{ experiment_id, variant_ids: string[2..], metric_keys?: string[] }` |

`SourceSite` includes immutable `source_id`, `display_name`, `locator`, `source_kind` (`podcast`, `local_document`, or `other`), rights/consent evidence, enabled/archive state, revision, and the complete typed site `profile`. The profile `kind` is the scraper `SiteKind` (`rss`, `html`, `podcast`, `api`, or `bars`). `WorkerDefinition` contains worker ID/name, enabled state, one `ScheduleDefinition`, source IDs (1–50), acquisition limits, and per-source overrides. `EventSelection` is either explicit event IDs (maximum 500) or a source/time range with a server-enforced maximum window/result bound. `ExperimentDefinition` pins the dataset/time range, feature-set ID and version, evaluation/split configuration, baseline, and named variants. Tool argument JSON Schemas are strict (`additionalProperties: false`), set numeric/list bounds, and are normative for generated clients.

## 3. Canonical records and invariants

The first DuckDB migration extends the existing source identity rather than creating a competing scraper-source catalog:

- `nip_sources` remains the identity/provenance anchor during the initial conversion; a profile refers to exactly one `source_id`.
- `fina_site_profiles` stores the current site-kind-specific acquisition/extraction configuration; `fina_site_profile_revisions` stores immutable profile snapshots keyed by source and revision hash. Canonical identity, locator, rights status, and display name stay in the source registry. A service transaction reads/writes the aggregate and appends its revision atomically.
- `fina_workers` stores worker identity, cadence/schedule JSON, enabled/archive state, revision, and worker defaults; `fina_worker_revisions` stores immutable snapshots. `fina_worker_sources` links one worker to selected source IDs with stable order and per-source overrides. This is a first-class schedule relation, not a separate NIP binding/approval journey.
- `fina_jobs` and `fina_job_items` provide one job/progress ledger for scheduled/manual acquisition, transcription, narrative builds, and research runs. Existing NIP run tables remain readable while old flows are ported; they are not the destination API.
- Existing `nip_events`, transcript, claim/entity, graph, thesis, and consent tables remain canonical inputs/results until a later migration chooses safe table renames/conversions. New scraper observations must be normalized into canonical events and provenance in DuckDB, not left only in Parquet.
- `fina_feature_definitions` and `fina_feature_values` version derived features, point-in-time availability, provenance, and input hash. `fina_feature_sets` points to an immutable version in `fina_feature_set_revisions`; `fina_feature_set_members` pins membership and definition versions for that exact set version.
- `fina_research_experiments` and `fina_research_variants` persist baseline, ablation, and A/B run definitions/results/artifact manifests with dataset window, feature revisions, configuration fingerprint, metrics, and reproducibility status.

The first migration is additive and creates the unified destination tables only. It must not read or import existing scraper files, create profile rows, schedule workers, run acquisitions, or rewrite/delete any existing rows. A later migration tool must inventory/count/hash legacy inputs, offer a dry-run report, verify IDs and provenance, write checkpoints, be idempotent, and require a separate explicit invocation.

## 4. Operation contracts and bounds

### Source/site CRUD and bulk

A source-site aggregate has `source_id`, `display_name`, `locator`, `source_kind`, `rights`, `profile` (complete typed config), `enabled`, `revision`, and timestamps. `profile.kind` is one of `rss`, `html`, `podcast`, `api`, or `bars`. Mutations validate the full config server-side. Site identity cannot be changed in-place; clone/create is used instead.

Bulk validate accepts 1–50 items and returns one result per row: `valid`, normalized candidate, field errors, duplicate/conflict status, and warnings. Bulk upsert requires the validate token/hash and an idempotency key. Atomicity is explicit (`all_or_nothing` or `valid_rows`); UI presents the choice and per-row outcomes. Default UI mode is `all_or_nothing` to avoid surprising partial setup.

### Worker, schedule, job

Workers select 1–50 source IDs and define schedule kind (`manual`, `interval`, or `cron`), timezone, acquisition limits, and per-site overrides. A worker run creates one job and item rows; progress is scoped to that worker/job, never all source rows. Output caps do not truncate ingestion silently. A rerun is idempotent by source identity/content hash and does not imply historical replay. Worker delete is a revision-guarded soft archive: the worker is disabled and hidden from active lists while its revisions, jobs, and evidence remain addressable.

### Narrative and feature building

`narrative__build` accepts a bounded event selection (explicit event IDs or source/time range), requested feature families (`transcription`, `entities`, `sentiment`, `radar`, `timeline`, `graph`, `claims`, `hypotheses`, `engineered_features`), and version policy. It returns a `build_id` plus queued job. Completed artifacts link back to event IDs, content/transcript hashes, algorithm versions, input/config fingerprints, and as-of/known-at timestamps. Existing review/gating state is never silently elevated.

### R&D

Experiments specify a bounded dataset/time range, label, universe, feature-set revision, evaluation protocol, train/validation/test split, baseline, and variants. Ablation variants differ only in declared feature groups; A/B comparisons require compatible dataset/model/cost/time settings. Metrics and artifact manifests are persisted with the experiment. This API executes research/simulation only; it cannot place live orders.

## 5. Cutover requirements

The new single-runtime journey is not considered implemented until Playwright drives the UI through source/site CRUD (including 30–50 bulk records), scheduled worker CRUD/acquisition, conditional transcription, all narrative feature families, and an R&D baseline + ablation/A-B run on fixtures. The test must point at one `fina-scraper` runtime and a fresh disposable DuckDB file. Keep it opt-in until the UI and unified host exist; do not claim the present dual-backend desktop bridge passes this contract.
