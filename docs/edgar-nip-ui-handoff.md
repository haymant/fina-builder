# EDGAR NIP UI Onboarding — Coding-Agent Handoff

## Task

Implement the missing end-to-end NIP onboarding flow for SEC EDGAR equity filings. A user must be able to create an EDGAR source/profile from the Narrative UI, attach it to a worker, schedule or manually run that worker, and observe canonical acquisition events and NIP feature snapshots.

Do not redesign the existing Narrative workspace or replace the existing claim/entity UI work. Extend the current source/profile and worker flows with an EDGAR-specific path.

## Current state and verified facts

The backend EDGAR extractor already exists in `modules/fina-scraper/crates/fina-scraper`:

- `SiteKind::Api` plus an `edgar` config is validated in `src/config.rs`.
- `discover_items` routes `SiteKind::Api` with `edgar.is_some()` to `discover_edgar` in `src/lib.rs`.
- `modules/fina-scraper/sites/edgar.yaml` is a bundled template containing SEC submissions API configuration, CIK/ticker entries for NVDA/AAPL/MSFT, and forms `8-K`, `10-Q`, and `10-K`.
- Worker dispatch and trigger validation now recognize validated `api + edgar` profiles and use `SourceKind::Other`.
- Deterministic EDGAR fixture tests exist in `src/edgar.rs`; live SEC access must remain opt-in.

The UI is incomplete:

- `src/features/narrative/components/SourceRegistry.tsx` only offers predefined profile selection for enabled podcast profiles with a feed URL.
- The Add Source form has no CIK, ticker, form, submissions API, or EDGAR User-Agent fields.
- `src/features/narrative/components/UnifiedWorkersView.tsx` can attach a bundled complete profile when a source ID is selected, but it assumes the canonical source/profile already has compatible source-kind semantics.
- `create_canonical_site_profile` in `modules/fina-scraper/crates/fina-scraper/src/mcp.rs` currently maps podcast to `SourceKind::Podcast` and all other profile kinds to `SourceKind::Web`; `api + edgar` must map to `SourceKind::Other`.
- The visible `SEC EDGAR / edgar / api / bundled template` inventory row is not currently a complete onboarding flow.

## Required product flow

1. Narrative → Sources exposes `SEC EDGAR` as a selectable predefined source profile.
2. The user selects an equity entity/symbol and either chooses a bundled CIK/ticker or enters a CIK and ticker explicitly.
3. The user selects allowed forms, defaulting to `8-K`, `10-Q`, and `10-K`.
4. The UI shows the exact SEC endpoints and explains that acquisition uses `data.sec.gov/submissions/CIK##########.json` plus the SEC Archives primary document URL.
5. The UI collects a rights statement and explicit access/retention confirmation.
6. Source/profile creation persists a valid canonical `api + edgar` profile and a source with `SourceKind::Other`, approved rights, active state, and a deterministic locator.
7. Narrative → Workers & schedules lets the user select the EDGAR source, choose manual/interval/cron cadence, set max items, create the worker, and run it now.
8. Scheduled and manual jobs acquire real EDGAR data when network access is available. No silent fixture substitution is allowed.
9. The worker/job UI displays EDGAR-specific identity (symbol, CIK, forms, profile revision, accession/content lineage where available).
10. The resulting canonical events can flow into claims/entity review, point-in-time NIP snapshots, and later R&D dataset registration. Do not wire this task to the simulation-only `SimulationResearch` panel.

## Implementation requirements

### Backend profile/source contract

Update `create_canonical_site_profile` so source kind mapping is explicit:

- `podcast` → `SourceKind::Podcast`
- `rss` or `html` → `SourceKind::Web`
- `api` with a valid `edgar` block → `SourceKind::Other`
- `api` without EDGAR or with an unsupported API config → reject
- other kinds retain existing behavior or fail closed according to current validation

Use a deterministic EDGAR source locator. Prefer the canonical submissions API base URL or the profile base URL consistently across source creation, trigger validation, and dispatcher validation. Document the choice and test exact matching.

Do not use a generic web source kind for EDGAR. The dispatcher expects `SourceKind::Other` for validated EDGAR profiles.

### UI source creation

Extend `SourceRegistry.tsx` or the existing source/profile component without breaking podcast behavior:

- Add a clear `SEC EDGAR` source option/profile selection.
- Add EDGAR-specific controls for CIK, ticker, forms, and API endpoint display/editing.
- Populate fields from `modules/fina-scraper/sites/edgar.yaml` when the bundled template is selected.
- Permit one equity entity per created source/profile unless the existing product contract explicitly supports multi-entity profiles; avoid silently creating a multi-symbol source when the user expects one entity.
- Validate CIK as 10 digits after normalization and forms against the backend allowlist.
- Make the rights statement and confirmation mandatory.
- Show a clear success message containing source ID, symbol, CIK, forms, profile revision, and next action: open Workers & schedules.

Prefer a structured form that serializes to the existing complete `SiteConfig` JSON. Do not make the user hand-edit YAML for the normal path.

### Worker scheduling

Update `UnifiedWorkersView.tsx` only as needed to make EDGAR sources discoverable and understandable:

