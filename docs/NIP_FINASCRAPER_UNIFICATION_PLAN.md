# NIP + fina-scraper Unification Plan

## Goal

Make fina-scraper the single user-facing backend/sidecar for the Narrative Intelligence Product (NIP) and scraper capabilities. The NIP dashboard must use one typed native API and one MCP catalog, and every supported scraper profile capability must be inspectable and editable from the dashboard. Both MCP stdio and Streamable HTTP transports must expose the combined service.

This is a backend/API unification, not a merger of unlike data semantics. NIP remains authoritative for canonical source/event/claim/thesis records; fina-scraper remains authoritative for scraper site profiles, scrape runs, and its temporal evidence lake. NIP's DuckDB store and fina-scraper's Parquet/state stores remain separate, with explicit adapters for cross-domain ingestion and provenance.

## Current state and concrete gaps

- `crates/nip-domain`, `crates/nip-store`, and `crates/nip-engine` are in the fina-builder Cargo workspace. `nip-engine` owns the NIP MCP server and is shipped as a separate `nip-engine` sidecar.
- `modules/fina-scraper` is a separate Cargo workspace/submodule with its own MCP server. It already supports stdio and Streamable HTTP, and has an internal `nip_acquire` adapter.
- Tauri starts the NIP HTTP service and the UI uses a NIP Tauri MCP command. Scraper calls have a distinct HTTP-only transport. In production desktop mode that can leave the scraper endpoint without a host, and the UI has to reconcile two error/availability domains.
- fina-scraper profile reads expose a partial projection; profile writes only support a small set of podcast fields. The real `SiteConfig` also includes site kind, base URL, enabled/full-text, discovery URLs, complete politeness, extraction strategies/selectors/link handling, NLP, Alpaca, bars, and EDGAR configuration. Non-podcast profiles are read-only in the UI.
- Scraper schedule records, manual run, backload, lake queries, transcript tools, and NIP's source/acquisition/transcription/claim/graph/thesis/video tools are exposed across different MCP services and uneven UI pages.
- A run limit is a cap on the response adapter, not an ingestion/replay policy. The unified API must report truncation explicitly and must never silently replay already-processed data.

## Target architecture

### 1. One host, two domain modules

Create one `fina-scraper` executable that owns the product-facing MCP server and lifecycle. Its MCP host serves both domains; there must not be a second `nip-engine` product sidecar or a separately addressable NIP MCP service in the final state. The product UI and external MCP clients address only `fina-scraper`. Keep code boundaries explicit:

- `scraper::*`: profiles, discovery, extraction, normalization, ASR integration, deduplication, scheduling, run records, and scraper evidence queries.
- `nip::*`: canonical source/event/claim/transcript/thesis/video records, consent/provider policy, graph and narrative derivations, and NIP storage.
- `integration::*`: versioned ingestion, provenance, ID mapping, worker/source bindings, and cross-domain read models.
- `host::*`: MCP catalog, stdio/Streamable HTTP, Tauri lifecycle/desktop IPC, configuration resolution, health/readiness, logs, and job supervision.

The final build must produce and package a single `fina-scraper` binary. Re-home the NIP domain/store/handler code into reusable library modules consumed by that binary, or move the fina-scraper crate into the shared workspace if that yields a cleaner dependency direction; do not retain two independently initialized servers. Keep code ownership boundaries explicit, avoid duplicate implementations, and do not collapse the two stores. During migration only, `nip-engine` may remain as a deprecated compatibility launcher that delegates to the shared library/host; remove its binary, build/package entries, and runtime ownership once compatibility and data-path tests pass. This decommissioning must not delete, relocate, or replay existing user data.

### 2. One MCP catalog and transport contract

Expose one stable namespaced catalog over both `stdio` and `streamable-http`:

- Preserve scraper and NIP operation identity with explicit prefixes/namespaces so names such as `list_transcripts`, `query_claims`, and profile tools cannot collide.
- Keep compatibility aliases for current clients during migration; advertise aliases as deprecated and test that they return equivalent typed results.
- Add `service_capabilities`/health output that identifies supported tool namespaces, versions, storage readiness, profile schema version, and configured optional capabilities (ASR, local LLM, embeddings, video).
- Every mutation has a typed input, bounded size, validation, explicit conflict/error codes, and idempotency behavior where applicable. Writes that can overwrite configuration use revision hashes. Destructive operations require an explicit confirmation field and exact target ID.
- Both transports use the same handlers and schemas; stdio logs only to stderr. Streamable HTTP binds loopback by default, uses strict host/origin policy, and does not expose arbitrary filesystem paths or secrets.

### 3. Complete scraper configuration management

The canonical editor contract is a complete versioned `SiteConfig` JSON document, validated by the same Rust type/validator used before runs. YAML remains the persistent file format.

- `get_site_profile(site_id)` returns the complete configuration, immutable identity, revision hash, profile schema version, and validation diagnostics.
- `validate_site_profile(profile)` performs no write and returns field-path diagnostics.
- `save_site_profile(site_id, expected_revision, profile)` performs a complete replacement, rejects ID changes, validates the entire profile, creates a recoverable backup, and atomically replaces the YAML. Conflicts return the current revision rather than overwriting user edits.
- `create_site_profile(profile)` validates uniqueness and persists a new profile.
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
- Use optimistic concurrency (revision hash), backup, write-to-temp + atomic rename, and recovery tests. Never edit a symlinked profile.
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
- Confirm NIP and scraper stores remain independently readable and one writer cannot corrupt either.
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

1. Lock the complete configuration contract and test matrix; implement full-profile read/validate/save and site CRUD safely.
2. Build the unified MCP host/catalog with namespaced dispatch and dual transports; add contract/integration coverage before switching UI calls.
3. Move desktop runtime ownership to the unified host and route RIGA plus the Narrative UI through it.
4. Replace the limited worker editor with all-schema editing and add profile CRUD, schedule operations, and a schema-driven advanced tool catalog.
5. Implement remaining native UI surfaces and end-to-end flows; run focused tests, all relevant Rust workspace/submodule tests, frontend tests/build, dev HTTP smoke, and packaged sidecar checks.
6. Deprecate/remove old endpoints only after compatibility tests pass; report any scope that cannot safely be completed without breaking stored state.
