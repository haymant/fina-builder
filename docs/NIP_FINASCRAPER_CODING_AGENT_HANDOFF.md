# Coding-Agent Handoff: Complete the NIP + fina-scraper Unification

> **Checkpoint:** 2026-12-02
>
> **Root repository:** worker/schedule/job implementation checkpoint `6def1bde28ff37a1fe4eacfe8047f0076950e7b9` is committed on `main` from base `5cee526`; this handoff follow-up pins that hash. The fina-scraper submodule checkpoint is `ad67a946e971140d370918107add3d5542725af0` on `work/unified-worker-schedule-job-api-2026-12-02`, pushed to `origin` and tracking that branch.
>
> **Important status:** The unification is **not complete**. The latest root commits provide a required unified fina-scraper HTTP/MCP host, canonical profile service plumbing, atomic source-plus-profile creation, and a substantial unified UI/Playwright contract. They do not yet provide the complete source/worker/event/narrative/R&D journey. Do not claim the acceptance journey has passed until the non-skipped unified Playwright journey runs successfully against one fresh disposable store and one `fina-scraper` process.

## Self-contained task prompt

You are taking over implementation in the `fina-builder` repository. The checkout path is machine-specific; on the Manus sandbox it is `/home/ubuntu/fina-builder`, while the original handoff was written for a Mac checkout. Continue from the current worktree. Do not reset, discard, clean, or overwrite existing edits, caches, submodule work, or user data.

Your mission is to restore NIP's proven user capabilities while incorporating fina-scraper's complete site configuration, acquisition, temporal evidence, narrative, and research capabilities into one product architecture:

- one product executable: `fina-scraper`;
- one in-process application service graph;
- one canonical DuckDB/schema for product records;
- one typed HTTP/Tauri API;
- one MCP catalog over stdio and Streamable HTTP;
- one UI transport and one desktop/dev lifecycle.

This is a true consolidation target, not a permanent proxy over two active product backends. Reuse and port sound NIP domain/store/service logic into the unified runtime. Do not remove NIP behavior merely because a scraper implementation exists; preserve it through shared service and store contracts first.

Read these documents before changing architecture or contracts:

- `docs/NIP_FINASCRAPER_UNIFICATION_PLAN.md` — target architecture, journey, safety rules, and acceptance criteria.
- `docs/FINA_UNIFIED_API_MCP_SPEC.md` — normative HTTP, Tauri, MCP, record, bounds, revision, and idempotency contract.
- `modules/fina-scraper/AGENTS.md` — submodule safety rules and current scraper boundary.
- `modules/fina-scraper/docs/IMPLEMENTATION_PLAN.md` — submodule change-control source of truth.
- `modules/fina-scraper/docs/TESTING_PLAN.md` — submodule exit criteria.
- `modules/fina-scraper/tests/EVIDENCE.md` — append-only verification record.
- Relevant root and submodule history and `git status` before implementation.

## Product outcome and required journey

The intended user journey is:

1. Create, edit, validate, bulk-create, bulk-edit, disable, and archive complete source/site profiles. Profiles include identity, locator, source kind, rights/consent metadata, discovery, politeness, extraction, transcript/ASR, NLP, Alpaca, bars, and EDGAR settings. Site identity is immutable in-place and guarded by revisions.
2. Create and manage scheduled workers targeting selected profiles. Support enable/disable/archive, cadence, run-now, bounded acquisition limits, per-site progress, per-site diagnostics, cancellation/retry policy, and idempotent jobs. One worker action must not make unrelated rows appear to be running.
3. Acquire deterministic local-fixture evidence into canonical NIP events with stable source/item identity, exact content hash, publication/ingestion/as-of timestamps, and provenance. Prefer a complete native transcript; invoke local ASR only when no suitable transcript exists or replacement is explicitly requested. Convert HTML to clean Markdown.
4. Build and inspect entities, sentiment, Radar, timeline, graph, claims, hypotheses, and engineered/reusable feature sets. Every result must preserve algorithm/version/input provenance and navigation back to canonical events.
5. Run a bounded simulation-only R&D baseline, feature ablation, and A/B comparison. Persist datasets, feature-set revisions, variants, metrics, artifacts, and reproducibility metadata. Never submit live trades or orders.

The final desktop and `dev_http` paths must use only the unified `fina-scraper` product runtime. No source-to-NIP mapping/approval detour should be required except a rights or provider-consent action that is genuinely applicable. Existing NIP gates remain mandatory, but should be integrated into the unified source or operation flow.

