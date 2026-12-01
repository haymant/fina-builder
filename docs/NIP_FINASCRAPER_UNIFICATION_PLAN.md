# NIP + fina-scraper Unification Plan

## Goal

Restore NIP's proven end-to-end UI workflows (item-by-item podcast acquisition, high-volume sync, transcription, entity/claim generation, graph and thesis workflows) while adding fina-scraper's explicit site/source configuration and the entity, narrative, sentiment, and research features needed for hypothesis generation and algorithmic trading. The destination is a real backend consolidation: one `fina-scraper` sidecar, one canonical store, one schema, one set of domain APIs, and one MCP catalog over stdio and Streamable HTTP. This must not be a facade that routes calls to two independently owned backends or stores.

The NIP workflows and their existing data semantics are the baseline to restore, not replace. Consolidate source/profile configuration, observations, transcripts, entities, claims, narratives, sentiment, schedules, jobs, and provenance into one versioned canonical schema and store. Retain historical distinctions as typed fields/relations and provenance—not as parallel domain stores with competing authorities. The exact canonical storage engine/schema must be selected from the current implementations before moving records. Existing data must be inventoried and preserved; any required migration must be explicit, dry-run-first, validated, checkpointed, and idempotent. Do not automatically replay or re-acquire the user's existing podcast history.

## Current state and concrete gaps

- `crates/nip-domain`, `crates/nip-store`, and `crates/nip-engine` currently implement the NIP behavior and are in the fina-builder workspace; `modules/fina-scraper` is a separate Cargo workspace/submodule with its own MCP server and storage model.
- NIP's user-facing workflows worked end-to-end before the scraper integration. After the second backend was introduced, important flows became fragmented or failed: acquisition/status ownership, source/profile editing, transcription, generated entity/claim visibility, schedules, and UI navigation.
- The current Tauri namespaced IPC bridge and shared TypeScript transport still dispatch to two servers and stores. They are migration scaffolding only and do not satisfy the consolidation goal.
- fina-scraper profile reads expose a partial projection; profile writes only support a small set of podcast fields. The real `SiteConfig` also includes site kind, base URL, enabled/full-text, discovery URLs, complete politeness, extraction strategies/selectors/link handling, NLP, Alpaca, bars, and EDGAR configuration. Non-podcast profiles are read-only in the UI.
- Scraper schedule records, manual run, backload, lake queries, transcript tools, and NIP's source/acquisition/transcription/claim/graph/thesis/video tools are exposed across different MCP services and uneven UI pages.
- A run limit is a cap on the response adapter, not an ingestion/replay policy. The unified API must report truncation explicitly and must never silently replay already-processed data.

## Target architecture

### 1. One runtime and one canonical data model

Create one `fina-scraper` executable that owns all application behavior and the product-facing MCP server/lifecycle. There must not be a second `nip-engine` product sidecar, a proxy/facade that forwards to it, a second canonical store, or independently versioned overlapping APIs in the final state. The NIP UI and external MCP clients address only this sidecar. Keep internal modules explicit, but make them use the same domain contracts and store:

- `sources::*`: explicit source/site profiles, discovery, acquisition, rights/consent, schedules, and provider configuration.
- `evidence::*`: canonical immutable source observations, transcripts, normalized content, and provenance, preserving stable links back to original podcast items.
- `analysis::*`: entity extraction/resolution, sentiment, claims, narratives, graph, hypotheses/theses, and trading-facing features with versioned algorithms.
- `jobs::*`: acquisition, item-level and batch sync, transcription/ASR, extraction, derivation, cancellation, progress, diagnostics, and idempotency.
- `store::*`: one canonical schema, migrations, transactions, indexes, and query contracts for every module.
- `host::*`: the single MCP catalog, stdio/Streamable HTTP, one Tauri lifecycle/IPC, configuration resolution, health/readiness, logs, and job supervision.

The final build must produce and package one `fina-scraper` binary. Re-home or refactor NIP behavior and storage into reusable modules consumed by it, and absorb the useful scraper profile/acquisition/analysis behavior into those same contracts. Choose one canonical schema and store; do not merely wrap old NIP and scraper tool handlers or keep both persistence systems behind adapters. During migration, a compatibility launcher/API may exist temporarily, but it must delegate to the new implementation and must not independently own data or business logic. Remove the old NIP binary, duplicate schema/store, build/package entries, and runtime ownership only after the restored workflows and migration acceptance tests pass. Never delete existing user data; never automatically replay/re-acquire history.

### 2. One MCP catalog and transport contract

Expose one stable namespaced catalog over both `stdio` and `streamable-http`:

