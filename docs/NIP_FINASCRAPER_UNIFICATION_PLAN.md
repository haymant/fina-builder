# NIP + fina-scraper Unification Plan

## Goal

Completely overhaul/revamp the product around NIP's proven capabilities and fina-scraper's explicit site/source configuration and acquisition strengths. Preserve NIP's useful behavior—item-by-item podcast acquisition, high-volume sync, transcription, entity/claim generation, graph and thesis workflows—while making entity, narrative, sentiment, feature engineering, hypothesis generation, and algorithmic-trading research first-class. Redesign the backend, data model, MCP/API contract, runtime, and user journey together; do not keep patching the split architecture with more adapters. The destination is one `fina-scraper` sidecar, one canonical store, one schema, one API, and one MCP catalog over stdio and Streamable HTTP.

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

The final build must produce and package one `fina-scraper` binary. Re-home or refactor NIP behavior and storage into reusable modules consumed by it, and absorb the useful scraper profile/acquisition/analysis behavior into those same contracts. Choose one canonical schema and store; do not merely wrap old NIP and scraper tool handlers or keep both persistence systems behind adapters. Avoid a long-lived compatibility sidecar/API; if a temporary cutover shim is required, it must delegate to the new implementation/store and be removed as part of the cutover. Remove the old NIP binary, duplicate schema/store, build/package entries, and runtime ownership only after the Playwright journey passes. Never delete existing user data; never automatically replay/re-acquire history.

### 2. One MCP catalog and transport contract

Expose one stable namespaced catalog over both `stdio` and `streamable-http`:

- Preserve scraper and NIP operation identity with explicit prefixes/namespaces so names such as `list_transcripts`, `query_claims`, and profile tools cannot collide.
- Define a clean, versioned catalog for the revamped product. Preserve an old operation only when it is part of the desired user capability, not merely to keep the old API shape; any cutover shim must be temporary and must call the new implementation/store.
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
- Never show or store API credentials in source/site configuration. Credential presence is represented as a status; secret configuration remains host-owned.

### 4. NIP UI as a native client

Create one clean, typed `finaApi` contract and route all dashboard features through it. Replace the current `narrativeApi`/`scraperApi` split as part of the overhaul; temporary adapters may ease implementation sequencing but are not part of the delivered architecture.

The primary user journey is deliberately short and has no separate “map scraper source into NIP” workflow:

1. Create/edit/archive a source/site profile in one unified catalog. Source identity, acquisition settings, rights/consent metadata (when applicable), and extraction/transcript strategy are visible together.
2. Create/edit/enable/disable/delete a scheduled worker, select one or more source/site profiles, configure cadence and acquisition limits, and trigger it now when needed. Show per-site progress and diagnostics without making unrelated rows appear to run.
3. From acquired events, build narrative features in the dashboard: transcription where needed, entities, sentiment, Radar, timeline, graph, claims, hypotheses, and reusable feature sets. Show readiness, provenance, progress, and actionable errors at each stage.
4. Use those features in the R&D dashboard to run reproducible experiments, feature ablations, and A/B comparisons; report dataset/time range, feature versions, metrics, and artifacts so results can be inspected and repeated.

Rights and provider consent requirements remain enforced, but must be handled as part of source setup or the relevant operation, not as a separate NIP mapping journey. Existing NIP workflows should be reached through this simpler path, not hidden behind compatibility pages.

Expose the unified service's capabilities in native dashboard flows:

- Source/site catalog: unified CRUD, bulk import/create/edit/archive, clone, validation, revision conflict handling, and explicit native-transcript/ASR strategy.
- Scheduled workers: create/edit/enable/disable/delete, select profiles, configure cadence, run now, monitor per-profile outcomes, and inspect next-run/errors. No extra source-to-NIP mapping step.
- Evidence/episodes: event navigation, transcript discovery, local ASR only when needed, extraction provenance, and per-item/batch diagnostics.
- Narrative feature building: entities, sentiment, Radar, timeline, graph, claims, hypotheses, and reusable/engineered features with version/readiness status and source provenance.
- R&D: select a time-bounded dataset and feature set; run a baseline experiment, ablations and A/B comparisons; inspect metrics, artifacts, and reproducibility metadata. The E2E path uses simulation/paper research only, never live orders.
- Advanced operations: expose the remaining supported scraper and NIP MCP tools through a schema-driven tool catalog rather than hiding backend features that have no dedicated page yet. Tool execution must show the schema/inputs, confirmation requirements, result, and structured errors.

Immutable means append-only evidence/history where the data model requires it; it does not mean configuration is hidden or uneditable. NIP evidence, review audit, and versioned theses remain governed by existing immutability/gating rules.

### 5. Rebuild and cutover strategy

1. Treat this as a vertical product rebuild: first settle the unified entities, journeys, canonical schema/store, and MCP/API contract; then implement the end-to-end slices against that target rather than extending the current dual-server bridge.
2. Reuse NIP algorithms/domain logic where sound, but rework its server/runtime and UI integration so it is native to the single `fina-scraper` executable. Rework scraper features into the same schema, service layer, and UI; do not preserve duplicate stores/APIs for compatibility.
3. Build one binary and one Tauri/development/package lifecycle. Stdio and Streamable HTTP are two transports for the same handlers/store, not separate services. Remove the current dual dispatch and stop starting/packaging `nip-engine` at cutover.
4. Replace the current source→worker→mapping journey with the unified source/site CRUD → scheduled worker CRUD/acquisition → narrative feature building → R&D experiment flow. Retire obsolete screens/APIs rather than indefinitely maintaining parallel flows.
5. Preserve existing user data. Do not automatically replay or re-acquire history. If schema conversion is needed, build an explicit dry-run-first, checkpointed, idempotent migration/export-import utility and test it on copied fixtures before offering it against user data.