## Non-negotiable safety and architecture rules

- NIP's existing DuckDB/schema is the initial canonical product store. fina-scraper YAML profiles, SQLite state, Parquet outputs, and per-site schedule files are compatibility/import/export/archive inputs, not competing live product authorities.
- The final product has one `fina-scraper` executable and one service graph. Do not retain `nip-engine` as a required product sidecar or add a permanent forwarding facade.
- Do not automatically import, seed, replay, or reacquire existing user history at startup. Any migration must be a separately invoked, dry-run-first, inventory/hash/count-validated, checkpointed, idempotent operation tested on copied fixtures.
- Never delete or rewrite user data, caches, legacy lake files, or unrelated edits. Do not clean `.npm-cache`, `/tmp` contents belonging to another task, or existing data roots to make tests pass.
- All tests use fresh disposable DuckDB/lake paths and deterministic local fixtures. Do not contact live TTU, use live credentials, execute trades, or send orders.
- MCP callers cannot choose arbitrary store paths, executables, environment variables, shell commands, or secrets. Stdio stdout is JSON-RPC only; diagnostics belong on stderr. HTTP binds loopback by default and enforces host/origin policy.
- Preserve rights/consent, provenance, point-in-time visibility, revisions, append-only histories where required, idempotency, and typed actionable errors. Never interpret a response limit as an ingestion limit or silently replay records.
- Do not expose or request secrets. Alpaca credentials, if ever required by a later explicitly authorized phase, remain environment/secure-vault inputs only.
- The fina-scraper submodule currently has its own `AGENTS.md` and implementation plan. Amend its plan and changelog before scope/architecture changes; append exact verification to `modules/fina-scraper/tests/EVIDENCE.md`; keep `.agents/skills/` and `.claude/skills/` identical.

## Exact repository state at the worker/job checkpoint

### Root repository

- The implementation work in this checkpoint started from root `main` at `5cee526`. The root worker/schedule/job implementation checkpoint is `6def1bde28ff37a1fe4eacfe8047f0076950e7b9`; this follow-up handoff commit records its exact hash. The exact submodule commit is `ad67a946e971140d370918107add3d5542725af0`.
- Recent relevant root commits, newest first:
  - `792ff2c` — adds schema 26 canonical source/profile archive lifecycle, archive API/MCP handlers, verification evidence, and the archive handoff update; submodule archive checkpoint is `396f4e9`.
  - `48277f7` — atomically creates a NIP source, first profile revision, and current profile row; advances the fina-scraper submodule pointer to its matching creation checkpoint.
  - `0bfeaa6` — makes `dev-http` start the required unified fina-scraper host on port 8794, removes normal nip-engine startup, and routes compatibility MCP paths to that host.
  - `e71d4de` — adds NIP-owned profile list/get/save service methods and strict profile MCP tools.
  - `e196901` — adds canonical `FinaSiteProfile` persistence, revision conflict tests, nested startup-error details, and tightens the unified Playwright transcript assertions.
  - `c2e0a93` — adds migration `0025_fina_unified_runtime.sql`, the draft unified API/MCP specification, and the unified Playwright journey.
  - `8b622b7`, `b41a35c` — revise the consolidation plan and define the one-runtime target.
  - `04777d4` — adds unified transport/desktop scaffolding, but it remains transitional.
- The root worktree has unrelated pre-existing `modules/rehab-video-maker` and `.npm-cache/` changes. Preserve both; do not clean, stage, or delete them.
- The `modules/fina-scraper` implementation branch for this checkpoint is `work/unified-worker-schedule-job-api-2026-12-02`, based on `396f4e9` (`Add canonical source profile archive lifecycle`) and now committed at `ad67a946e971140d370918107add3d5542725af0`. That commit was pushed to `origin/work/unified-worker-schedule-job-api-2026-12-02`, which is the branch's upstream.
- `modules/riga` and the other submodules are clean at the committed root pointers. Do not broaden this task into submodule reconciliation.

### Implemented root foundation

