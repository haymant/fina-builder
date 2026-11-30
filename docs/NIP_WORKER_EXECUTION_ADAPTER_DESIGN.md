# NIP Worker Execution Adapter Design

**Status:** Implemented as a Phase 3/6 follow-up on 2026-11-30; core worker execution, durable NIP coordination, typed batch validation, and ingestion are covered by the root workspace tests. The Tauri package remains excluded from workspace verification because its bundled worker binary is missing.
**Scope:** Connect the NIP-owned `AcquisitionSupervisor` to a typed scraper acquisition result, validate it as `AcquisitionBatch`, and persist accepted items only through NIP.
**Data boundary:** This design does not migrate, reconcile, copy, rewrite, or delete legacy NIP or scraper data. It does not touch `TAC_LAKE_DIR`.

## 1. Problem and current boundary

NIP currently starts `fina-scraper mcp --transport stdio`, completes the MCP handshake, retains the subprocess, reports lifecycle status, and shuts it down. The supervisor intentionally has no generic worker-tool-call API. Separately, NIP exposes `ingest_acquisition_item` and `NipService::ingest_acquisition_batch`, which validate an `AcquisitionBatch`, require a current explicit worker/source binding and approved NIP rights, and write one canonical item atomically.

Those pieces are not yet connected. The existing worker `scrape_trigger` is not an adequate bridge: it runs one or more sites, writes worker-lake items/run records, and returns counts and lake paths rather than a typed canonical batch. `export_narrative_for_fina` is transcript/thesis-oriented and requires an existing NIP event ID; it is not a general acquisition-result exporter. The adapter must not fall back to either tool or expose arbitrary scraper MCP tools as NIP product operations.

## 2. Goals and invariants

1. NIP decides **whether, when, and for which canonical source** acquisition runs. Manual triggers and NIP scheduler ticks enter the same NIP job coordinator. Scraper schedules and polling loops are never started or edited by the adapter.
2. Scraper performs fetch/parse/transcription/extraction mechanics and returns typed results. It cannot create NIP sources, grant rights, choose canonical source identity, set NIP review state, or define product job status.
3. A worker result is untrusted input. NIP applies the versioned `AcquisitionBatch::validate` checks and the existing store-level source, binding, rights, locator, hash, timestamp, feature-key, replay, and atomicity checks before committing each item.
4. No NIP service mutex is held across a worker call. NIP rechecks source state, rights, and the reviewed binding immediately before ingest to close the in-flight revocation/change race.
5. Worker calls are allowlisted and typed. The product surface exposes NIP jobs only; it never exposes a generic `tools/call` proxy or silently falls back to legacy scraper writes.
6. Timeouts and retries are idempotent and observable. An uncertain worker result is not blindly re-run as a new job.
7. Only fixture/temporary-root data is used in tests. Existing legacy data remains untouched; this design does not initiate Phase 7.

## 3. Proposed components

### 3.1 `AcquisitionSupervisor` / stdio MCP session

Keep `AcquisitionSupervisor` responsible for process start, readiness, health, cancellation, and shutdown. Add a private typed execution client behind it—not a public generic MCP client. The client owns one JSON-RPC/MCP session for the child lifetime:

- One reader loop parses stdout JSON-RPC messages and dispatches responses by request ID to waiting callers; notifications are handled separately. Child stdout remains protocol-only and stderr remains diagnostic-only.
- A serialized writer assigns monotonically increasing request IDs and writes one JSON-RPC message at a time. Each request has a deadline and bounded response size.
- The handshake negotiates the supported protocol, then `tools/list` is used only to verify that the worker advertises the required `nip_acquire` capability/version. Missing or incompatible capability marks execution unavailable; there is no call to `scrape_trigger` as a fallback.
- The only product operation exposed to the coordinator is a typed method such as `acquire_for_nip(request)`. The method internally calls `tools/call` for the allowlisted `nip_acquire` tool and validates its result envelope. No caller can select an arbitrary tool name.
- The first implementation allows one in-flight acquisition call per worker process, matching the worker's single-run constraint. NIP queues or rejects overlapping jobs rather than racing the child or starting a second scheduler.