## Security, reliability, and data rules

- Applicable rights confirmation and remote-provider consent remain mandatory and are integrated into source setup or operation execution; no separate source-to-NIP mapping ceremony is introduced.
- Validate full profiles with strict unknown-field rejection and existing domain constraints; additionally bound document size, lists, selector lengths, URLs, numeric ranges, and resource-consuming ASR settings.
- Use optimistic concurrency (revision hash), database transactions/auditable revisions, and recovery tests. If YAML import/export is offered, never follow or overwrite a symlinked file.
- Single-run locks and single-writer rules remain enforced. Job IDs and idempotency keys are stable across retry; active jobs and last errors are queryable.
- Report discovery, acquisition, transcript, feature-build, returned, accepted, and truncated counts distinctly, without presenting response caps as ingestion limits or silently replaying already processed items.
- Keep storage paths host-controlled. MCP callers cannot select arbitrary paths, executables, environment variables, or lake directories.

## Testing plan and acceptance criteria

### Targeted contracts

- Full canonical source/site schema round trips for every supported site kind, optional blocks, defaults, and unknown-field rejection; test YAML round trips only if explicit import/export compatibility remains supported.
- Validation errors include stable field paths and do not mutate the canonical store.
- Profile create/read/update/archive, revision conflict, ID immutability, malformed config, transaction rollback, revision recovery, and concurrent-save behavior.
- Unified MCP tool list contains each new operation exactly once; every tool accepts valid schema examples and rejects unknown fields/invalid bounds.
- stdio JSON-RPC stdout remains clean; Streamable HTTP initialize/list/call/session behavior is correct; both transports return equivalent results.
- Job lock, cancellation, retry/idempotency, max_items/truncation and no-implicit-replay behavior.

These checks support the end-to-end flow; they are not a substitute for the Playwright acceptance path below or a separate broad regression-suite project.

### Playwright end-to-end acceptance (primary)

The Playwright journey is the main proof of product behavior. Run it in a disposable unified store with deterministic fixture websites, RSS/audio/transcript content, and a simulation-only R&D dataset. It must exercise the actual dashboard and one unified sidecar—not mocked API calls or a facade over two live backends.

1. Create, read, update, and archive/delete a single source/site through the UI; verify edits persist, revisions/errors are understandable, and relevant profile settings (selectors, native transcript, ASR fallback, cadence constraints) are reflected in acquisition.
2. Use the bulk workflow to create/import 30–50 distinct site profiles in one operation. Validate before commit, report row-level errors/duplicates, confirm all successful records in the table via search/filter/pagination, then bulk-edit/disable/archive a selected subset and verify the remaining records are unchanged.
3. Create and CRUD scheduled workers that target selected profiles; schedule fixture-backed acquisitions, trigger a worker immediately, observe queued/running/complete/partial/failed status and per-site diagnostics, and verify only the selected worker/profile controls show running state.
4. Verify acquired events link to their exact source and original item. Use native transcripts when present; otherwise start local transcription, observe its job/result, and ensure the UI does not attempt duplicate feed acquisition.
5. Build the narrative features from those events through UI actions: entities and sentiment, Radar, timeline, graph, claims, hypotheses, and engineered feature sets. Verify progress/errors, provenance back to events, persisted result counts, and that refreshing/navigating does not lose the results.
6. Open the R&D dashboard, select the generated features and a bounded fixture dataset/time range, run a baseline experiment, run feature ablation(s) and an A/B comparison, and assert runs, metrics, feature versions, and artifacts are inspectable and reproducible. Keep this flow simulation/paper-only; never submit live orders.
7. Assert the desktop/dev runtime starts one `fina-scraper` sidecar, every UI operation reaches the one canonical schema/store, and there is no required `nip-engine` process or cross-backend source mapping.
8. Keep data safety explicit: tests use disposable fixtures; they must not replay, migrate, overwrite, or re-acquire the user's existing history.

## Implementation sequence

1. Inspect the last known-good NIP behavior and product lessons from history, then define the new information architecture and encode the requested complete journey as Playwright E2E acceptance. Do not spend this phase building a separate broad regression suite or trying to preserve every old UI/API shape.
2. Inventory both schemas, stores, IDs, indexes, retention, and provenance. Design one canonical schema/store and a data-preservation/migration plan; do not auto-import, replay, or re-acquire existing data. Represent source configuration, applicable rights status, and acquired evidence as related but distinct records in the one schema; do not introduce a separate mapping/approval workflow unless a policy actually requires that specific action.
3. Implement the new canonical schema/store and unified `fina-scraper` runtime/API, porting only the NIP and scraper capabilities that support the agreed product journey. The current IPC bridge is temporary scaffolding and must be replaced, not expanded.
4. Rebuild the UI around source/site CRUD → worker/schedule CRUD → narrative feature building → R&D experiments. Include full site profiles, batch operations, per-site job status, conditional transcription, and reusable feature/experiment definitions.
5. Cut over Tauri, development, packaging, and RIGA to start/use only the unified sidecar. Remove old split transports, old duplicated surfaces, and `nip-engine` startup/package outputs; do not retain compatibility aliases as a second product contract.
6. Verify NIP's proven acquisition/transcription/analysis capabilities within the redesigned end-to-end flow, then extend entity, sentiment, Radar, timeline, graph, claims, hypotheses, and trading research features without reintroducing old mappings or backend boundaries.
7. Run the Playwright end-to-end journey against the unified sidecar and disposable store, plus only the targeted contract/build checks needed to diagnose failures. Remove `nip-engine`, duplicate persistence/schema code, and obsolete sidecar startup only after the full journey—including downstream R&D ablation/A-B tests—passes; report migration risk without deleting user data.
