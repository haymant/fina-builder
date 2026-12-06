# NIP entity, narrative-feature, and QLib experiment study

**Audit date:** 2026-12-05  
**Repository snapshot:** `main` at `f1d9082`  
**Scope:** NIP Entities, Narrative Feature Builder, Feature Sets, sidecar capabilities, entity-to-equity mapping, TAC lake ingestion, QLib ablation/A-B evaluation, operating guide, and latest narrated-video restoration commits.  
**Change scope:** study only; no product code changed for this report.

## Executive finding

The product already has most of the *data plumbing* for a separate fina-scraper-to-TAC narrative feature flow: fina-scraper can export `narr-v1` symbol/date Parquet and a manifest; TAC already exposes `ingest_narrative_features`; TAC validates and upserts those rows into `family=narr`; and QLib discovers and merges `narr` alongside other feature families. The important remaining gaps are not “there is no ingestion tool.” They are (1) NIP’s reviewable entity resolution is not bridged in the current UI to fina-scraper’s ticker/FIBO mapping or TAC’s symbol master, (2) the NIP UI’s Builder and Feature Sets are canonical-store baseline/configuration workflows, not the equity-aligned exporter, and (3) there is no completed, sufficiently powered, out-of-sample QLib A/B run with run IDs and comparative results.

A seeded end-to-end test has demonstrated export → TAC ingest → timestamp-compatible QLib merge. That is useful integration evidence, not proof that narrative features improve the R&D model: the seeded export contained only a few rows and the documented QLib dispatch was blocked by date-window, split, label, and coverage constraints. The 180-day podcast experiment was also blocked earlier by absent usable symbol mappings/tier-2 rows and no bars. **No successful comparative QLib A/B metrics are verified in the evidence reviewed here.**

The highest-value next increment is a reviewed, append-only crosswalk from NIP canonical entities to a canonical equity/security identifier and TAC `(market, symbol)`, followed by a clearly auditable adapter from accepted NIP evidence into the existing `narr-v1` contract—or an agreed single canonical source for that export. Then run pre-registered, identical QLib workflows with treatment differing only by the narrative feature list.

## 1. Current architecture and data boundaries

```text
NIP acquisition / retained event and transcript
        │
        ├── mentions + evidence spans ──> NIP entity resolution history
        │                                   └── accepted-claim/entity links
        │                                        └── NIP as-of feature snapshot
        │
        └── current NIP UI: event-linked narrative family baseline build
                                            └── versioned family-key Feature Sets
                                                (not QLib feature data)

fina-scraper lake (separate entity/claim tables + ticker gazetteer)
        ├── query_entities / query_symbol_features
        └── export_symbol_features ──> staged narr-v1 Parquet + manifest
                                            │ explicit tool call
                                            ▼
TAC lake: features/market=US/timeframe=1d/family=narr/symbol=<SYM>.parquet
        ├── ingest validation, upsert, symbol registration, coverage
        └── tac-qlib loads narr + ta/sp/macro ──> rd_validate / train / evaluate / backtest
```

These are related but not yet a single end-to-end user workflow. NIP’s canonical DuckDB, fina-scraper’s narrative lake, TAC’s lake, and the QLib R&D sidecar each have different responsibilities and IDs. In particular, neither the NIP UI’s event-linked feature build nor its Feature Set is implicitly consumed by `export_symbol_features` or by TAC.

### 1.1 NIP Entities tab

`src/features/narrative/components/EntitiesView.tsx` currently:

- requires an explicit `as_of`, queries fina-scraper `query_entities` for the preceding 24 hours (up to 100 rows), and refreshes on demand;
- presents fina-scraper entity/ticker, extraction tier, review status, sentiment, trend, and co-occurrence fields;
- on selection, asks fina-scraper for top claims and, if a ticker is already present, `query_symbol_features` at the same `as_of`;
- explicitly tells the user that this is the fina-scraper lake, not the NIP claim ledger, when it is empty.

It does **not** currently display NIP’s canonical `nip_entities` / `nip_entity_mentions`, review unresolved mentions, link NIP claim mentions to resolved entities, or create/review a NIP-entity-to-TAC-symbol mapping. The frontend `scraperApi.ts` also has no wrappers for `list_nip_entity_mentions`, `list_nip_entities`, `review_nip_entity_mention`, `list_nip_entity_resolution_history`, or `list_nip_claim_entity_links`.