- Show EDGAR sources with symbol/CIK/forms labels.
- Keep existing manual, interval, and cron scheduling behavior.
- Ensure worker creation does not try to re-create a profile with the wrong source kind.
- Ensure Run now and scheduled execution use the canonical worker dispatcher.
- Preserve idempotency, revision checks, rights checks, active state checks, and profile locator matching.

### Lineage and observability

Preserve or expose the following lineage where existing APIs permit it:

- worker ID and worker revision
- source ID and canonical profile revision
- symbol and CIK
- selected forms
- filing accession number
- SEC primary document URL
- published/acceptance timestamp
- content hash
- canonical event ID
- NIP snapshot run ID/input hash when a snapshot is generated

A failed SEC request must report an actionable error and must not create fabricated events or silently fall back to fixtures.

## Tests required

### Rust backend

Add or update focused tests for:

1. Canonical EDGAR profile creation maps to `SourceKind::Other`.
2. Invalid API profiles are rejected.
3. EDGAR source locator matching is deterministic.
4. Manual trigger accepts approved active EDGAR sources and rejects unapproved rights.
5. Worker dispatch accepts EDGAR and rejects non-EDGAR `SourceKind::Other` profiles.
6. EDGAR worker replay/idempotency behaves like RSS workers.
7. No-items behavior is stable for an empty filing window.
8. Existing RSS/podcast dispatch behavior remains unchanged.

Run from `modules/fina-scraper`:

```bash
cargo test -p fina-scraper edgar
cargo test -p fina-scraper acquisition_trigger
cargo test -p fina-scraper job_dispatcher
cargo test -p fina-scraper mcp
```

Run the full package suite when focused tests pass. A loopback/network permission failure in the execution sandbox must be reported separately from application failures.

### Frontend

Add Vitest coverage for:

- selecting SEC EDGAR from the source UI;
- populating the bundled EDGAR template;
- entering/changing ticker, CIK, and forms;
- rejecting malformed CIK and unsupported forms;
- submitting rights confirmation and creating the expected profile/source payload;
- displaying EDGAR sources in the worker selector;
- creating a scheduled worker and invoking Run now;
- rendering actionable backend errors.

Run:

```bash
npm run test:run -- src/features/narrative
npm run build
```

### Live SEC smoke test

Add an explicitly opt-in test or command, disabled by default, for one real symbol such as NVDA. It must:

- require an explicit environment flag;
- use the configured SEC-compliant User-Agent behavior;
- never substitute local fixtures if the network request fails;
- write only deterministic test artifacts or a temporary DuckDB;
- report the accession, URL, item count, and content hash;
- never place trades or invoke live trading.

## R&D boundary

This task should make EDGAR acquisition and NIP snapshot production usable. Do not connect it to the simulation-only `SimulationResearch` panel. After acquisition is working, the normal R&D integration should consume immutable, versioned NIP feature-set/dataset registrations through the existing Qlib/MLflow workflow boundary. If that contract is not yet implemented, document the exact remaining API boundary rather than fabricating R&D metrics.

## Files to inspect first

- `src/features/narrative/components/SourceRegistry.tsx`
- `src/features/narrative/components/SourcesView.tsx`
- `src/features/narrative/components/UnifiedWorkersView.tsx`
- `src/features/narrative/bundledSiteInventory.ts`
- `src/features/narrative/scraperApi.ts`
- `modules/fina-scraper/sites/edgar.yaml`
- `modules/fina-scraper/crates/fina-scraper/src/config.rs`
- `modules/fina-scraper/crates/fina-scraper/src/mcp.rs`
- `modules/fina-scraper/crates/fina-scraper/src/acquisition_trigger.rs`
- `modules/fina-scraper/crates/fina-scraper/src/job_dispatcher.rs`
- `modules/fina-scraper/crates/fina-scraper/src/worker_api.rs`
- `crates/nip-store/src/lib.rs`

## Repository safety rules

The repository is already dirty with unrelated claim/entity UI, NIP-store, Tauri, and nested scraper changes. Do not reset, checkout, clean, or overwrite unrelated changes. Inspect `git status` before editing. Keep changes scoped to this task and preserve existing unstaged work.

## Copy-ready handoff prompt

> Implement the EDGAR NIP UI onboarding task described in `docs/edgar-nip-ui-handoff.md`. Start by reading that document and inspecting the current dirty worktree; do not reset or overwrite unrelated changes. Make SEC EDGAR usable from Narrative UI end to end: choose an EDGAR profile, configure one equity symbol/entity with CIK/ticker/forms, confirm rights, create a canonical `api + edgar` profile backed by `SourceKind::Other`, attach it to a worker, schedule or run it now, and display actionable lineage/errors. Preserve RSS/podcast behavior and fail closed for unsupported API profiles. Do not use the simulation-only R&D panel or silently substitute fixtures. Add focused Rust and Vitest tests, plus an opt-in live SEC smoke test if practical. Run focused tests and `npm run build`; report exact passes, failures, environment permission blockers, and any remaining R&D dataset-boundary work. Commit only task-scoped changes, preserve unrelated dirty files, and include a concise summary of the UI flow and API contracts in the final response.
