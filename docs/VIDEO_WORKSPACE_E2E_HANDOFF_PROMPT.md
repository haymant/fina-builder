# Handoff prompt: make the Video Workspace production-to-final-export journey work end to end

You are taking over work in `/Users/zhaoli/bot/fina-builder`. The goal is to make the actual Video Workspace UI call and correctly use all 13 recently implemented fina-scraper Video MCP handlers, generate the final profile-gated video export, and prove the real UI workflow with a disposable canonical Store and local deterministic media fixtures.

## Assignment

Review the current checkout first, including unstaged/root and submodule changes. Do not reset, stash, overwrite, or assume those changes are yours. The NIP Video UI lives in `src/features/video/components/VideoWorkspace.tsx` and `src/features/video/api.ts`; the unified fina-scraper implementation is in `modules/fina-scraper`. Read these before changing code:

- `modules/fina-scraper/docs/IMPLEMENTATION_PLAN.md`, especially Phase 21.8.1 and its named acceptance criteria.
- `modules/fina-scraper/AGENTS.md` and `modules/fina-scraper/tests/EVIDENCE.md` (evidence is append-only).
- `skills/fina-commentary-video/SKILL.md` for the normative render → exact EDL readback → QA → preflight → export → manifest/file verification sequence.
- `docs/67-video-workspace-testing-plan.md`, `docs/68-video-workspace-handoff.md`, `docs/74-video-workspace-ui-quickstart.md`.
- `modules/linkZagShow/README.md` and its current pinned source/docs for the supported renderer CLI and output contract. Do not assume a skill path exists inside the LinkZag submodule; use its actual checked-in usage docs.

## Audited current state (verify against the live checkout before edits)

The desktop/frontend NIP transport is currently a shared wrapper over `finaApi.callTool('nip', ...)` (`src/api/nipTransport.ts`), so Video UI calls are intended to reach the unified fina-scraper MCP catalog. Keep this boundary; do not add a second Store, direct browser-to-Comfy requests, arbitrary local paths, a new nip-engine facade, or direct database access from UI code.

The component already has much of a production pipeline: saved VisualSpecs → `render_video_linkzag` durable job → poll with `video_job_status` → preview the registered render asset → `fina_video_timeline_build` → `fina_video_qa_run`/poll/`fina_video_qa_get` → discover export profile → `fina_video_export_preflight` → `fina_video_export_start`/poll → `fina_video_export_get`. It also has `cancel_video_job` and `retry_video_job` UI actions. The rendered LinkZag asset and the native profile-gated export are distinct outputs; the former is currently what the “Final video / Rendered MP4” preview panel shows.

Current tool-to-UI audit:

| fina-scraper MCP tool | Current UI status |
|---|---|
| `fina_video_export_profiles_list` | Called by Discover export profiles. |
| `fina_video_export_preflight` | Called by Run preflight. However Start export currently checks only that some preflight object exists; it must require an authorizing decision and invalidate stale preflight when timeline/QA/profile changes. |
| `fina_video_export_start` | Called by Start export; job result parsing accepts both `jobId` and `job_id`, but verify actual desktop transport envelope and test the exact current response. |
| `fina_video_export_get` | Called after success through `getExportManifestV1`; it currently takes only an ID and hardcodes manifest revision 1 instead of passing through the exact returned ref. |
| `fina_video_export_list` | Not exposed in `videoApi` or used by the component. Add a typed API wrapper and an episode/project export history/readback UI. |
| `fina_video_qa_run` | Called by deterministic QA button. |
| `fina_video_qa_get` | Called after the durable QA job succeeds; currently only ID is passed and revision is hardcoded to 1. Preserve exact report ref from job output. |
| `fina_video_timeline_build` | Called by Build timeline. |
| `fina_video_timeline_get` | A wrapper exists (`getTimelineEdl`) but no call site in `VideoWorkspace.tsx`; the UI uses the build response directly. After build, read back the exact returned immutable ref and use that persisted result for QA/export. |
| `fina_video_timeline_list` | No fina-tool wrapper/call in the component. Add an exact-schema wrapper and persisted timeline history/readback. |
| `render_video_linkzag` | Called by LinkZag render UI; narration is requested by default but is correctly gated when `capabilities.tts !== 'ready'`. The current fina-scraper backend explicitly fails narrated requests until local Qwen3-TTS is integrated. Do not bypass this or silently claim narration. |
| `cancel_video_job` | Called by the active LinkZag job banner. Ensure this action is available for any active export/QA/render job, not only the component’s current `activeJob` field. |
| `retry_video_job` | Called by the LinkZag job banner. Ensure failed retryable export/render attempts have a discoverable UI recovery path and do not retry unsupported job kinds. |