The backend is not devoid of resolution capability. The NIP store has mention evidence, `ticker_hint`, a resolution status, canonical entity records, append-only resolution history with `known_at`, claim/entity links, and `review_entity_mention` to resolve or reject a mention. The fina-scraper MCP runtime exposes corresponding `list_nip_*` and `review_nip_entity_mention` handlers, as well as `compute_nip_feature_snapshot`. That snapshot is as-of and filters to accepted claims and the latest resolution known by `as_of`. This is a **UI / cross-system identifier bridge gap**, not absence of all NIP backend resolution APIs.

There is a second UI semantics mismatch worth correcting: `NarrativeFeatureBuilder.tsx` labels its default choice “Latest event from selected worker,” but `list_narrative_events` takes no worker parameter and returns up to 200 recent canonical events across sources. The UI selects the first result. Either filter by an explicit worker/source or rename the option so it does not imply a filter that the tool does not apply.

### 1.2 Narrative Feature Builder

`NarrativeFeatureBuilder.tsx` loads `list_narrative_events` and `latest_narrative_features`, selects one event and one or more of eight keys (`entities`, `sentiment`, `radar`, `timeline`, `graph`, `claims`, `hypotheses`, `engineered_features`), then calls `build_narrative_features`.

The current `create_narrative_build` implementation in `crates/nip-store/src/fina_runtime_ext.rs` is explicit about its present scope: it records an input hash, algorithm version (`narrative-baseline-v1`), event/source/content/timing provenance and a succeeded result, but the persisted values are only `{"available": true, "family": ...}`. It does not calculate sentiment, mention velocity, novelty, equity aggregates, numeric training rows or QLib features. “Build succeeded” therefore means the event-linked baseline record was persisted—not that a feature computation or equity signal exists.

### 1.3 Feature Sets and NIP research simulation

`NarrativeFeatureSets.tsx` saves versioned selections from the same eight family keys, with an optimistic revision hash. The store creates family-key definitions and versions, but those definitions are baseline metadata (`{"family": key}`), not formulas or a concrete export schema. Feature Sets is useful as configuration/revision groundwork, but it is not yet the feature-field list consumed by a QLib run.

NIP’s `create_research_experiment` requires `execution_mode="simulation"`, four variants (`baseline`, `ablation`, `control`, `treatment`), and a pinned feature-set version. `run_research_simulation` deliberately writes empty metrics and states “Configuration replay only; no market-performance data supplied.” Use it only for its stated simulation/configuration role. It is **not** TAC QLib training, backtesting or an A/B performance result.

### 1.4 fina-scraper equity query and export

The current fina-scraper tools include `query_entities`, `query_claims`, `query_sentiment_trend`, `query_novelty`, `query_symbol_features`, and `export_symbol_features`. The query/entity screen is a 24-hour operational view; the export is the separate daily QLib data path.

`export_symbol_features` validates symbols, reads the fina-scraper lake in point-in-time mode, selects rows linked to the requested ticker, applies its tier filter (default `tier2_llm`), computes daily `narr-v1` values, and writes files under the scraper lake’s `_exports/narrative-features` staging area. It does **not** write into TAC directly. An unmapped symbol is reported/skipped as `symbol_unmapped`; the exporter does not guess.

The v1 daily export contains `t` plus narrative columns including sentiment mean/z/trend/momentum, mentions, burst ratio, distinct sources, claim/corroboration counts, verified share, novelty, price return, and coverage. The manifest records `as_of`, tier, requested and skipped symbols, schema, rows, per-column null ratios, hashes and per-row snapshot triples.

**T-1 contract:** for trading day `T`, snapshot at 09:00 America/New_York and attach the row to the prior trading day `T-1` at 16:00 ET. The features use the 24-hour window ending at the snapshot; `t` is the attachment timestamp, not the computation time. Rows whose snapshot is after `as_of` are omitted. Strict mode is the default and excludes reconstructed backloads at historical snapshots. `reconstruction=true` is an explicit backtest/event-study mode: such values must remain labelled reconstructed and must not be described as live-captured. No forward-fill is appropriate for missing narrative evidence; `narr_coverage_24h` exists to distinguish no usable coverage from observed values.

