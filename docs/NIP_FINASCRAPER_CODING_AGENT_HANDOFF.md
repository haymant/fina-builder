# Coding-Agent Handoff: Complete the NIP + fina-scraper Unification

> **Status at checkpoint:** Incomplete. Do not claim the merge, launcher/UI cutover, or acceptance journey is complete. The only newly verified increment is canonical site-profile persistence plus focused health/profile HTTP-handler tests. The required non-skipped Playwright journey has not run or passed.

## Self-contained task prompt

You are taking over the implementation of the unified NIP + fina-scraper product in `/Users/zhaoli/bot/fina-builder` on the user's Mac. Continue from the current working tree; do not reset, overwrite, or discard existing edits. Your mission is to restore the previously working NIP user capabilities while adding fina-scraper's explicit site configuration and narrative/R&D capabilities, by consolidating them into **one executable, one application service graph, one canonical DuckDB/schema, one typed API, one MCP catalog, and one UI transport**. This must be a true in-process consolidation, not a facade/proxy over `nip-engine` and fina-scraper as two active backends.

The approved architecture, API/MCP contract, and Playwright acceptance criteria are specified in:

- `modules/fina-scraper/AGENTS.md` (always-on repository instructions and safety rules)
- `docs/NIP_FINASCRAPER_UNIFICATION_PLAN.md` (product architecture and journey)
- `docs/FINA_UNIFIED_API_MCP_SPEC.md` (normative endpoint/tool/record contracts)
- `modules/fina-scraper/docs/IMPLEMENTATION_PLAN.md`
- `modules/fina-scraper/docs/TESTING_PLAN.md`

Read these files and the relevant root/submodule `AGENTS.md` files before implementation. Inspect recent history and both repositories' current status first. Keep unrelated edits intact.

## Background and product outcome

Before the scraper integration, NIP supported the core user journey: acquire podcast items individually or in large batches; discover/use transcripts; transcribe locally when needed; persist events and provenance; produce claims, entities, graphs, narrative/thesis outputs; and expose results in the dashboard. The dual-backend integration fragmented ownership and caused real user-facing failures: source create/edit/delete inconsistencies, missing source options, incomplete transcript extraction, duplicated or misleading run-state UI, worker/schedule errors, missing downstream narrative artifacts, and sidecar startup/lock conflicts.

The desired simplified user journey is:

1. Manage complete source/site profiles in one catalog, including bulk creation of 30–50 distinct sites, validation, edit/revision conflict, and archive.
2. Manage scheduled workers against selected profiles; create/edit/enable/disable/archive, run now, and show job state and actionable **per-site** diagnostics.
3. Acquire deterministic/local-fixture evidence into canonical events with stable source/item identity and provenance. Prefer full native transcripts; invoke local ASR only when a suitable transcript is unavailable or explicitly replaced. Convert extracted HTML to clean Markdown before narrative processing.
4. Build and inspect entities, sentiment, Radar, timeline, graph, claims, hypotheses, and engineered/reusable features from selected events. Persist outputs and provenance and navigate back to original events.
5. In the R&D UI, run a reproducible simulation-only baseline, feature ablation, and A/B comparison on a bounded fixture dataset. Never place live trades or orders.

The final desktop and `dev_http` experience must start/use only the unified `fina-scraper` runtime. No source-to-NIP mapping/approval detour should be required except an explicitly applicable rights/consent action. Do not remove old NIP behavior merely because a scraper implementation exists; port/refactor NIP behavior into the shared service/store first.

## Hard principles and data-safety rules