- Migration `crates/nip-store/migrations/0025_fina_unified_runtime.sql` adds destination tables for site profiles/revisions, workers, jobs, feature definitions/values/sets, and research foundations. It is additive and does not import or create user records.
- `crates/nip-store/src/lib.rs` now has `FinaSiteProfile` read/list/save methods. Save validates basic identity/kind/schema/JSON bounds, requires an existing `nip_sources` row, writes the profile revision and active row atomically, and rejects stale revision hashes.
- Focused root store coverage verifies profile revision history, atomic updates, and stale-update rejection on a disposable DuckDB. This is persistence foundation only; it is not the complete source/profile aggregate.
- The current implementation checkpoint adds NIP-owned `NipService` profile list/get/save methods and strict MCP tools (`list_site_profiles`, `get_site_profile`, `save_site_profile`). The write path maps stale revisions, missing canonical sources, and invalid profiles to typed actionable errors and does not write scraper configuration or legacy lake files. `cargo check -p nip-engine`, the profile store test, and the full `nip-engine` library suite pass; this does not close the aggregate or unified-runtime blockers below.
- The local `48277f7` checkpoint adds `Store::create_fina_source_site`, which transactionally creates the canonical NIP source, immutable first profile revision, and current profile row. Duplicate creation is rejected without changing the existing aggregate. The live `create_site_profile` path in the checked-out scraper checkpoint uses this operation; the former YAML create helper is compatibility-test-only. Focused disposable profile/create tests and the full `nip-store` library suite passed at that checkpoint; broader workspace and E2E results remain bounded by the limitations recorded in the submodule evidence.
- The archive checkpoint adds additive migration 26 (`archived_at`) and `Store::archive_fina_source_site`. Archive requires explicit confirmation and the current revision, disables the profile, marks the NIP source removed through the registry overlay, removes podcast subscription state, and retains identity, revisions, events, and transcripts. The canonical scraper exposes this as MCP `archive_canonical_site_profile` and HTTP `POST /api/v1/site-profiles/{source_id}/archive`; profile records include `archived_at`. The legacy YAML archive helper remains compatibility-only. Disposable archive coverage and the complete `nip-store` library suite pass (53 tests).
- The worker/schedule/job persistence slice adds schemas 27–28: worker mutation idempotency and append-only effective job-state transitions. `Store` supports revision-guarded worker create/update/archive, bounded worker/job reads, idempotent run-now queueing with per-source items, and queued-only cancellation without updating a parent job row referenced by those items. A disposable v26→v28 upgrade test proves existing worker/job rows survive unchanged and the new ledgers are not backfilled. The full `nip-store` library suite passes (57 tests).
- `playwright/unified-narrative-overhaul.spec.ts` describes the intended real dashboard journey: single profile CRUD, 40-profile bulk validation/commit, pagination and subset updates, worker CRUD/run, native transcript/provenance, eight narrative families, feature-set creation, simulation R&D baseline/ablation/A-B, manual rerun, and worker archive.
- The unified Playwright journey is intentionally skipped unless `PLAYWRIGHT_FINA_UNIFIED=on`, and the current UI still does not implement all selectors. Discovery or compilation is not acceptance.

### Current runtime reality

- `scripts/dev-http.mjs` now starts the reconciled `fina-scraper` executable as the required product host on port 8794. It waits for `/api/v1/health`, and does not start `nip-engine`.
- The fina-scraper host now serves Streamable HTTP `/mcp` and canonical `/api/v1/health` plus the current site-profile routes from one process/store. `NIP_LAKE_DIR` remains a compatibility/input-root requirement; the canonical DuckDB is opened by fina-scraper.
- `package.json` still exposes legacy NIP commands and separate build/package entries; these are transitional and must not be mistaken for the normal unified product lifecycle.
- Tauri still contains transitional NIP service state and compatibility commands. Web renderer MCP calls now share one fina-scraper HTTP client and Vite routes `/nip`, `/fina-scraper`, and `/api` to the same unified host, but the complete typed operation catalog and desktop `fina_api_request` bridge are not complete.
- The single-sidecar launcher/health boundary is implemented, but the full one-store acceptance criterion is not met: worker/job queue and schedule-definition APIs now exist, while scheduler/dispatcher execution, event/transcript, narrative, feature-set, research APIs and their UI selectors remain incomplete.

### Current fina-scraper submodule reality