The short-name alias fix in fina-scraper addresses a real historical corpus issue: `Nvidia`, `Apple`, and `Microsoft` aliases were added to the ticker gazetteer and NLP extraction, with tests for matching, word boundaries, deduplication and claim subject. That is improvement, not blanket proof that every old corpus item is correctly resolved. “Apple” is ambiguous outside financial contexts; alias hits still need cautious provenance/quality treatment, and Tier 2/review filters remain important.

### 1.5 TAC ingestion and QLib support already present

TAC’s `ingest_narrative_features` is registered as a lake tool. It validates `narr-v1`, manifest/file paths, the allowlisted columns, per-file hashes, rows and column names, uniqueness and RFC3339 timestamps, symbols/files agreement, and `t <= as_of`; validation completes before the write phase. It supports dry-run, `family=narr` upsert by `t`, adding previously unknown symbols to the symbol table and updating family coverage. It stages merged files and casts exported text timestamps to the lake’s timestamp type.

The target layout is:

```text
$TAC_LAKE_DIR/features/market=US/timeframe=1d/family=narr/symbol=<SYM>.parquet
```

`modules/tac-qlib/tac_qlib/data/config.py` already includes `narr` in `FEATURE_FAMILIES`, reads and outer-merges the family partitions by `t`, and coerces timestamps. The QLib handler discovers feature columns and normalizes them to `$field` names. The workflow YAML allows free-form field names, subject to dataset preflight, so `$narr_*` does not require a new field enum.

The store/ingest contract is materially ahead of two stale passages in older docs:

- `modules/fina-scraper/docs/NARRATIVE_FEATURES.md` (version 1.9, 2026-11-26) still says fina-builder lacks an ingestion tool;
- the beginning and older sections of `FINA_BUILDER_E2E_READINESS.md` repeat that the extension is missing.

Later sections of the same readiness file document the implemented tool, the seeded export/ingest, the timestamp fixes and T-1 verification. Documentation needs reconciliation; do not use its old “still missing” lines as current status.

## 2. What is genuinely missing for entity-to-equity feature flow

| Area | Present | Gap / implication |
|---|---|---|
| NIP entity identity | Canonical NIP IDs, mentions, evidence spans, resolution decisions/history and claim links in DuckDB/MCP | IDs are not TAC symbols and are not necessarily standard security identifiers. The current Entities UI does not expose this queue. |
| fina-scraper entity mapping | `fixtures/tickers.yaml`, entity rows retaining canonical identifiers/ticker strings, short-name aliases and `query_symbol_features` | Separate mapping path from NIP resolution. A NIP-resolved `nip-entity-*` does not automatically become a scraper FIBO entity/ticker row. |
| TAC symbol target | TAC symbol master, `family=narr` partitions, and the dormant NIP `nip_entity_instruments` schema (migration 0023) | The NIP mapping table has no store CRUD/history methods, MCP handler or UI; it is not yet a working bridge to `(market, symbol)`. Activate and extend that schema rather than adding a duplicate mapping table; include listing/issuer distinctions, effective dates and ambiguity handling. |
| NIP accepted evidence → export | NIP event/claim resolution and as-of snapshot APIs; scraper export and manifest | The current exporter reads the fina-scraper lake. Merely resolving a NIP mention does not make that mention/claim part of the scraper export input. An explicit, provenance-preserving adapter or a shared canonical evidence source is needed. |
| Point-in-time manifest | Export provides snapshot metadata; ingest validates row timestamps against `as_of` | Add ingestion checks for the manifest’s per-row `snapshots` metadata and its consistency with `t` and the T-1 calendar rule; do not assume `t <= as_of` alone proves the snapshot contract. |
| QLib inclusion | `narr` family loading, merge and feature discovery | Must verify real non-null signal coverage in selected fit/valid/test windows, feature-missingness policy, price-bar coverage and label/split feasibility before dispatch. |
| Evaluation | R&D sidecar supports dataset validation, train, evaluate, predict/backtest and experiment/run tracking | No verified paired baseline/treatment run IDs or metrics in the historical evidence. NIP simulation APIs cannot fill this gap. |

### Recommended identity contract

Add an explicit, reviewed crosswalk rather than silently assigning tickers by display name:

```text
NIP entity ID + entity kind
  -> canonical company/security identifier (e.g. FIBO entity)
  -> TAC market + symbol + listing/exchange
  -> decision status, reviewer, reason, evidence, known_at,
     effective_from/effective_to, mapping version, source aliases
```