- Preserve scraper and NIP operation identity with explicit prefixes/namespaces so names such as `list_transcripts`, `query_claims`, and profile tools cannot collide.
- Keep compatibility aliases for current clients during migration; advertise aliases as deprecated and test that they return equivalent typed results.
- Add `service_capabilities`/health output that identifies supported tool namespaces, versions, storage readiness, profile schema version, and configured optional capabilities (ASR, local LLM, embeddings, video).
- Every mutation has a typed input, bounded size, validation, explicit conflict/error codes, and idempotency behavior where applicable. Writes that can overwrite configuration use revision hashes. Destructive operations require an explicit confirmation field and exact target ID.
- Both transports use the same handlers and schemas; stdio logs only to stderr. Streamable HTTP binds loopback by default, uses strict host/origin policy, and does not expose arbitrary filesystem paths or secrets.

### 3. Complete scraper configuration management

The canonical editor contract is a complete versioned site/source configuration in the unified schema, validated by the same domain type/validator used before runs. The canonical configuration is persisted in the single application store. YAML may be supported as an explicit import/export compatibility format, but it is not a second live source of truth.

- `get_site_profile(site_id)` returns the complete configuration, immutable identity, revision hash, profile schema version, and validation diagnostics.
- `validate_site_profile(profile)` performs no write and returns field-path diagnostics.
- `save_site_profile(site_id, expected_revision, profile)` performs a complete replacement, rejects ID changes, validates the entire profile, writes transactionally, and retains an auditable recoverable prior revision. Conflicts return the current revision rather than overwriting user edits.
- `create_site_profile(profile)` validates uniqueness and persists a new profile in the canonical store.
- `delete_site_profile(site_id, expected_revision, confirm)` refuses deletion while a run is active or references are unresolved; deletion is reversible through a managed backup/archive.
- A site ID is stable identity, not an inline-editable value. Changing it is a clone/create + explicit migration operation because runs, schedules, state, and bindings reference it.
- UI sections cover identity/general, discovery, politeness, extraction strategy/order and selectors, transcript/ASR, NLP, Alpaca, bars, and EDGAR. An advanced JSON editor is acceptable as a complete fallback, but it must share server-side validation, show a diff, and never silently drop unknown fields.
- Never show or store API credentials in profile YAML. Credential presence is represented as a status; secret configuration remains host-owned.

### 4. NIP UI as a native client

Create a single typed `finaApi` transport and route the NIP dashboard through it. Keep compatibility exports for existing `narrativeApi` and `scraperApi` callers during migration, but make them thin domain namespaces over the same transport.

Expose the unified service's capabilities in native dashboard flows:

- Sources: NIP source CRUD/lifecycle/rights and worker binding alongside complete scraper profile CRUD, clone, validation, and revision conflict handling.
- Schedules: create/edit/enable/disable/delete schedules, run now, backload with dry-run and explicit execution, current run status, per-site errors and next-run visibility.
- Evidence/episodes: scraper-native transcript discovery, local ASR jobs, NIP event ingestion, exact source/event navigation, extraction provenance, and job diagnostics.
- Entities/Radar/Graph/Claims/Theses: query projections, see readiness and source tiers, trigger supported rebuild/extraction jobs, and retain NIP's review/gating rules.
- Advanced operations: expose the remaining supported scraper and NIP MCP tools through a schema-driven tool catalog rather than hiding backend features that have no dedicated page yet. Tool execution must show the schema/inputs, confirmation requirements, result, and structured errors.

Immutable means append-only evidence/history where the data model requires it; it does not mean configuration is hidden or uneditable. NIP evidence, review audit, and versioned theses remain governed by existing immutability/gating rules.

### 5. Runtime and compatibility migration

1. Extract NIP runtime/MCP construction into reusable library modules and make the existing NIP command/server a compatibility adapter, not a second long-term runtime.
2. Integrate those NIP modules into the `fina-scraper` executable and expose one unified catalog. Start/stop this binary once in Tauri; route RIGA and the Narrative UI through it. Retain the old NIP URL/command only as a temporary compatibility adapter if needed.
3. Support both stdio and Streamable HTTP through the same host/config/store initialization. Add one `runtime:prepare` build path that builds/packages only the unified product sidecar; remove `nip-engine` binary packaging and startup after compatibility tests pass.
4. Switch dashboard calls to the unified transport; deprecate the separate NIP and scraper transport implementations, then remove them only after desktop, dev HTTP, packaged, and stdio integrations pass.
5. Do not migrate or replay existing lake rows automatically. Provide explicit, dry-run-first import/replay operations with idempotency, checkpoints, and visible batch limits.

## Security, reliability, and data rules

- NIP rights confirmation and remote-provider consent remain mandatory. Scraper profile edits do not create NIP source approvals or worker bindings.
- Validate full profiles with strict unknown-field rejection and existing domain constraints; additionally bound document size, lists, selector lengths, URLs, numeric ranges, and resource-consuming ASR settings.
- Use optimistic concurrency (revision hash), database transactions/auditable revisions, and recovery tests. If YAML import/export is offered, never follow or overwrite a symlinked file.
- Single-run locks and single-writer rules remain enforced. Job IDs and idempotency keys are stable across retry; active jobs and last errors are queryable.
- Separate scraper worker output limits from NIP ingestion acceptance limits. Responses report total discovered, returned, accepted, truncated, and replayable counts separately.
- Keep storage paths host-controlled. MCP callers cannot select arbitrary paths, executables, environment variables, or lake directories.