A dedicated actor/dispatcher is preferable to holding the current startup-only `mpsc` receiver in a synchronous lock: the actor can correlate concurrent health/shutdown events, return timeouts without corrupting the stream, and prevent one slow caller from consuming another request's response. If an asynchronous transport handler is blocked by the MCP call, use an async actor or `spawn_blocking`; never block while holding `NipService`'s store mutex.

### 3.2 NIP job coordinator and persistence

Add a NIP-owned coordinator, logically separate from worker lifecycle supervision. Both NIP's due-subscription scheduler and the explicit NIP manual-trigger endpoint submit to this coordinator. A future additive NIP job record should include at least:

- NIP-generated `job_id` / idempotency key;
- canonical `source_id`, reviewed `worker_site_id`, and trigger origin (`schedule` or `manual`);
- state (`queued`, `running`, `succeeded`, `partial`, `failed`, `cancelled`, or `indeterminate`);
- requested time/window and bounded item limit;
- worker run ID when known, start/finish timestamps, accepted/rejected item counts, and bounded safe error/diagnostic text.

Persist the NIP job as `running` before dispatch. Update terminal state and per-item outcomes after return/ingest. On restart, a job left `running` is recovered as `indeterminate` unless an idempotent worker status/result lookup proves its outcome. Never infer success from worker files, worker run paths, or the existence of a file. Any new table is an additive NIP schema change for job lifecycle, not a legacy-data migration.

### 3.3 Scraper-side `nip_acquire` operation

Add a dedicated worker MCP tool (name/version fixed by the protocol) that performs one NIP-requested acquisition pass for exactly one configured worker profile and returns typed acquisition output. It must:

- accept an NIP-generated `job_id`, exact `worker_site_id`, request window/`as_of`, and a bounded output limit; reject unknown fields and invalid profile IDs;
- execute one pass only—no scheduler, no arbitrary site list, no schedule CRUD, no backload, and no caller-authored source configuration;
- return the worker run ID, producer/version, start/end time, per-item output, and bounded diagnostics; echo the request job/profile identity so NIP can verify it;
- return an explicit `no_items` outcome with an empty result list when no item was acquired, rather than manufacturing an empty `AcquisitionBatch` (the current batch validator requires at least one item);
- report partial/failure outcomes explicitly and never disguise a failed pass as an empty success;
- use NIP-provided source identity only as request context, not as permission to register/change it. NIP verifies every returned source/profile identity against its own current binding.

The worker result may carry one or more one-item `AcquisitionBatch` envelopes. The current NIP service accepts exactly one item per batch, so the coordinator validates and ingests each one-item batch sequentially; a future atomic multi-item store API is a separate change. NIP stamps or verifies the canonical `source_id` from the current explicit binding and requires `worker_source_key` to equal the requested worker profile. The worker never gets to select an arbitrary NIP source.

Implement the worker tool by factoring/reusing acquisition mechanics, not by calling its own `scrape_trigger` MCP tool. The existing `scrape_trigger` path writes worker-lake item/run artifacts and returns summary counts/paths, so it is not the NIP result contract. Worker-only retry/dedup state may remain subordinate operational state; it must not create a competing product schedule or user-visible job lifecycle. If implementation must retain any existing worker-lake operational writes, document them explicitly and keep them read-only to the NIP product surface.

Because `fina-scraper` remains a standalone submodule and the root workspace avoids linking its incompatible `rmcp` dependency, keep the process boundary. Define the JSON wire schema/version and compatibility fixtures in both repos; do not solve contract drift by importing the scraper crate into `nip-engine`. Before worker-side code changes, update the scraper implementation plan and append its required test evidence per the submodule's contributor rules.

## 4. End-to-end execution flow