Model issuer/company separately from listed security. A company may have multiple listed securities, share classes, ADRs or markets; a bare ticker can be reused over time. Permit `unresolved`, `ambiguous`, `resolved`, `rejected` states. Store append-only decisions and corrections. Require an explicit, reviewable instrument choice before an equity feature row is emitted. Preserve the raw mention, evidence span, event/claim IDs and mapping decision in provenance. Keep unmapped entities visible and excluded rather than making a best guess.

For the first production increment, reuse the existing fina-scraper `narr-v1` exporter/ingester as the output contract. Decide whether to (a) adapt accepted NIP claims/events into the scraper’s canonical lake through a supported API, or (b) implement a NIP-native exporter to the same versioned contract. Do not directly edit Parquet or silently duplicate data between DuckDB stores. Record source lineage so NIP-native and scraper-native contributions can be distinguished and deduplicated.

## 3. Matrix count: what “14 missing_in_fina” does and does not mean

`modules/fina-scraper/docs/NIP_RUNTIME_CAPABILITY_MATRIX.json` says it was captured on 2026-12-02 and explicitly defines `counts.missing_in_fina` as progress across the *original missing-name inventory*, excluding rows marked `implemented_fina_handler_tested`. It also says the NIP/fina/shared and schema-mismatch counts remain captured baseline counts, and warns that a handler test is not full runtime/UI acceptance parity. Thus **14 is not a current count of features absent from the checkout or a count of tasks that can simply be completed in this workflow**.

The detailed rows’ status grouping and top-level totals do not reconcile cleanly: the parsed row statuses include 133 `implemented_fina_handler_tested`, four `shared_schema_mismatch`, one `shared_schema_match_behavior_unverified`, and one `missing_from_fina_runtime`, while the same document reports `handler_tested: 120` and the original missing count of 14. The discrepancy must be repaired by regenerating counts from the detailed rows and defining the denominator and status transitions. The one explicit runtime-missing row (`trigger_nip_acquisition`) is not a dependency of entity resolution → narrative export → QLib. Resolve the inventory discrepancy separately; do not promise all 14 can be closed as part of this study or equate schema parity with safe behavior.

## 4. Prioritized implementation plan

### P0 — Reconcile contract and evidence (small, immediate)

1. Update `NARRATIVE_FEATURES.md` and the readiness document’s old “ingest missing” passages. Keep historical blocker narratives but label them superseded by later implementation/evidence.
2. Recompute the parity matrix counts from the rows; define the original missing-name denominator, current status categories, test scope and captured date. Report handler-tested, runtime-registered, UI-wired and acceptance-verified as separate states.
3. Fix the Narrative Feature Builder’s worker label/filter mismatch; add a worker/source selector only if the user-facing workflow requires it.
4. Document that NIP feature builds and Feature Sets are not the scraper equity feature export or QLib runs.

### P1 — NIP entity review and symbol crosswalk (critical product gap)

1. Add typed frontend wrappers for the existing NIP mention/entity/resolution/link tools and surface an unresolved-mentions queue in NIP Entities.
2. Allow evidence review, resolve/reject with reviewer and reason, and inspect append-only history. Resolve a mention to a canonical company/security entity; do not conflate that action with a ticker assignment.
3. Operationalize the existing `nip_entity_instruments` schema with versioned, time-aware store methods, MCP tools and a TAC symbol lookup/review control. Store issuer-vs-security type, market/exchange, listing validity and ambiguity. Make the decision and source evidence auditable; avoid a parallel crosswalk table.
4. Provide API/tool contracts to export reviewed mappings and expose unmapped/ambiguous counts. Keep the existing fina-scraper `query_entities` view visible but label its data source and mapping status clearly.
5. Expand short-alias tests and adjudicated evaluation for finance-context false positives. Keep aliases deterministic and configurable; ambiguous aliases must not silently become Tier-2 thesis facts.

### P2 — Connect NIP evidence to an equity feature source