- `fina-scraper` is the final single executable and owns one in-process service graph, one schema/store, and one host lifecycle. Do not retain `nip-engine` as a required process or create a forwarding facade.
- NIP's existing DuckDB/schema is the canonical product store. Scraper YAML inventories, SQLite run state, Parquet outputs, and per-site schedule files are explicit import/export/archive formats only—not live authorities.
- **Never auto-import, seed, migrate, replay, or reacquire user history at startup.** Any migration must be a separate explicit operation, dry-run-first, inventory/hash/count validated, checkpointed, idempotent, and tested on copied fixtures. Do not open or alter the user's lake/database for tests.
- All tests use fresh disposable DuckDB paths and deterministic local fixtures. Do not contact live TTU; do not use live credentials, execute trades, or send orders.
- Do not delete caches or user data. The user explicitly declined cache deletion and later freed disk space manually. Preserve all current caches, including `.npm-cache/`.
- Do not stop services/processes without authorization. A prior process observation showed a desktop `nip-engine` holding the user's DB, but that PID is historical; re-check before any lifecycle action. A process-list command was denied by local policy at the latest checkpoint; no process was stopped.
- Use the system Rust toolchain on this Mac (observed Rust/Cargo 1.99.0). Rust 1.100 was requested only for cloud-VM work; do not switch environments.
- Stdio MCP must emit JSON-RPC only on stdout; diagnostics go to stderr. Streamable HTTP binds loopback by default and enforces strict host/origin policy. MCP callers cannot choose store paths, executables, environment variables, or secrets.
- Preserve provenance, consent/rights, point-in-time semantics, idempotency, append-only histories where required, and explicit safe/actionable failures. Never silently treat response truncation as ingestion policy.
- Follow the submodule's change-control rule: amend `docs/IMPLEMENTATION_PLAN.md` and `docs/CHANGELOG.md` first for scope/architecture changes. `tests/EVIDENCE.md` is append-only. Keep `.agents/skills/` and `.claude/skills/` identical if tool catalog changes.
- User's standing delivery instruction is to inspect history and commit/push intended fixes. Do not commit or push incomplete/unverified work; after acceptance passes, review the exact staged diff and commit/push only intended changes, preserving unrelated work.

## Verified state at checkpoint (2026-12-02)

### Recent history / repository state

- Root repository branch is `main` at `c2e0a93` (`Draft unified FINA API and schema foundation`), tracking `origin/main` at the time inspected. Recent history was reviewed.
- fina-scraper submodule is at `4404dd5` (`Expose complete scraper profile management via MCP`), tracking its origin branch at the time inspected.
- Root has existing modified files: `crates/nip-engine/src/main.rs`, `crates/nip-store/src/lib.rs`, `modules/fina-scraper` (submodule changes), `modules/rehab-video-maker` (unrelated; preserve), and `playwright/unified-narrative-overhaul.spec.ts`; `.npm-cache/` is untracked and must be preserved.
- fina-scraper submodule has edits in `AGENTS.md`, `Cargo.lock`, `crates/fina-scraper/Cargo.toml`, `crates/fina-scraper/src/mcp.rs`, `docs/CHANGELOG.md`, `docs/IMPLEMENTATION_PLAN.md`, `docs/TESTING_PLAN.md`, and `tests/EVIDENCE.md`. Do not reset/revert these as a shortcut.
- Disk was recently reported with about 62 GiB free after the user manually freed space. Earlier builds hit disk exhaustion. Never clean caches to address space.

### Already implemented and checked

- v25 DuckDB migration `crates/nip-store/migrations/0025_fina_unified_runtime.sql` adds canonical site-profile/current-revision tables plus worker/job/feature/research foundation tables. Migration is additive and creates no source/profile/worker records or imports.
- Root `nip-store` has `FinaSiteProfile` persistence. Profile revisions and current profile write atomically; optimistic revision conflicts are rejected; current profile must reference an existing `nip_sources` row.
- fina-scraper has a shared `Arc<Mutex<Store>>` within `run_mcp`, canonical list/get/save helpers, and Axum routes `/api/v1/health`, `/api/v1/site-profiles`, and `/api/v1/site-profiles/{source_id}`. The MCP profile handlers call those canonical helpers.
- The health test asserts runtime `fina-scraper`, store readiness, and schema version 25. The profile handler test uses a disposable DuckDB and checks list/get/save, the TTU fixture profile selector, successful revision change, stale revision conflict, and missing profile.
- The test name is slightly broader than its body: it exercises the HTTP handlers and shared helper functions; it does **not** yet execute JSON-RPC `tools/list`/MCP `tools/call` end-to-end.
- TTU Playwright draft was corrected to configure a coherent local podcast/feed/profile and to require the expected episode plus the full native transcript marker. Playwright discovery previously found one test, but discovery is not execution.
- Static checks passed after the latest health-test assertion: `rustfmt --edition 2021 --check modules/fina-scraper/crates/fina-scraper/src/mcp.rs`, root `git diff --check`, and submodule `git diff --check`.
- Exact disposable-store tests passed: `cargo test -p nip-store canonical_site_profile_saves_revision_history_and_rejects_stale_updates -- --nocapture` (1 passed); `cargo test --manifest-path modules/fina-scraper/Cargo.toml canonical_profile_mcp_and_http_handlers_share_revisioned_duckdb_store -- --nocapture` (1 passed). An earlier `cargo test -p nip-store fina_site_profile -- --nocapture` matched zero tests and is not a pass.
- These precise results were appended to `modules/fina-scraper/tests/EVIDENCE.md`.