The source API also retains older persistence-only names (`save/get/list_video_timeline`, `save/get/list_video_export_manifest`) alongside the fina producer tools. Do not silently substitute those for the `fina_video_*` tools. Keep legacy compatibility only where still needed and label it clearly.

Testing is not yet adequate evidence of the actual UI workflow:

- `src/features/video/__tests__/api.test.ts` currently covers the `get_event` wrapper/Unicode-offset bug only; it does not contract-test the 13 tool wrappers and payload/response normalization.
- `playwright/revamp-f7-video.spec.ts` is a stubbed UI journey; its file currently contains an old comment alleging the export job ID parsing is broken. Re-check the current implementation and transport behavior; update/remove stale commentary based on a passing test, not assumption.
- `playwright/video-workspace-demo.spec.ts` stubs MCP and covers LinkZag preview/job/asset flows, not the real fina export producer.
- `playwright/video-commentary-e2e.spec.ts` exercises fina-scraper directly over MCP, including native timeline/QA/export/list/get and, on the allowed successful branch, verifies hash, ffprobe metadata, media root containment, and lineage. This is valuable backend/agent proof, but it does not prove the React UI triggers that sequence or makes the final exported media available to the user.

## Required implementation

1. **Reconcile API contracts against the live fina-scraper catalog.** For all 13 tools, ensure the frontend wrapper sends the exact documented arguments and correctly unwraps the actual result envelope under both Tauri and browser HTTP transports. Use typed request/response/ref types. Keep full `{id, revision}` refs from tool responses for timeline, QA report, and export manifest reads—do not reconstruct them with revision `1`.

2. **Make every tool genuinely reachable from UI.** Add a persisted EDL/timeline history section using `fina_video_timeline_list` and exact readback using `fina_video_timeline_get`. Add export-manifest history using `fina_video_export_list`, and read selected manifest revisions with `fina_video_export_get`. Show safe statuses, hashes, and exact refs. Provide UI retry/cancel for supported durable jobs and verify job status before exposing actions. Tests must assert MCP calls, not only button text.

3. **Enforce the complete production dependency chain.** Keep order and immutable inputs explicit: exact saved VisualSpec refs → LinkZag render and job completion → registered asset/hash/lineage → `fina_video_timeline_build` → exact `fina_video_timeline_get` readback and `status: ready` → evaluator-produced `fina_video_qa_run` → job completion → exact `fina_video_qa_get` readback with `execution_state: complete`, allow/allow_with_warnings, zero blockers and zero required checks not run → installed profile via `fina_video_export_profiles_list` → read-only preflight → only an authorizing preflight enables export → `fina_video_export_start` → durable job completion → exact `fina_video_export_get` readback and `fina_video_export_list` consistency. Do not let stale preflight/QA/timeline state authorize a changed input revision.

4. **Show the actual final export, not only the LinkZag intermediate.** After successful export, resolve `output_asset_ref` from the exact immutable export manifest through the allowed asset API, display the export’s playable video and a download/save action in the UI, and distinguish it from the LinkZag render/preview. Keep host-managed media paths; use the existing desktop media-file bridge / safe URL mechanism. Do not trust caller paths. If browser playback is unsupported, show a clear download or desktop-host requirement while preserving the successful manifest and verification facts.

5. **Validate the file independently.** Verify SHA-256 against the manifest and asset, non-zero size, MP4/container and codec/profile properties through `ffprobe`, dimensions/frame-rate/duration, expected audio stream policy (silent when narration unavailable, narrated only when verified TTS is genuinely enabled), and decode/playback. Inspect representative frames/contact sheet for a real LinkZag render. Preserve asset and source lineage and never label a LinkZag preview as a producer export.

6. **Handle failures honestly.** Exercise missing LinkZag/FFmpeg, unavailable TTS, blocked QA, preflight denial, failed export, cancellation and retry. No silent downgrade from requested narration; no fabricated QA/export manifest; no export on a stale or blocked preflight; safe diagnostics only. Narration remains unavailable until integrated through the host-installed Comfy submodule on loopback, and its lack is not a blocker for producing a clearly labeled silent preview/final MP4 when policy/profile allow it.