1. Select the canonical route: supported NIP→scraper lake adapter, or NIP-native exporter to the same `narr-v1` contract. Decide ownership, deduplication key, source lineage and allowed review/tier statuses first.
2. Ensure every emitted row is keyed by the reviewed TAC security symbol and a decision-time snapshot; retain `event_id`, `claim_id`, mention/evidence IDs, source IDs, mapping revision and formula version in an audit sidecar/manifest (not as unapproved extra Parquet columns).
3. Pin formula/feature schema versions and tier filters. Keep `null` distinct from zero; add a coverage indicator, never forward-fill news features. Treat reconstructed backloads as a separately labelled cohort.
4. Validate T-1 snapshot triples in TAC ingest: one snapshot entry per row, `snapshot_at <= as_of`, expected timezone/09:00 ET snapshot and `t` equal to the prior trading day’s 16:00 ET attachment, subject to the documented calendar fallback. Reject mismatches without writes.
5. Harden multi-symbol write reliability: validation already precedes writes and merged files are staged, but the final file renames occur sequentially. Add failure-injection tests and either rollback/journal behavior or clearly defined recovery/idempotent semantics for a mid-commit filesystem failure.

### P3 — Production-grade QLib experiment and data-quality gates

1. Add an experiment manifest tying together mapping/export hashes, feature set/schema versions, exact columns, dates, symbols, `as_of`, reconstruction flag, lake coverage, bar data fingerprint, YAML hash, code/model version, seed, processor configuration and QLib run IDs.
2. Gate dispatch on enough train/validation/test rows after label lookback; per-symbol daily bars; nonzero narrative coverage; finite/non-null treatment fields in fit and evaluation windows; and no feature leakage across decision timestamps.
3. Test missingness end to end. The handler defaults include a `Fillna` processor, while the narrative contract says not to forward-fill. Ensure the configured workflow does not collapse “no evidence” into an indistinguishable neutral zero; preserve `narr_coverage_24h` and document any fill policy explicitly.
4. Run paired walk-forward experiments as described in §6. Report all failed or blocked legs with a reason and no fabricated metrics.

## 5. Test and acceptance plan

| Layer | Tests / acceptance criteria |
|---|---|
| NIP entity store | Unit tests for mention evidence, resolve/reject, new/existing canonical entity, append-only history, latest-as-of decision, invalid/missing entity, claim-entity link, stable pagination and no future decision leaking into past `as_of`. |
| Symbol crosswalk | Valid ticker/security/listing mappings; same issuer with multiple securities; stale/effective dates; duplicate/ambiguous ticker; aliases and false positives; reviewer/reason required; reject does not map; corrections append history; query “as known at” reproduces prior state. |
| NIP UI | Unresolved queue displays quote/span/source/event; review action persists and refreshes; symbol picker distinguishes issuer/security/market; ambiguous/unmapped states do not enable export; history visible; loading/error/sidecar-unavailable behavior; accessibility and component tests. |
| Feature Builder / Feature Sets | Test actual semantics, not just “succeeded”: event filter matches its label; built numerical values/formulas or clearly labelled baseline-only output; deterministic idempotency and provenance; feature set revisions/hash/conflict behavior; do not imply QLib readiness. |
| Scraper extraction/export | Existing alias, boundary, deduplication and claim-subject tests; add finance-context precision/recall test set; strict PIT excludes late-ingested items; `as_of` and snapshot boundaries; `tier2_llm`/`any` filters; unmapped skip; stable export/hash; null/coverage formulas. |
| TAC ingest | Existing dry-run, idempotent/upsert, timestamp cast, path-containment, schema/extra-column, future timestamp, hash and row-count tests; add snapshot-triple-to-`t` validation, reconstruction label check, crosswalk provenance/manifest checks, duplicate/empty symbols, unknown-symbol registration, all-or-recover behavior under injected rename failure. Rejected manifest must leave all partitions, symbols and coverage unchanged. |
| QLib integration | Existing family inclusion, cross-family merge, timestamp coercion, common-field discovery and bar-span coverage tests; test sparse/missing narr rows, no accidental forward-fill/zero interpretation, coverage indicator and reproducible field list. |
| Workflow preflight | Same universe/date/label requires enough bars for label lookback and disjoint train/valid/test; rejects empty fit windows, all-null treatment fields and unavailable symbols; treatment fields discoverable by QLib; baseline does not name narr fields. |
| End-to-end acceptance | Run export→dry-run→ingest→readback→QLib dataset preflight on a representative, sufficiently long window with real bars and reviewed symbol mappings. Assert exact hash/rows/columns, no look-ahead, usable coverage in all splits, train/evaluate both legs, persist distinct QLib run IDs and produce a comparison report. No “A/B passed” without both completed legs and metric artifacts. |