### Remaining known blockers (must not be obscured)

- Source and site profile are not one transactional aggregate. Create/update/archive semantics for identity + rights + complete profile are missing from canonical APIs; profile save only works for an already-existing NIP source.
- Worker/schedule/job tables exist in migration, but canonical typed Store/service APIs and UI/HTTP/MCP CRUD/run/progress are missing.
- Current fina-scraper MCP surface still includes old YAML-backed site operations (including legacy partial edit/create/archive paths); this can make writes invisible to the canonical profile list. Remove or replace these live YAML operations only as their canonical counterparts are implemented. Do not leave mixed authorities.
- The HTTP surface is only health and profile routes plus `/mcp`, not the normative `/sources`, bulk validate/upsert, workers, jobs, events, transcripts, narrative, feature-set, and research routes. The catalog has not yet been rebuilt to the namespaced unified catalog in the spec.
- `main.rs` MCP startup still calls `require_lake_dir()` and builds config around legacy `NIP_LAKE_DIR`. Keep any legacy lake operations explicit and host-controlled, but make the canonical database configuration coherent and avoid requiring a second runtime or conflicting DB ownership.
- `scripts/dev-http.mjs` still launches `nip-engine` as required and fina-scraper as optional. Tauri `src-tauri/src/nip_http.rs` still starts `nip-engine`. Do not cut these over to a profile-only host.
- The dashboard still has split NIP/scraper and R&D transports; it does not dispatch all user journeys through one typed `finaApi` to one service.
- `playwright.config.ts` only starts the old TTU-shaped fixture/NIP service under `PLAYWRIGHT_NIP=on`; the unified test uses `PLAYWRIGHT_FINA_UNIFIED=on`, so it does not yet launch the exact one unified runtime plus fixture setup.
- Full journey has not passed: no verified single-site CRUD + 30–50 bulk CRUD + worker schedule/run + selected-site diagnostics + TTU full transcript + conditional transcription + narrative/provenance/navigation + R&D simulation baseline/ablation/A-B journey.
- Current compile emits warnings for unused `put` import and old YAML helper functions; decide intentionally whether helpers are test-only, explicit import/export, or obsolete, rather than suppressing warnings blindly.

## Required implementation sequence