The fina-scraper worker/job checkpoint is `ad67a946e971140d370918107add3d5542725af0` on the pushed, tracking branch `work/unified-worker-schedule-job-api-2026-12-02`, based on the prior canonical source/profile archive checkpoint. Its `AGENTS.md` retains the unified-runtime target: one standalone executable, one in-process graph, one NIP DuckDB store, and no required `nip-engine` process. `docs/IMPLEMENTATION_PLAN.md` and `docs/CHANGELOG.md` are version 2.3; append-only `tests/EVIDENCE.md` records the Phase 18 worker/schedule/job API checks. Axum 0.8's route matcher cannot express `{id}:action` as a dynamic route template, so the documented colon-action URLs are registered on the item segment and dispatched by the captured suffix. Run-now only queues; no scheduler or acquisition dispatcher is implemented.

Before any deep submodule architecture edit, re-read its plan/changelog/evidence rules and amend those documents first. Append exact verification to `modules/fina-scraper/tests/EVIDENCE.md`; move the root pointer only to the reviewed, pushed submodule checkpoint, and do not alter unrelated submodules.

## Remaining implementation blockers

1. **Canonical source-site aggregate is partially complete.** Atomic creation, list/get/replace revision handling, and reversible archive now use the canonical NIP store. Remaining work is complete rights/consent and lifecycle state modeling, full profile validation, audit/recovery behavior, bulk operations, and UI acceptance.
2. **Worker/schedule/job slice is partially complete.** Schemas 27–28, typed canonical store/service functions, HTTP routes, namespaced MCP tools, bounded list filters/pagination, schedule-definition writes, idempotent run-now queueing, per-source queued items, safe job reads, and queued-only cancellation now exist and have focused coverage. A persisted cadence does not run; there is no scheduler/dispatcher, acquisition execution, running-job interruption, retry policy, execution diagnostics, worker/job UI, or complete Playwright journey.
3. **Legacy YAML-backed scraper operations remain a second write authority for compatibility paths.** Canonical create/save/archive now use DuckDB; the old YAML editor/archive helpers remain exposed for compatibility and must be either removed from product UI or clearly isolated behind import/export-only boundaries as the remaining canonical operations land.
4. **The normative unified API/MCP catalog is partially implemented.** The worker/job HTTP endpoints and strict `workers__*` / `jobs__*` tools now use the canonical service functions, with bounded queries and stdio/Streamable HTTP tool-catalog coverage. The complete `fina_api_request` bridge, remaining source/event/transcript/narrative/features/research endpoints and tools, and cross-transport equivalence for the full catalog remain to be built and tested.
5. **NIP capabilities are not fully ported into the unified service.** Acquisition, canonical event/transcript handling, conditional ASR, claims/entities/sentiment/graph/thesis, feature builds, and R&D operations must use the unified service/store rather than separate NIP handlers or compatibility bridges.
6. **Runtime and desktop cutover is partial.** `dev-http` and the web MCP/Vite compatibility routes now use the required unified fina-scraper host and do not start nip-engine. Tauri lifecycle, sidecar packaging, health/capabilities completeness, desktop `fina_api_request`, and retirement of legacy commands still need implementation and acceptance proof.
7. **The unified UI is incomplete.** Implement the selectors and flows specified by `unified-narrative-overhaul.spec.ts`; route all relevant source, worker, evidence, narrative, feature-set, and R&D operations through one typed `finaApi`.
8. **The real acceptance setup is incomplete.** `playwright.config.ts` and launch scripts must start one fresh unified runtime plus deterministic local RSS/episode fixtures. The primary journey must run non-skipped against the actual dashboard, not mocked API calls or a handler-only test.
9. **Cross-repository evidence alignment remains required.** The root and submodule now agree on the unified-runtime target, but the submodule's historical phase sections and evidence must be kept consistent with each new implementation slice. Amend its plan/changelog before scope changes and append exact results without rewriting prior evidence.

## Required implementation sequence