Existing evidence includes NLP alias unit tests; TAC narrative ingest regression tests for idempotency/upsert, `t` casting, schema, extra columns, future timestamps and hash rejection; and `tests/test_narr_family.py` for family discovery/merge/coverage. The readiness document records a seeded TAC ingest and T-1/QLib merge verification, including a fix for the text-vs-timestamp merge and the date-key shadowing issue. This report did **not** rerun the test suites; those are inspected code/evidence scopes, not a fresh green CI claim.

## 6. Leakage-safe QLib A/B evaluation protocol

### 6.1 Define the experiment before dispatch

- **A (baseline):** current agreed non-narrative feature list (bars plus the same TA/SP/macro features intended for both arms).
- **B (treatment):** exactly A plus a pre-registered allowlist of `$narr_*` features. Do not change labels, symbols, universe, data dates, train/validation/test boundaries, processor fitting windows, model, hyperparameters, early stopping, seed, strategy, benchmark, transaction costs or execution assumptions.
- Pin one export tier. For a thesis-grade initial test, use `tier2_llm`; run a separately labelled `any` or reconstructed cohort only as a different experiment, never blend it silently.
- Pre-register the primary outcome (for example mean out-of-sample Rank IC or a fixed portfolio metric) and secondary metrics, and set minimum signal coverage and decision rules before looking at results.

### 6.2 Point-in-time and data gates

1. Use a common explicit `as_of` and preserve the exporter’s per-day `snapshot_at`/`t` metadata. Understand that `T`’s 09:00 ET snapshot is attached to `T-1`’s 16:00 ET row; align labels/execution to this exact contract. Do not reinterpret `t` as the feature computation timestamp.
2. Strict mode is required for a live-captured point-in-time claim. If `reconstruction=true`, label it reconstructed, keep it isolated from the primary result, and disclose that historical availability was reconstructed from publication time.
3. Verify every feature input was known at its snapshot: publication and ingestion availability, NIP resolution/review `known_at`, mapping decision `known_at` and effective validity, and accepted claim status. Historical crosswalk corrections must not be applied retroactively unless the evaluation explicitly tests a reconstructed mapping policy.
4. Verify the daily bar calendar, label lookback and split sizes. Exclude weekends/holidays per the export calendar. Require enough eligible rows after label lookback for all configured train/validation/test ranges; do not “fix” a short sample by overlapping splits or looking ahead.
5. Check narr field non-null/finite ratios separately in train, validation and test; report `narr_coverage_24h` and per-symbol coverage. A structurally present column with 100% NaN is not treatment exposure. Confirm configured processing does not forward-fill or make missing narrative indistinguishable from zero.

### 6.3 Run and compare

1. Run `rd_status` to confirm lake root, symbol/bar coverage, date spans and discovered feature fields.
2. Create A and B workflow YAMLs from the same frozen config; B changes only feature fields. Run the sidecar’s dataset/validation preflight for each. Save the normalized configs and their hashes.
3. Train both legs with matched seed and parameters; record distinct QLib run IDs and logs. Evaluate both on identical untouched out-of-sample dates; run prediction/backtest only under identical strategy and cost assumptions.
4. Compare IC, ICIR, Rank IC, Rank ICIR and (if backtested) return, Sharpe, max drawdown and turnover. Include per-fold/per-period tables, feature coverage, field availability, leakage audit and baseline-minus-treatment paired differences. Use paired time-block bootstrap/confidence intervals or another pre-specified dependent-time-series test; do not infer significance from a single lucky seed/fold.
5. Use multiple chronological walk-forward folds and, where feasible, multiple seeds. Report both aggregate and regime slices chosen before reviewing outcomes. A practical success claim requires repeatable out-of-sample improvement on the pre-registered primary metric, reasonable confidence intervals, adequate coverage, no material risk deterioration and a passed leakage audit. Otherwise report neutral, inconclusive or harmful results honestly.
6. Store the dataset/export/manifest hashes, mapping revision, configuration, code/model version, run IDs and metric artifacts with the experiment. NIP’s configuration replay may track a pointer to this experiment, but it cannot replace the QLib runs/results.

### 6.4 What the historic runs establish