1. A NIP scheduler tick or manual NIP trigger submits a source to the same coordinator. The worker's legacy schedule inventory is diagnostic input only.
2. NIP loads the source and binding. It requires an active NIP source, approved rights, an explicit current `bound` review record, an enabled current worker profile, compatible kind, exact canonical locator evidence, and no active NIP job for that source/profile. Failure means no worker call.
3. NIP generates an idempotent job ID and persists a `running` job record, then releases the service/store lock.
4. The typed supervisor method sends one `nip_acquire` request to the retained child. It verifies the JSON-RPC ID, MCP success state, protocol version, echoed job/profile IDs, response bounds, and worker run metadata.
5. For each returned item, NIP constructs/deserializes one `AcquisitionBatch` using the NIP-bound source identity and exact worker profile key. It runs `AcquisitionBatch::validate`; malformed, unsupported, mismatched, oversized, or evidence-invalid output is rejected.
6. Before each item is stored, NIP reacquires its service/store lock and revalidates active source state, rights, explicit binding, locator/kind evidence, and source identity. The existing store transaction then validates hashes/timestamps/idempotency and atomically writes the canonical event, transcript, and accepted derivation data.
7. NIP records item outcomes and final job state. Exact replay is a no-op. Changed payload under the same source-native identity is a conflict. If some items commit and a later item fails, the job is `partial`; each item remains transactionally atomic and the accepted count is explicit.

A successful `no_items` worker response completes the NIP job with zero accepted items and no `AcquisitionBatch` ingestion attempt.

## 5. Failure and retry policy

- **Worker unavailable / missing capability:** NIP marks the job failed before acquisition; no legacy tool fallback.
- **Invalid request or stale rights/binding:** reject before dispatch; no worker side effect.
- **Malformed JSON, wrong protocol/version, wrong job/profile/source identity, unsupported `AcquisitionBatch`, invalid evidence, hash mismatch, bad timestamps/URL, or unregistered feature key:** reject that result; no partial write for that item; record a bounded diagnostic in NIP.
- **Worker explicit failure:** terminal failed unless worker marks a retryable status and NIP policy permits the same idempotency key.
- **Timeout/process exit after dispatch:** mark `indeterminate`, not success. Query a future worker result-by-job-ID operation or retry the same idempotency key only when the worker contract guarantees deduplication. Do not create a fresh job ID and refetch blindly.
- **Rights/binding revoked while running:** the final NIP recheck rejects ingestion, even if the worker completed successfully.
- **Cancellation:** NIP records cancellation intent and uses MCP cancellation if supported; otherwise it terminates/cancels the supervised request safely. Shutdown still reaps the child. A late result is ignored unless the job remains valid and NIP explicitly reconciles it.
- **Secrets and environment:** keep the launch environment cleared/minimal. Pass only explicitly required worker configuration through a controlled allowlist; never log provider secrets or inherit the ambient shell environment.

## 6. Implementation and verification gates

1. **Contract/capability:** specify the worker tool request/result schema and capability version; add JSON fixtures and compatibility tests. NIP remains unable to call arbitrary tools.
2. **Worker operation:** add the one-profile `nip_acquire` tool, reusing acquisition mechanics and proving no scraper schedule mutation or second poll loop. Append worker evidence to its required test ledger.
3. **NIP dispatcher/job state:** implement MCP response correlation, timeouts, shutdown behavior, NIP-owned job persistence, and typed coordinator entry points. Test with a deterministic fake MCP child.
4. **Validation/ingestion integration:** fixture-test zero, one, and multiple one-item batches; replay, changed payload, stale binding, rights revocation, disabled/missing profile, malformed protocol, timeout, and worker restart cases. Assert no partial NIP row for rejected items and no legacy schedule/config writes.
5. **Product journey:** exercise both a manual NIP trigger and NIP scheduler dispatch through the same coordinator; assert one canonical NIP event, NIP-owned progress/status, no direct scraper UI/tool writes, and explicit result provenance. Use disposable roots and loopback fixtures only.

## 7. Explicit non-goals

This proposal does not implement the adapter, enable a generic scraper MCP bridge, add worker schedule operations to NIP, migrate legacy Parquet/SQLite/YAML/transcript data, consolidate physical stores, modify TAC/R&D artifacts, or change source-rights policy. Phase 7 remains out of scope; no legacy migration or production-data probe is authorized by this design.