## Required tests and acceptance plan

### A. Frontend API contract tests

Extend `src/features/video/__tests__/api.test.ts` to assert the exact tool name and argument object for all 13 calls. Include nested revision refs, capture-mode/narrate values, profile purpose, list limits/project refs, cancel/retry job IDs, camel/snake transport envelope cases, and malformed/missing ref errors. Specifically prove timeline/QA/export refs preserve their response revisions and are used in readback.

### B. UI/component tests

Add focused Testing Library coverage for:

- render → durable job poll → asset/lineage appears;
- exact timeline readback after build;
- QA job poll/readback and failed/blocked report behavior;
- preflight allow vs block, and stale preflight invalidation after changing profile or inputs;
- start result envelope parsing and export job polling;
- exact manifest get and export list history refresh;
- final exported asset preview/download (distinct from the LinkZag intermediate);
- cancel/retry states and safe errors;
- no-TTS state labels a silent MP4 honestly and does not send a narrate request that the host cannot honor.

### C. Deterministic actual UI E2E (required)

Add/extend a Playwright test that opens the real Video Workspace UI, uses the real unified fina-scraper process and its **disposable empty DuckDB**, and uses synthetic/rights-cleared deterministic local source/media fixtures. It must drive controls through the UI—do not issue the 13 operations directly from the test helper as a substitute for UI use. Instrument the MCP boundary to assert each relevant call and its exact argument refs.

Happy path must create/open project and episode, select retained fixture evidence/claims, save the storyboard, produce/render the LinkZag MP4 using the pinned LinkZag CLI in an isolated managed media root, poll the durable job, build/read back the exact EDL, run/read back evaluator QA, discover profile, preflight allow, export with FFmpeg, read/list the exact export manifest, and display/play or download the final producer output. Independently assert final file existence under media root, hash equality, ffprobe metadata, successful decode, expected audio policy, project/episode/timeline/QA/source lineage, and that the UI distinguishes intermediate render from exported final. Use no public feed, model credentials, arbitrary executable, or user lake.

Add separate UI scenarios (or deterministic fixtures) for QA/preflight block preventing `fina_video_export_start`, renderer unavailable, export failure, cancellation, and retry. To show all 13 operations are utilized, include history/readback paths for `fina_video_timeline_list`, `fina_video_timeline_get`, and `fina_video_export_list`; include cancel/retry in an actual job-state scenario. If any operation is intentionally not a normal happy-path action, document its explicit UI entry point and test that entry point.

If the real LinkZag CLI/media stack is unavailable in the current environment, do not call a mocked journey a pass. Keep a deterministic mocked test as a fast UI suite, and report the real renderer/export E2E as blocked with exact missing prerequisite and a runnable command. Do not skip it silently.

### D. Focused Rust/backend checks

Run the fina-scraper focused schema/catalog stdio disposable-Store test and its relevant producer/render tests after frontend work, so the frontend contract remains aligned with the unified catalog. The frontend work must not reopen another Store or alter the 13 backend handlers unless an actual contract defect is found; if backend changes are necessary, preserve the existing unstaged submodule work and update its evidence ledger append-only.

### E. Final checks and evidence

Run focused Rust formatting/check/tests, frontend Video tests/build, and the named Playwright mock and real E2E commands. Append exact commands, counts, prerequisites, and outcomes to `modules/fina-scraper/tests/EVIDENCE.md` only for checks actually run. Do not mark unverified matrix rows tested. Inspect `git status`, the full diff including submodule status, `git diff --check`, and ensure no test outputs/private media were added. Do not claim the broader cutover or full Video family is complete based only on this workflow.

## Definition of done

- The UI calls all 13 targeted tools through the unified MCP transport with exact, revision-pinned schemas.
- The UI completes a real disposable-Store render → persisted EDL → evaluator QA → profile-gated export journey, displaying the **exported** final MP4 separately from the render preview.
- Actual media hash, probe/decode, audio policy and evidence lineage are verified.
- Failure, cancellation, retry and no-TTS behaviors are honest and covered.
- Evidence and final report clearly distinguish passed mock/UI tests, passed real render/export E2E, and any environment-blocked checks.

Start by reporting your observed `git status --short`, exact current catalog/tool signatures, and a concise execution plan. Then implement and test; do not merely return a plan.