The 2026-11-26 readiness evidence records a seeded export and TAC ingest (9 rows, 3 dates per symbol), `t` casting to timestamp and a T-1 row surviving the QLib family merge. It then records **no dispatch, no QLib run IDs and no metrics**: the small date window was too short for the configured split and forward label. In the separate 180-day podcast attempt, the gazetteer gap yielded no usable ticker-mapped/tier-2 feature rows, and that lake also lacked bars. Short-name aliases were subsequently fixed in NLP and have tests, but this does not retroactively prove the corpus is sufficient. These are the reasons a new, better-covered run is still required.

## 7. Operator guide: what can be done now

### 7.1 Current NIP screens (canonical narrative records/configuration)

1. Start the fina-scraper sidecar and make sure NIP’s canonical store is initialized. Set/choose an explicit `as_of`; the Entities view uses it as the end of its 24-hour window.
2. Open **Entities** to inspect fina-scraper lake entities, tiers, claims, sentiment/co-occurrence and ticker features. This is not the NIP review queue. If the entity has no ticker, there is currently no UI action here that maps it to TAC; do not expect row selection to create one.
3. In **Narrative Feature Builder**, select one of the available canonical events and family keys, then build. Treat the current result as an event-linked `narrative-baseline-v1` persistence record, not a real computed equity vector.
4. In **Feature Sets**, save/revise a named selection of family keys. This versions configuration only. Do not interpret a set as uploaded to the TAC lake.
5. NIP **Research Experiment** simulation is configuration replay only and returns empty market metrics. Do not use it as a QLib A/B report.

### 7.2 Current fina-scraper → TAC → QLib route

This is the working route for the separate fina-scraper-derived equity features; it does not automatically incorporate NIP-native claims that are absent from that lake.

1. Confirm the symbol maps in `fixtures/tickers.yaml`/the scraper lake and that the TAC lake has enough daily bars for the intended dates and label. Check `query_entities` and `query_symbol_features` at an explicit `as_of`; investigate `symbol_unmapped`, sparse data, and tier/review status before exporting.
2. Call fina-scraper `export_symbol_features` with explicit `symbols`, `start`, `end`, `timeframe="1d"`, `tier="tier2_llm"`, `as_of`, and `reconstruction=false` for the primary live-availability cohort. Inspect the returned `manifest_path`, manifest hash, `skipped_symbols`, row counts, null ratios, snapshot triples and feature coverage. Ensure the export spans all dates required by the QLib splits and label warm-up; do not assume the small seeded range is sufficient.
3. Call TAC `ingest_narrative_features` with the returned `manifest_path` and `dry_run=true`. Review proposed symbols, rows, columns, coverage and any validation errors. Then call it again with `dry_run=false` only after the dry-run matches expectations.
4. Read back the per-symbol `family=narr` partition and `coverage.parquet`; verify timestamp type, row counts, exact columns, T-1 times, non-null/coverage values and merge with TA/SP. Confirm the TAC symbol/bar datasets cover the same dates.
5. Use `rd_status` to confirm symbols, date spans and `$narr_*` discovery. Construct matched A/B workflow YAMLs and validate both before training. A omits narr fields; B adds only the selected narr allowlist. If either validation fails, do not dispatch; fix data coverage/splits rather than weakening leakage controls.
6. Run both through the QLib R&D tools (dataset/preflight, `rd_train`, `rd_evaluate`, and, when part of the protocol, prediction/backtest and experiment/run tracking). Save both run IDs and all artifacts. Follow §6 to compare metrics. If no run ID exists, report the run as blocked, not as a result.

### 7.3 What must wait for implementation

To use NIP-native extracted entities and claims in TAC, first build the reviewed NIP entity-to-security crosswalk and a supported, lineage-preserving path from those reviewed claims into the `narr-v1` export source. Until then, the direct export is only as good as fina-scraper’s own mapped lake. There is no safe UI-only workaround, and hand-writing Parquet is not an acceptable substitute for the governed TAC ingestion tool.

## 8. Latest narrated-video restoration commits (grouped study)

These commits address a separate NIP workspace capability requested alongside this architecture study. They restore media-path resolution/recovery and add an actual host-side TTS bridge. They should not be confused with entity resolution or QLib readiness.

### `977cd66` — `fix: resolve rendered video previews in workspace` (2026-12-04)