1. **Establish clean working context:** inspect root/submodule `git status`, history, current processes, disk, project instructions, and exact current diffs. Preserve all unrelated work and caches. Rerun formatting/diff checks if files changed. Never assume an old PID is current.
2. **Finish canonical source-site aggregate:** define a typed `SourceSite` contract in shared domain/service code; include immutable source ID, display name, locator, source kind, rights/consent state, enabled/archive state, complete validated SiteConfig, revision, and timestamps. Use the existing NIP source registry and v25 profile revision tables, and implement transactional create/read/list/replace/archive with optimistic concurrency, ID immutability, audit/recovery, and clear errors. Ensure worker/event/source references remain valid. Test rollback and revision conflict on disposable stores.
3. **Implement worker/schedule/job store and service layer:** typed records, validation/bounds (1–50 source IDs), revisions, soft delete/archive, idempotency, manual trigger, per-source job items, bounded progress and safe diagnostics, cancellation/retry policies. Use the v25 tables and one store; do not implement a second DB or rely on YAML schedule files.
4. **Port the needed NIP capability layer in-process:** acquisition (item and batch semantics), canonical event/evidence/provenance, native transcript discovery, conditional local ASR, claims/entities/sentiment/graph/thesis and event navigation. Preserve existing NIP gates and provenance. Port narrative/R&D operations needed by the approved user journey. Local test adapters/fixture data must not become product facades.
5. **Expose one typed API and MCP catalog:** implement the endpoints and namespaced tools in `docs/FINA_UNIFIED_API_MCP_SPEC.md` through shared service functions, with strict schemas, bounds, revision/idempotency behavior, consistent envelopes, and equivalent stdio/Streamable HTTP results. Health/capabilities must truthfully list supported namespaces, versions, store readiness, and optional features. Do not claim capabilities that are not implemented.
6. **Cut over desktop/dev/UI only after service paths exist:** route renderer operations through one typed `finaApi`; update Tauri lifecycle/IPC and `scripts/dev-http.mjs` so exactly one `fina-scraper` product sidecar owns the canonical store. Maintain unrelated RIGA/TAC bridges as separate non-product services where appropriate; do not mistake them for a second NIP backend. Retire old dispatchers/launchers only when the unified paths replace their behavior.
7. **Wire the real Playwright acceptance setup:** one Playwright-managed fresh disposable DuckDB, one `fina-scraper` process, deterministic local TTU-shaped RSS + episode page fixture, no live TTU/network. The actual dashboard must perform the entire approved journey. No mocked renderer/API can count. Assert full transcript marker and transcript completeness, clean Markdown without `<p>` artifacts, correct event navigation/provenance, per-site worker states/diagnostics, and no unrelated rows changing to “running.”
8. **Run the primary acceptance journey non-skipped:** single source CRUD, bulk 30–50 profiles including validation and subset edits, worker/schedule CRUD and manual trigger, fixture acquisition/event evidence, native transcript or conditional local transcription, all narrative families/provenance/results after navigation/refresh, and simulation-only reproducible baseline + ablation + A/B metrics/artifacts. Assert exactly one unified product sidecar and no required `nip-engine` process/source mapping.
9. Run only targeted Rust/contract checks needed to diagnose, plus the full Playwright acceptance. Append exact command/results and blockers to `tests/EVIDENCE.md`. Review both repositories' final diffs and ensure no user data/cache changes. Then commit/push only intended files after the journey passes.

## Acceptance and exit criteria

The task is **not complete** until all of these are true:

- The dashboard runs the full non-skipped deterministic Playwright journey against one unified `fina-scraper` process and a fresh disposable DuckDB.
- All required CRUD paths work and persist across reload, including 30–50 site profiles, worker/schedule/job CRUD/trigger/progress, and narrative/research records.
- The TTU-shaped fixture acquisition selects the right feed item and extracts the full native transcript from `#player-transcript`, converts HTML to clean Markdown, and proves the result is not the preview or ASR fallback. Diagnostics are visible per site/item/job.
- Every narrative output links back to exact canonical events/content/transcript and has provenance/version/as-of metadata; UI can navigate to original event and retain outputs after refresh.
- Baseline, ablation, and A/B research runs are inspectable and reproducible and cannot execute live orders.
- Desktop and `dev_http` launch/use the single sidecar/store; renderer routes through the single typed API; no required `nip-engine` process or split NIP/scraper product catalog remains.
- Targeted Rust formatting/build/tests and relevant Playwright run pass; evidence logs exact commands/results. No test touched user data or a live TTU site; caches remain intact.
- The final diff is reviewed; unrelated modifications are preserved; intended changes are committed and pushed. Report any migration limitations without modifying existing user data.

A skipped test, test discovery, handler-only test, partial profile slice, or successful compilation does not satisfy the Playwright exit gate.
