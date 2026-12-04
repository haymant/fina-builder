# Video MCP implementation handoff checkpoint

**Checkpoint date:** 2026-12-04 16:03 +08:00
**Repository:** `/Users/zhaoli/bot/fina-builder`
**Active sidecar:** `/Users/zhaoli/bot/fina-builder/modules/fina-scraper` (branch `work/unified-worker-schedule-job-api-2026-12-02`)

## Completed in this checkpoint: Claim Explorer → Create video episode

The reported source event is returned by `get_event` inside an envelope (`{ event, title, transcript? }`). The Video client now unwraps that envelope and retains `transcript.transcript_text` as `transcript_text`. Claim evidence validation checks both retained `content_text` and transcript text, comparing stored offsets as Unicode scalar values to match Rust offsets. The dialog also uses transcript text as its preview fallback. The Store-side exact-span check was updated to accept a matching retained acquisition transcript as well as retained event content.

Regression coverage added:

- `src/features/video/__tests__/api.test.ts`: wrapped `get_event` normalization and Unicode-scalar offset behavior.
- `src/features/narrative/__tests__/CreateVideoEpisodeDialog.test.tsx`: transcript-only exact span is accepted and enables episode creation.

**Verification:** `node_modules/.bin/vitest run src/features/narrative/__tests__/CreateVideoEpisodeDialog.test.tsx src/features/video/__tests__/api.test.ts` — passed, 2 test files / 5 tests. The first `pnpm exec vitest` attempt tried a package bootstrap; local policy denied its temporary-file writes and package registry DNS was unavailable. Running the already-installed Vitest binary directly succeeded.

A Rust regression test for Store-side transcript-backed Unicode offsets has **not** yet been added/run.

## Current Fina-Scraper Video state

- The active Fina-Scraper plan was amended to version 3.6 with grouped Video work in Phase 21.8.1; a planning-only changelog entry was added.
- `video_foundations.rs` already defines the typed Video contracts and the Store is the canonical persistence layer.
- Six producer/compiler modules have been copied into the active sidecar source tree: `linkzag.rs`, `video_edl.rs`, `video_export.rs`, `video_export_producer.rs`, `video_qa.rs`, and `video_qa_adapter.rs`. They currently have module declarations in `crates/fina-scraper/src/lib.rs`; direct `thiserror = "2"` was added to the crate manifest. The copied code and current declarations have **not** been compiled or tested.
- The six source files contain no direct `nip_engine::` imports at this checkpoint. Do not add `nip-engine` as a dependency and do not add a forwarding facade.
- No handlers for the requested 13 MCP operations have been added to the active `crates/fina-scraper/src/mcp.rs` service/router. The active MCP already has general Video Store handlers and the foundations remain in place.
- Starting matrix count was 14 `missing_from_fina_runtime` and 120 handler-tested. The separate `trigger_nip_acquisition` gap is outside this 13-tool request.
- No capability-matrix statuses or `tests/EVIDENCE.md` claims were promoted for the requested 13 tools.

## Remaining implementation and verification plan (grouped by subsystem)

1. **Export (5):** `fina_video_export_profiles_list`, `fina_video_export_preflight`, `fina_video_export_start`, `fina_video_export_get`, `fina_video_export_list`.
2. **QA (2):** `fina_video_qa_run`, `fina_video_qa_get`.
3. **Timeline / EDL (3):** `fina_video_timeline_build`, `fina_video_timeline_get`, `fina_video_timeline_list`.
4. **Render / job lifecycle (3):** `render_video_linkzag`, `cancel_video_job`, `retry_video_job`.

Resume by checking `modules/fina-scraper/AGENTS.md`, the updated implementation plan, `docs/NIP_RUNTIME_CAPABILITY_MATRIX.json`, and the active MCP/Store API. Preserve the matrix input schemas and implement in Fina-Scraper’s typed MCP/service boundary using the canonical `nip-store` Store and service graph. Re-home/adapt useful pure producer logic only as needed; do not make the decommissioned `nip-engine` a runtime dependency or call through it. Keep work grouped by the four subsystems above rather than researching tools one at a time.

Add stdio-schema assertions against the matrix and representative behavior tests for each subsystem using fresh disposable DuckDB stores (existing harness: `modules/fina-scraper/crates/fina-scraper/tests/e2e_unified_mcp_store.rs`). Add Rust Store regression coverage for transcript-backed Unicode offsets. Run focused Rust and frontend tests; only after successful verification update the 13 matrix entries and append exact commands/results to `modules/fina-scraper/tests/EVIDENCE.md`. Inspect the final diffs and preserve unrelated root modifications and the other submodules (`comfy`, `rehab-video-maker`, `riga`). Do not claim full cutover acceptance without running the complete acceptance journey.

## Copy-paste handoff prompt

> Continue the Fina-Builder task from `docs/VIDEO_MCP_HANDOFF.md`. First inspect the current root and `modules/fina-scraper` diffs/status, then read `modules/fina-scraper/AGENTS.md`, the active plan, and the Video matrix contracts. The Claim Explorer → Create video episode regression is implemented and its focused frontend suite passed (2 files, 5 tests); the Store-side transcript/Unicode regression still needs a Rust test. Complete the remaining 13 Video MCP operations in the active Fina-Scraper sidecar, grouped as Export (5), QA (2), Timeline/EDL (3), and render/job lifecycle (3). Do not add a `nip-engine` runtime dependency or forwarding facade. Add stdio schema and representative subsystem tests using fresh disposable stores, run focused Rust/frontend tests, and only then update matrix statuses and append exact evidence. Preserve unrelated modifications and make no full cutover claim unless the complete acceptance journey passes.
