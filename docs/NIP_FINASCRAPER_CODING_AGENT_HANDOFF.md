# Coding-Agent Handoff: Complete the NIP + fina-scraper Unification

> **Checkpoint:** 2026-12-02
>
> **Root repository:** `main` at `e71d4de` (`Add canonical profile service MCP slice`), tracking `origin/main`.
>
> **Important status:** The unification is **not complete**. The latest root commits add the target schema/API draft, canonical site-profile persistence, a substantial unified UI/Playwright contract, and a fina-scraper storage checkpoint. They do not yet provide a running one-sidecar product. Do not claim that the merge, runtime cutover, UI cutover, or acceptance journey has passed until the non-skipped unified Playwright journey runs successfully against one fresh disposable store and one `fina-scraper` process.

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

## Exact repository state after the latest pull

### Root repository

- `HEAD` and `origin/main`: `e71d4de` — `Add canonical profile service MCP slice` before this uncommitted transport slice.
- Recent relevant root commits, newest first:
  - `e196901` — adds canonical `FinaSiteProfile` persistence, revision conflict tests, nested startup-error details, and tightens the unified Playwright transcript assertions.
  - `c2e0a93` — adds migration `0025_fina_unified_runtime.sql`, the draft unified API/MCP specification, and the unified Playwright journey.
  - `8b622b7`, `b41a35c` — revise the consolidation plan and define the one-runtime target.
  - `04777d4` — adds unified transport/desktop scaffolding, but it remains transitional.
- Root working tree contains pre-existing submodule pointer changes that must be preserved:
  - `modules/fina-scraper` is now deliberately reconciled to the committed root pointer `db67649` (`Persist unified site profiles in canonical store`), after the previous checkout mismatch at `0cb4b75` was reviewed. The submodule worktree is clean; do not move it again without reviewing the root pointer and submodule plan together.
  - `modules/riga` is checked out at `d874d45`, while the committed root pointer is `db6a464`.
  - These appear as submodule `M` status and show rewinds relative to the committed pointers. Do not reset either submodule or stage their pointer changes unless the user explicitly authorizes reconciling and committing them.
- The latest root commit itself modified only the profile persistence/checkpoint files and the root submodule pointer recorded in that commit; it did not complete runtime cutover.

### Implemented root foundation

- Migration `crates/nip-store/migrations/0025_fina_unified_runtime.sql` adds destination tables for site profiles/revisions, workers, jobs, feature definitions/values/sets, and research foundations. It is additive and does not import or create user records.
- `crates/nip-store/src/lib.rs` now has `FinaSiteProfile` read/list/save methods. Save validates basic identity/kind/schema/JSON bounds, requires an existing `nip_sources` row, writes the profile revision and active row atomically, and rejects stale revision hashes.
- Focused root store coverage verifies profile revision history, atomic updates, and stale-update rejection on a disposable DuckDB. This is persistence foundation only; it is not the complete source/profile aggregate.
- The current implementation checkpoint adds NIP-owned `NipService` profile list/get/save methods and strict MCP tools (`list_site_profiles`, `get_site_profile`, `save_site_profile`). The write path maps stale revisions, missing canonical sources, and invalid profiles to typed actionable errors and does not write scraper configuration or legacy lake files. `cargo check -p nip-engine`, the profile store test, and the full `nip-engine` library suite pass; this does not close the aggregate or unified-runtime blockers below.
- `playwright/unified-narrative-overhaul.spec.ts` describes the intended real dashboard journey: single profile CRUD, 40-profile bulk validation/commit, pagination and subset updates, worker CRUD/run, native transcript/provenance, eight narrative families, feature-set creation, simulation R&D baseline/ablation/A-B, manual rerun, and worker archive.
- The unified Playwright journey is intentionally skipped unless `PLAYWRIGHT_FINA_UNIFIED=on`, and its source comment states that the current dual-backend UI does not yet implement all selectors. Discovery or compilation is not acceptance.

### Current runtime reality

- `scripts/dev-http.mjs` now starts the reconciled `fina-scraper` executable as the required product host on port 8794. It waits for `/api/v1/health`, and does not start `nip-engine`.
- The fina-scraper host now serves Streamable HTTP `/mcp` and canonical `/api/v1/health` plus the current site-profile routes from one process/store. `NIP_LAKE_DIR` remains a compatibility/input-root requirement; the canonical DuckDB is opened by fina-scraper.
- `package.json` still exposes `npm run nip:http` and builds separate NIP and fina-scraper sidecars.
- Tauri still contains transitional NIP service state and compatibility commands. Web renderer MCP calls now share one fina-scraper HTTP client and Vite routes `/nip`, `/fina-scraper`, and `/api` to the same unified host, but the typed operation catalog and desktop `fina_api_request` bridge are not complete.
- The single-sidecar launcher/health criterion is now exercised, but the full one-store acceptance criterion is not met because source aggregate, worker/job, event/transcript, narrative, feature-set, research APIs and their UI selectors are still incomplete.

### Current fina-scraper submodule reality

The checked-out submodule `db67649` is `Persist unified site profiles in canonical store` and contains the canonical DuckDB profile/API/MCP host foundation. Its current `AGENTS.md` still describes parts of the scraper as a standalone Parquet-lake product whose boundaries include “must NOT write to fina-builder's DuckDB/TAC lake,” while the root unification plan targets the opposite final product boundary: NIP DuckDB is canonical and scraper files become compatibility inputs. This is an architecture conflict that must be resolved deliberately through the submodule's plan/change-control process; do not silently make one document diverge from the other.

The checked-out submodule now matches the root committed pointer. Before any deep submodule architecture edit, re-read its plan/changelog/evidence rules and amend those documents first; do not move the pointer or alter unrelated `modules/riga` work.

