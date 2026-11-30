# NIP Phase 3 Coding-Agent Handoff

## Current checkpoint

The Phase 3 source-identity and schedule-ownership gaps are closed in this working tree as part of the Phase 6 continuation. NIP remains the only product authority and the only process-lifetime scheduler. Phase 4/5 work is already present upstream; this note records the verified Phase 3 closure and Phase 6 surface changes without starting Phase 7 migration. The Phase 3/6 implementation was committed locally as `6e7d64a` on `main` and has not been pushed.

The checkpoint includes:

- Full worker profile inventory retained by NIP after `fina-scraper init`.
- Read-only `list_acquisition_source_bindings` NIP MCP tool.
- Exact-evidence binding resolver: one canonical feed URL plus compatible `podcast` source kind is required.
- Explicit `bound`, `unresolved`, and `ambiguous` binding states.
- No worker site ID is treated as a NIP source ID.
- No worker profile creates a source, grants rights, or changes canonical NIP data.
- A read-only diagnostics view reports bound, unresolved/stale, ambiguous, and unbound profiles with review provenance.
- A NIP source may reference a worker-listed feed for explicit binding without creating a duplicate subscription or fetching it; worker site-ID collisions are rejected.
- NIP-owned source lifecycle, subscription state, poll interval, refresh, and manual trigger paths remain the only product schedule operations.
- NIP's in-process scheduler remains the only process-lifetime scheduler; it reads NIP subscription state and does not start or mutate the scraper scheduler.
- Temporary-root inventory coverage and exact-feed/unresolved binding tests.
- Forward-only `nip_acquisition_bindings` persistence with reviewed `bound`/`unbound` state, reviewer, note, and timestamps.
- Strict bind/unbind operations requiring explicit confirmation, reviewer identity, exact kind/locator evidence, active source state, and approved NIP rights.
- Stale or missing-profile explicit records remain unresolved in the read-only binding report; they do not silently recreate or retain source authority.
- Artifact review in `docs/PHASE3_ARTIFACT_READINESS.md`.

## Verified status on the selected Mac

- `cargo test -p nip-engine -p nip-store` passes: 138 engine library tests, 17 engine binary tests, and 48 store tests; 0 failed.
- Targeted `cargo fmt -p nip-engine -- --check` and `cargo fmt -p nip-store -- --check` pass. A workspace-wide fmt check still reports pre-existing formatting differences under `modules/riga`; those files were not changed.
- Frontend verification passes: 14 narrative test files, 109 tests, and `npm run build` (with the existing large-chunk warning).
- The external-agent Playwright spec passes both tests, including binding provenance, no duplicate subscription, cursor pagination, `as_of` filtering, and the QA-gated preview export; run duration was 53.7 seconds with a fresh disposable NIP store.
- `node --check` for the E2E launcher/spec, Playwright test discovery, and `git diff --check` pass. Existing unused-import/dead-code Rust warnings remain unrelated.

## Data and compatibility safety

Do not modify or stage these preserved local artifacts:

- `lake/`
- `modules/tac-qlib/tac-rd-output/`
- `workflows/`

Do not migrate, rewrite, copy, or delete existing NIP or scraper data. Existing scraper YAML, schedules, and storage remain compatibility/read-only material. TAC/R&D lake data remains separate from NIP.

## Completed Phase 3 data gate

The resolver intentionally reports worker profiles without canonical locators as unresolved. The binding workflow does not infer mappings from worker site IDs, display names, seed status, or scraper registration. It persists only explicit, rights-reviewed mappings backed by canonical URL/type evidence; ambiguous and stale matches remain unresolved.

The persistent binding table is a NIP-owned forward-only migration and does not use scraper YAML or schedules as a write-through store. The binding API supports list, explicit bind, unbind/review, and audit metadata, while legacy acquisition write tools remain outside the product surface.

## Original pre-resumption next steps (superseded by the verified closeout below)

1. Obtain a compatible Rust toolchain and run `cargo fmt --all` and focused `nip-store`/`nip-engine` tests.
2. Add the Phase 3 diagnostics view showing bound, unresolved, stale, and unbound profiles without presenting unresolved profiles as active sources.
3. Exercise the bind/unbind MCP journey against a fixture-backed NIP store and verify no scraper YAML/schedule mutation.
4. Begin Phase 4 only after the user accepts this commit/push checkpoint: typed worker batch validation and canonical item/event/transcript persistence.

## Verified closeout and boundary

As of 2026-11-30, the Phase 3 ownership/diagnostics gaps and the targeted Phase 6 source, schedule, and external-agent evidence surfaces are closed. The former recommendations above are retained only as pre-resumption history; the toolchain/test, diagnostics, and fixture-journey items are now complete, while Phase 4 was already implemented upstream.

No Phase 7 data migration was started. Existing NIP, scraper, and TradeAC data roots were not migrated, reconciled, copied, rewritten, or deleted; browser verification used disposable fixtures under `playwright/.data/nip`. The Phase 3/6 implementation is committed locally as `6e7d64a` and has not been pushed.

## Remaining architecture work — worker execution integration

There are no remaining Phase 3/6 source, schedule, or binding-diagnostics closeout tasks. The next architecture slice is the worker execution adapter: NIP currently supervises scraper process lifecycle, and separately validates typed `AcquisitionBatch` submissions, but there is no request/result call path joining those pieces. The dedicated worker operation, NIP job coordinator, validation/retry flow, and test gates are proposed in [NIP worker execution adapter design](NIP_WORKER_EXECUTION_ADAPTER_DESIGN.md); implementation has not started.

This work must keep NIP as the sole product/job/schedule authority, must not expose generic scraper MCP writes, and must not migrate legacy data. The design uses a dedicated one-profile typed worker operation rather than falling back to legacy `scrape_trigger` or `export_narrative_for_fina`.