1. Inspect root and submodule statuses, committed pointers, recent history, active processes, disk, and exact diffs. Preserve the unrelated `modules/rehab-video-maker` modification and `.npm-cache/`; do not broaden the task into submodule reconciliation.
2. Decide and document the submodule branch/pointer strategy. Amend the relevant submodule plan/changelog first if changing its architecture. Do not mix unrelated `riga` work into this task.
3. Finish the typed canonical source-site aggregate on top of NIP's source registry and migrations 25–26. Create/list/get/replace/archive and optimistic concurrency now have disposable-store coverage; next add rights/consent lifecycle, complete validation, bulk operations, audit/recovery, and UI/API acceptance.
4. The bounded worker/schedule/job persistence and HTTP/MCP API slice is implemented and evidenced. The next worker phase must add the explicitly designed scheduler/dispatcher and execution lifecycle only after its own plan amendment and quality gates; keep retries, interruption, diagnostics, UI, and end-to-end acceptance listed as incomplete until proved.
5. Port the required NIP acquisition, event, transcript, analysis, feature, and R&D capabilities into shared service functions using the canonical store. Preserve existing rights, provenance, as-of, and review gates.
6. Implement the normative unified HTTP/MCP/Tauri contract from `docs/FINA_UNIFIED_API_MCP_SPEC.md`. Use strict schemas and one handler layer for all transports; add tool-list and envelope equivalence tests.
7. Complete the remaining desktop/package cutover and one typed `finaApi`; `dev-http` already starts one required `fina-scraper` sidecar. Keep RIGA/TAC/book/R&D/RiskCube as separate non-product bridges where appropriate; they are not a second narrative authority.
8. Complete the unified dashboard selectors and user flows, including bulk source operations, worker/job status, evidence navigation, native-transcript preference, feature families, feature sets, and simulation-only R&D.
9. Build the real Playwright fixture launcher. Use a fresh disposable DuckDB/lake, deterministic local feed/page/audio/transcript fixtures, and no live network or credentials. Assert one unified sidecar and no required NIP process or mapping ceremony.
10. Run targeted Rust formatting/tests and the complete non-skipped unified Playwright journey. Append exact commands/results and any honest blockers to the appropriate evidence logs. Only after acceptance passes should intended changes be reviewed, committed, and pushed.

## Verification commands

From the root, use the installed Mac Rust toolchain; verify its version first and do not assume a specific `+toolchain` Cargo syntax:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
rustc --version
cargo --version
git status --short
git submodule status --recursive
cargo fmt --manifest-path crates/nip-store/Cargo.toml -- --check
cargo test -p nip-store canonical_source_site_archive_is_confirmed_revisioned_and_retained -- --nocapture
cargo test -p nip-store --lib
cd modules/fina-scraper
cargo fmt --manifest-path Cargo.toml -- --check
cargo test -p fina-scraper canonical_site_profile_tests -- --nocapture
cd ../..
npm run test:run -- src/features/narrative/__tests__
npm run build -- --mode test
cargo fmt --manifest-path crates/nip-engine/Cargo.toml -- --check
cargo test -p nip-engine
npm run test:e2e:journey:unified
```

The unified E2E command is not a pass merely because it is discovered or skipped. It must run with `PLAYWRIGHT_FINA_UNIFIED=on` against the actual unified host and disposable fixture setup. If the host is not implemented, record that as a blocker rather than weakening the test.

For the submodule, follow `modules/fina-scraper/AGENTS.md` and its current testing plan. Use disposable roots and append evidence. Phase 18's targeted commands and results are recorded at the end of `modules/fina-scraper/tests/EVIDENCE.md`:

```sh
cd modules/fina-scraper
export PATH="$HOME/.cargo/bin:$PATH"
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --workspace
./scripts/e2e.sh
```

Do not run tests against the user's configured lake or database. Do not append claims of a phase exit without exact command/output evidence.

## Acceptance and completion criteria

This handoff is complete only when all of the following are true:

- One `fina-scraper` process owns the canonical service/store path for desktop and `dev_http`.
- The dashboard performs source/profile CRUD and 30–50-row bulk operations with validation, revision conflicts, archive/disable behavior, and persistence across reload.
- Worker/schedule/job CRUD, run-now, progress, cancellation/retry policy, and per-site diagnostics work without unrelated status changes.
- Fixture acquisition produces canonical events with exact provenance and stable identity; native transcript extraction is preferred and conditional ASR is proven separately.
- All requested narrative feature families and R&D simulation baseline/ablation/A-B records are persisted, inspectable, reproducible, and linked to canonical evidence.
- Unified HTTP, Tauri, and MCP transports call the same service functions and return equivalent typed envelopes.
- The non-skipped Playwright journey passes against one fresh disposable store and deterministic local fixtures.
- Targeted Rust/frontend checks and relevant full checks pass; exact evidence is recorded.
- No user data, legacy lake, TAC lake, secret, or unrelated submodule work was changed or deleted.
- The final staged diff is reviewed and only intended files are committed and pushed.

A successful profile persistence test, a handler-only test, a skipped Playwright test, or a successful build alone is not an acceptance pass.