## Remaining implementation blockers

1. **Canonical source-site aggregate is incomplete.** Profile persistence currently requires an already-existing NIP source. Implement a typed aggregate containing immutable source ID, display name, locator, source kind, rights/consent state, enabled/archive state, complete validated profile, revision, timestamps, and audit/recovery information. Implement transactional create/read/list/replace/archive and rollback/revision-conflict tests.
2. **Worker/schedule/job APIs are incomplete.** Migration tables exist, but typed store/service handlers and UI/HTTP/MCP CRUD, run-now, schedule, progress, per-site diagnostics, cancellation, retry, and idempotency are not complete in the unified runtime.
3. **Legacy YAML-backed scraper operations remain a second write authority.** Replace or explicitly demote old live YAML profile/schedule/create/edit/archive operations as their canonical DuckDB counterparts land. Do not leave writes that can disappear from the canonical profile catalog.
4. **The normative unified API/MCP catalog is not implemented.** The required `/api/v1/*` endpoints, `fina_api_request` bridge, strict namespaced `system__`, `sources__`, `workers__`, `jobs__`, `events__`, `transcripts__`, `narrative__`, `features__`, and `research__` tools, envelopes, bounds, and equivalent stdio/HTTP behavior remain to be built and tested.
5. **NIP capabilities are not fully ported into the unified service.** Acquisition, canonical event/transcript handling, conditional ASR, claims/entities/sentiment/graph/thesis, feature builds, and R&D operations must use the unified service/store rather than separate NIP handlers or compatibility bridges.
6. **Runtime and desktop cutover is incomplete.** Update Tauri lifecycle, `scripts/dev-http.mjs`, sidecar packaging, health/capabilities, and renderer transport so one `fina-scraper` runtime owns the product store. Remove old NIP startup only after equivalent unified paths exist and pass acceptance.
7. **The unified UI is incomplete.** Implement the selectors and flows specified by `unified-narrative-overhaul.spec.ts`; route all relevant source, worker, evidence, narrative, feature-set, and R&D operations through one typed `finaApi`.
8. **The real acceptance setup is incomplete.** `playwright.config.ts` and launch scripts must start one fresh unified runtime plus deterministic local RSS/episode fixtures. The primary journey must run non-skipped against the actual dashboard, not mocked API calls or a handler-only test.
9. **Cross-repository plan alignment is unresolved.** The root target plan and the submodule implementation plan currently describe different ownership/storage boundaries. Resolve this before deep implementation, documenting the decision and preserving the submodule's append-only evidence/change-control rules.

## Required implementation sequence

1. Inspect root and both submodule statuses, committed pointers, recent history, active processes, disk, and exact diffs. Preserve the two currently modified submodule pointers unless explicitly authorized to reconcile them.
2. Decide and document the submodule branch/pointer strategy. Amend the relevant submodule plan/changelog first if changing its architecture. Do not mix unrelated `riga` work into this task.
3. Finish the typed canonical source-site aggregate on top of NIP's source registry and migration 25. Add full profile validation, create/list/get/replace/archive, optimistic concurrency, transactional rollback, and disposable-store tests.
4. Implement worker, schedule, job, and per-source job-item records/services with bounded source selection (1–50), revision/idempotency rules, manual trigger, progress, diagnostics, cancellation, retry, and safe archive behavior.
5. Port the required NIP acquisition, event, transcript, analysis, feature, and R&D capabilities into shared service functions using the canonical store. Preserve existing rights, provenance, as-of, and review gates.
6. Implement the normative unified HTTP/MCP/Tauri contract from `docs/FINA_UNIFIED_API_MCP_SPEC.md`. Use strict schemas and one handler layer for all transports; add tool-list and envelope equivalence tests.
7. Cut over desktop/dev/package lifecycle to one `fina-scraper` sidecar and one typed `finaApi`. Keep RIGA/TAC/book/R&D/RiskCube as separate non-product bridges where appropriate; they are not a second narrative authority.
8. Complete the unified dashboard selectors and user flows, including bulk source operations, worker/job status, evidence navigation, native-transcript preference, feature families, feature sets, and simulation-only R&D.
9. Build the real Playwright fixture launcher. Use a fresh disposable DuckDB/lake, deterministic local feed/page/audio/transcript fixtures, and no live network or credentials. Assert one unified sidecar and no required NIP process or mapping ceremony.
10. Run targeted Rust formatting/tests and the complete non-skipped unified Playwright journey. Append exact commands/results and any honest blockers to the appropriate evidence logs. Only after acceptance passes should intended changes be reviewed, committed, and pushed.

## Verification commands

From the root, use the installed Rust toolchain and do not assume a specific `+toolchain` Cargo syntax. On the Manus sandbox, Rustup is at `~/.cargo/bin/rustup` and Rust 1.99 is installed:

```sh
export PATH="$HOME/.cargo/bin:$PATH"
git status --short
git submodule status --recursive
npm run test:run -- src/features/narrative/__tests__
npm run build -- --mode test
~/.cargo/bin/rustup run 1.99.0 cargo fmt --manifest-path crates/nip-engine/Cargo.toml -- --check
~/.cargo/bin/rustup run 1.99.0 cargo test -p nip-engine
npm run test:e2e:journey:unified
```

The unified E2E command is not a pass merely because it is discovered or skipped. It must run with `PLAYWRIGHT_FINA_UNIFIED=on` against the actual unified host and disposable fixture setup. If the host is not implemented, record that as a blocker rather than weakening the test.

For the submodule, follow `modules/fina-scraper/AGENTS.md` and its current testing plan. Use disposable roots and append evidence:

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