## Testing plan and acceptance criteria

### Unit and contract tests

- Full `SiteConfig` JSON/YAML round trips for every `SiteKind`, optional blocks, defaults, and unknown-field rejection.
- Validation errors include stable field paths and do not write files.
- Profile create/read/update/delete, revision conflict, ID immutability, malformed config, symlink refusal, backup recovery, atomic-write failure, and concurrent save behavior.
- MCP tool list includes all scraper and NIP namespaces exactly once; compatibility aliases match; every tool accepts valid schema examples and rejects unknown fields/invalid bounds.
- stdio JSON-RPC stdout remains clean; Streamable HTTP initialize/list/call/session behavior is correct; both transports return equivalent results.
- Job lock, cancellation, retry/idempotency, max_items/truncation and no-implicit-replay behavior.

### Integration tests

- Start the unified service against a temporary lake and fixture RSS/HTML/podcast endpoints.
- Create/edit/validate a full worker profile, run it, observe a run ID/result, query its evidence, and verify transcript selector → HTML-to-Markdown normalization → ASR fallback order/provenance.
- Create a NIP source, explicitly approve rights, bind it to the worker, manually run acquisition, poll the job, and verify source/event provenance, claims/entities and no duplicate ingestion.
- Verify failed schedules/runs show their actual worker diagnostics; disabled unrelated profiles do not inflate site-scoped skip counts.
- Confirm every module reads/writes through the one canonical store and schema; compatibility routes do not create a parallel store or duplicate records.
- Exercise desktop startup/shutdown, sidecar packaging, RIGA registration, and dev proxy routing against the unified endpoint.

### UI tests

- Complete profile editor for every site kind, advanced JSON round-trip, schema diagnostics, unsaved-change warning, revision conflict reload, and confirmation before archive/delete.
- Source prefill/binding/rights flow, schedule CRUD/manual run/backload dry-run, run-progress/error panels, transcript/ASR controls, event navigation, and entity/graph rebuild prerequisites.
- MCP tool catalog groups and edits all non-destructive input fields, warns/asks for explicit confirmation on destructive/high-impact mutations, and renders structured errors/results.

### End-to-end acceptance

- One command launches one `fina-scraper` backend for both development and packaged desktop; the NIP UI and RIGA use one endpoint/transport.
- `fina-scraper mcp --transport stdio` and `fina-scraper mcp --transport streamable-http` expose the same unified NIP + scraper tool catalog, with no `nip-engine` process required.
- From the NIP UI: create/edit a worker profile; validate and save; create/approve/bind an NIP source; run now; observe job outcomes; inspect the original event and transcript; query entities/claims/graph; and edit schedules without a second backend endpoint.
- Existing run/evidence artifacts are preserved. No user data is automatically replayed during the migration.

## Implementation sequence

1. Establish a baseline of the last known-good NIP UI flows and backend contracts from git history. Add regression coverage for one-item acquisition, high-volume sync, job progress, transcription, extraction, entity/claim generation, graph/thesis visibility, and schedule execution before changing ownership.
2. Inventory both schemas, stores, IDs, indexes, retention, and provenance. Design one canonical schema/store and a data-preservation/migration plan; do not auto-import, replay, or re-acquire existing data. Keep source/profile edits separate from rights approval and acquired evidence.
3. Refactor NIP domain services, handlers, and storage into reusable modules and restore them as the working baseline. Integrate scraper profile/discovery/acquisition behavior into these modules instead of maintaining a second business-logic stack. Implement an explicit, dry-run-first migration only if existing records truly need conversion.
4. Build one `fina-scraper` runtime/MCP host with one set of handlers/schemas, one canonical store, and equivalent stdio/Streamable HTTP transports. Add contract tests before switching UI calls. The current IPC bridge is temporary; remove dual dispatch once this host is ready.
5. Make Tauri and development/package scripts start only that sidecar. Route the Narrative UI and RIGA through its API. Keep compatibility aliases temporarily, but make them call the same implementation/store.
6. Restore and verify the NIP end-to-end UI first, then expose editable site configuration and add scraper-driven entities, narratives, sentiment, and trading research features. Add schedule/profile CRUD and advanced tools without regressing existing acquisition/transcription flows.
7. Run migration, contract, integration, desktop, frontend, dev HTTP, packaging, and end-to-end tests. Remove `nip-engine`, duplicate persistence/schema code, and obsolete sidecar startup only after all acceptance tests pass; report any migration risk without deleting user data.