The change resolves managed media paths through configured `NIP_MEDIA_DIR` or the lake/media fallback, validates canonical containment, scopes the resulting asset to Tauri’s asset protocol, and lets the workspace hydrate a previously successful render asset/job. The commit changes `src-tauri/src/nip_http.rs`, the video API/workspace and API tests. Tests cover path containment/symlink cases and the API/recovery behavior. This fixes a managed-host preview/recovery boundary; it is **not evidence by itself of a fresh successful LinkZag renderer run**.

### `b30566b` — `feat: integrate Comfy Qwen3-TTS narration in Video Workspace` (2026-12-05)

This adds a trusted Tauri host bridge to local ComfyUI Qwen3-TTS: literal loopback validation/readiness checks for required nodes, bounded request/output handling, managed FLAC output, `ffprobe` facts/hash metadata, persisted narration cues, and workspace controls/readiness behavior. Rust tests cover selected endpoint/audio contracts; UI/API and Playwright coverage exercise the wrapper and workspace flows. Historical E2E evidence from before this change proves a LinkZag render/export chain only as a **silent** video with TTS unavailable. No reviewed evidence here shows a genuine Qwen synthesis followed by a successful narrated mux/export runtime smoke. Therefore the commits materially implement the missing path, but narrated-runtime success remains an explicit test target: confirm Qwen node readiness, generate speech to a managed FLAC, verify audio facts/hash and cue persistence, mux/render, inspect the final MP4’s audio stream and playback, then test failure and retry paths. Keep LinkZag rendering/recovery and speech synthesis as separate acceptance checks.

## 9. Recommended completion order and exit criteria

1. **Reconcile docs and parity matrix.** Exit when all counts derive from statuses and stale claims are marked superseded.
2. **Ship reviewed NIP entity resolution UI + security-symbol crosswalk.** Exit when ambiguous/unmapped cases fail closed and historical decisions reproduce by `as_of`.
3. **Connect accepted NIP evidence to a versioned, PIT `narr-v1` source.** Exit when lineage, snapshot triples, tier/review and reconstruction labels are auditable and TAC rejects tampering/mismatch without writes.
4. **Complete robust ingest and QLib missingness tests.** Exit when dry-run/real ingest/readback and family merge are proven on representative multi-symbol data with usable coverage.
5. **Run the pre-registered A/B experiment.** Exit only after both legs have distinct QLib run IDs, equal non-narrative configs, sufficient out-of-sample signal coverage, leakage checks and a comparative result report. This may conclude that the feature is neutral or harmful; that is a valid falsifiable outcome.
6. **Separately smoke-test narrated video.** Exit only after a fresh TTS-generated audio asset is actually present and verified in the final exported video; a recovered silent render does not meet this criterion.

## Source pointers reviewed

- NIP UI: `src/features/narrative/components/EntitiesView.tsx`, `NarrativeFeatureBuilder.tsx`, `NarrativeFeatureSets.tsx`, `src/features/narrative/scraperApi.ts`
- NIP store/API: `crates/nip-store/src/lib.rs`, `crates/nip-store/src/fina_runtime_ext.rs`, `modules/fina-scraper/crates/fina-scraper/src/mcp.rs`
- Scraper mapping/export: `modules/fina-scraper/crates/fina-scraper/src/nlp.rs`, `fixtures/tickers.yaml`, `crates/fina-scraper/src/mcp_tools.rs`
- TAC ingest: `modules/tac-engine/src/lake.rs`, `modules/tac-engine/src/lake_tools.rs`
- QLib: `modules/tac-qlib/tac_qlib/data/config.py`, `tac_qlib/contrib/data/handler.py`, `tac_qlib/rd_server.py`, `tests/test_narr_family.py`
- Existing evidence/docs: `modules/fina-scraper/docs/NARRATIVE_FEATURES.md`, `modules/fina-scraper/docs/FINA_BUILDER_E2E_READINESS.md`, `modules/fina-scraper/docs/NIP_RUNTIME_CAPABILITY_MATRIX.json`
- Video restoration: commit `977cd66`, commit `b30566b`, `src-tauri/src/nip_http.rs`, `src-tauri/src/comfy_tts.rs`, `src/features/video/components/VideoWorkspace.tsx`, `docs/VIDEO_WORKSPACE_E2E_HANDOFF_PROMPT.md`
