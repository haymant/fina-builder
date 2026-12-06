# NIP → TAC equity bridge: technical specification and data schema

**Status:** proposed implementation specification (not implemented by this document)  
**Prepared:** 2026-12-05  
**Applies to:** NIP canonical entities, claims and feature snapshots; fina-builder/tac-engine symbol master and lake; tac-qlib R&D feature loading.

## 1. Executive decision

Build the bridge on the NIP schema and interfaces that already exist, rather than creating an unrelated identifier store:

- `nip_entities`, `nip_entity_mentions`, `nip_entity_mention_evidence`, `nip_entity_resolution_history` and `nip_claim_entity_links` already represent entity extraction, evidence, adjudication and claim links.
- Migration `0023_nip_phase5.sql` also already creates **`nip_entity_instruments`**, containing `mapping_id`, `entity_id`, `tradeac_instrument_id`, `symbol`, `venue`, `review_status` (`pending|accepted|rejected`), `valid_from`, `valid_to`, `known_at`, `reviewer` and `reason`.
- In the reviewed source snapshot, `nip_entity_instruments` has **no store CRUD/list/history methods, no MCP handler and no NIP UI**. The TAC symbol master has `{symbol, name, asset_class, exchange, tradable, status, first_seen, updated_at}`; there is no implemented cross-store foreign key or resolver. The bridge is therefore a persisted-but-dormant schema, not a complete product feature.
- NIP separately has an as-of feature snapshot API. It selects accepted claims linked through the latest entity resolution known at `as_of` and emits five count features. This API is also not called by the visible Narrative Feature Builder.

**Recommendation:** operationalize `nip_entity_instruments`; add reviewed, append-only mapping APIs and UI; export NIP’s supported claim-count features as a new, source-distinct `family=nip` / `nip-v1` dataset; add a TAC ingestion validator and QLib family reader. Keep fina-scraper’s existing `family=narr` / `narr-v1` contract unchanged. This avoids presenting NIP claim counts as if they were scraper sentiment features and avoids silently changing the strict `narr-v1` allowlist.

## 2. What the current Builder and Feature Sets are for

There are three related NIP concepts that should not be conflated:

| Surface/API | Actual present role | Not currently doing |
|---|---|---|
| **Narrative Feature Builder tab** → `build_narrative_features` | Selects canonical events and one or more of eight family keys; stores event-linked baseline outputs with source/event/content/time provenance, input hash, idempotency key and algorithm version. This is a foundation for reproducible narrative-family work and showing which events fed a build. | It does not call `compute_nip_feature_snapshot`, calculate numeric event/entity statistics, resolve a TAC instrument, create a daily symbol panel, or write TAC Parquet. Current persisted values are `{"available":true,"family":"…"}` placeholders. “Succeeded” is persistence status, not feature-computation readiness. |
| **Feature Sets tab** → `save_narrative_feature_set` | Saves a reusable, versioned selection of the eight family keys with a revision hash and optimistic concurrency. This can later pin a NIP analysis/build configuration and provide reproducibility. | It does not hold QLib field names or executable formulas, and it is not a TAC feature set or lake partition. Current definitions are family metadata (`{"family": key}`). |
| **NIP feature snapshot API** → `compute_nip_feature_snapshot` | Produces deterministic, entity-level, as-of values from accepted claims and the latest resolution known at that `as_of`; persists feature run hash, definition-set hash, window, availability, sample counts, and reconstructed-data quality flags. | It does not resolve a `nip_entity_instruments` row to TAC, export one row per symbol/trading day, or call TAC ingestion. The Builder UI does not invoke this API. |
| **TAC `family=narr` / fina-scraper `narr-v1`** | Separate pipeline: scraper ticker-linked inputs → sentiment/attention/claim features → staging manifest → TAC ingest → QLib. | It does not automatically consume NIP entities or NIP claim annotations. |

The NIP feature snapshot’s seeded definitions in migration 0023 are:

- `nip.claim_observation_count`: distinct source/event/normalized-fact observations;
- `nip.distinct_source_count`: distinct sources represented by eligible observations;
- `nip.positive_claim_count`, `nip.neutral_claim_count`, `nip.negative_claim_count`: explicit claim polarity counts. Polarity is not inferred from wording.

The existing computation limits eligible annotations to those known by `as_of`, valid in the selected window, whose latest claim review known by `as_of` is accepted, and linked through the latest entity resolution known by `as_of`. This is useful for NIP-side evidence summaries, audit and replay. It is not a useless feature: it establishes a deterministic, provenance-bearing computation foundation. But until the visible Builder calls it and a reviewed instrument mapping + time-series exporter + TAC writer exist, it remains an NIP-side summary rather than a QLib-ready equity feature.

**Suggested product split:** keep the current event-family Builder as an explicitly labelled *Narrative Build / provenance* tool, and add a separate **Equity Feature Export** action/workflow. Alternatively, evolve the Builder only after it accepts a resolved entity/instrument, date window, `as_of`, feature definition versions and export target; do not simply relabel the current placeholder build as an equity-feature builder.

## 3. Design principles and boundaries

1. **Resolve mention → NIP canonical entity → security/instrument → TAC symbol.** These are distinct steps. A company name, company entity, listed security and ticker are not interchangeable.
2. **Fail closed.** Pending, rejected, ambiguous, expired or not-yet-known mappings do not produce a symbol feature row. Never guess from surface text or ticker hint.
3. **Append-only decisions.** Corrections create a new revision with `known_at`, reviewer, reason and supersedes link; historical `as_of` queries reproduce what was known then.
4. **Evidence and claims stay traceable.** Every exported aggregate can be traced to accepted claim IDs, event/source IDs, mention evidence hashes, entity resolution decision, instrument mapping revision and feature definition version. Keep detailed lineage in the manifest/sidecar, not in QLib’s training columns.
5. **Point-in-time everywhere.** Apply `known_at <= snapshot_at`, review/resolution/mapping knowledge as known at the snapshot, claim validity, source availability mode and instrument effective dates. Do not use today’s corrected crosswalk to rewrite historical availability silently.
6. **Keep data products semantically separate.** NIP claim counts are not sentiment. Initially write `family=nip`, schema `nip-v1`; leave `family=narr`, schema `narr-v1`, untouched.
7. **No hidden neutralization.** An empty measured window, an unmapped entity and unavailable/incomplete source coverage are different states. Preserve null/coverage semantics; do not forward-fill narrative values.

## 4. Identity and evidence model

### 4.1 Existing entities and claim relations (reuse)

The current NIP source-of-truth tables already cover most of the entity graph:

- `nip_entities(entity_id, entity_kind, display_name, created_by, created_at)`;
- `nip_entity_mentions(mention_id, derivation_run_id, event_id, source_id, worker_site_id, worker_item_id, worker_entity_id, surface_form, producer_entity_type, canonical_id_hint, ticker_hint, availability, known_at)`;
- `nip_entity_mention_evidence(mention_id, evidence_ordinal, payload_kind, payload_hash, quote, start_offset, end_offset)`;
- `nip_entity_resolution_history(resolution_id, mention_id, entity_id, decision_kind, reviewer, reason, known_at)`;
- `nip_claim_entity_links(claim_id, mention_id, role, derivation_run_id, known_at)`;
- `nip_claim_review_history` and claim annotations, which supply acceptance state, known time and validity.

`nip_entity_aliases` also exists in migration 0023 with alias, normalized form, optional source scope, valid interval, `known_at`, creator and reason. The schema’s presence does not by itself prove the alias workflow is implemented in APIs/UI; use exact, adjudicated aliases and a reviewed entity resolution as the eligibility gate.

### 4.2 Activate and extend `nip_entity_instruments`

Do not create another table with the same purpose. Add typed store methods and a migration that evolves the existing mapping contract. Existing columns should remain readable for backwards compatibility. The following is a **logical target schema**, not a SQL migration to paste unchanged:

```sql
-- Base table already exists in migration 0023. Add fields/revision semantics
-- using a DuckDB-compatible migration strategy after checking schema rules.
nip_entity_instruments (
  mapping_id              VARCHAR PRIMARY KEY,
  mapping_lineage_id      VARCHAR NOT NULL,  -- stable identity across revisions
  revision                INTEGER NOT NULL,
  supersedes_mapping_id   VARCHAR NULL,
  entity_id               VARCHAR NOT NULL REFERENCES nip_entities,
  tradeac_instrument_id   VARCHAR NOT NULL,
  market                  VARCHAR NOT NULL,  -- initially US; partition context
  symbol                  VARCHAR NOT NULL,  -- TAC symbol, canonical uppercase
  asset_class             VARCHAR NOT NULL,  -- initial allowlist: us_equity
  instrument_type         VARCHAR NOT NULL,  -- common_stock, ADR, preferred, etc.
  venue                   VARCHAR NOT NULL,  -- normalized exchange/venue code
  review_status           VARCHAR NOT NULL,  -- pending|accepted|rejected
  valid_from              TIMESTAMPTZ NULL,  -- instrument mapping effective interval
  valid_to                TIMESTAMPTZ NULL,
  known_at                TIMESTAMPTZ NOT NULL,
  reviewer                VARCHAR NOT NULL,
  reason                  VARCHAR NOT NULL,
  evidence_refs_json      VARCHAR NOT NULL,  -- bounded IDs/hashes, no transcript dump
  mapping_hash            VARCHAR NOT NULL,
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to > valid_from)
);
```

For the minimal first release, `review_status=ambiguous` can be a persisted value if the migration expands its existing check constraint, or can be derived from an unresolved candidate group. Do not update an old accepted row in place to reject it: append a new revision that supersedes it. Add indexes for `(entity_id, known_at)`, `(market, symbol, known_at)`, `(review_status, known_at)` and `(mapping_lineage_id, revision)`.

`tradeac_instrument_id` is already a column name, but no operational resolver/contract for its syntax was found in the reviewed implementation. Before implementation, define a stable ID format or make the TAC `symbol` + `market` + `asset_class` + `venue` tuple the authoritative resolvable natural key and document the role of `tradeac_instrument_id`. Do not assume the existing field is already guaranteed to match a TAC service ID.

TAC’s current `symbols.parquet` row includes `symbol`, `name`, `asset_class`, `exchange`, `tradable`, `status`, `first_seen`, `updated_at`; **it does not include a `market` column**. Market is part of the bar/feature partition context (`market=US`). The bridge request must therefore carry `market` explicitly and validate symbol metadata against the available master fields. Adding market to the asset master is a separate schema migration, not a prerequisite for the first US-only version.

### 4.3 Mapping and eligibility rules

A claim contributes to a symbol only when all of these hold at the feature snapshot:

1. The target entity kind is `company` or `security` as appropriate, and the relevant claim/entity link role is suitable for the target (default: subject/object; speaker/author roles excluded unless a feature explicitly measures speaker identity).
2. The latest resolution decision for the linked mention with `known_at <= snapshot_at` is `resolve` to the target `entity_id`; a later rejection/merge/split known before the snapshot must be honored. `ticker_hint` and canonical hint are candidates, not authorization.
3. The claim annotation is known by the snapshot, valid in the observation window, and its latest review known by the snapshot is `accepted`.
4. The selected `nip_entity_instruments` revision is known by the snapshot, `accepted`, and valid at the decision snapshot; no newer superseding decision known by the snapshot displaces it.
5. The mapping matches TAC market/symbol/asset metadata. For the first release require `market=US`, equity asset class, active/tradable status where available, and a compatible exchange/venue. Unmapped, multi-match or conflicting accepted mappings fail closed and appear in diagnostics.
6. Source/claim availability is PIT-safe. Preserve `live` versus `reconstructed`; reconstructed-only observations must mark the output and must not enter a live-captured evaluation silently.

A company can map to multiple securities (for example, multiple share classes/listings). This is valid only through explicit instrument-level mappings. A single NIP entity may therefore emit features for more than one instrument if each mapping is independently accepted and effective. Never enforce a global one-entity/one-ticker assumption.

## 5. Proposed service/API contracts

The API names below are proposals. Existing runtime tools cover entity mention listing/review, resolution history, claim/entity links and feature snapshots; **instrument mapping list/review and TAC export are the new operational calls**.

### 5.1 Mapping queue and review

```json
{
  "tool": "list_nip_entity_instruments",
  "arguments": {
    "entity_id": "nip-entity-…",
    "status": "pending",
    "market": "US",
    "limit": 50,
    "offset": 0,
    "as_of": "2026-12-04T14:00:00Z"
  }
}
```

Return mapping candidate rows and the joined TAC symbol metadata, with `mapping_id`, `mapping_lineage_id`, revision, supersedes ID, NIP entity name/kind, `tradeac_instrument_id`, market/symbol/asset/exchange, review/effective state, known time, reviewer/reason, evidence refs, and an explicit `eligibility`/`blocking_reasons` array. `as_of` is required for PIT eligibility; a separate no-time-filter admin view may exist but must be clearly labelled current state.

```json
{
  "tool": "record_nip_entity_instrument_decision",
  "arguments": {
    "mapping_lineage_id": "mapping-lineage-…",
    "supersedes_mapping_id": null,
    "entity_id": "nip-entity-…",
    "tradeac_instrument_id": "<defined TAC instrument key>",
    "market": "US",
    "symbol": "NVDA",
    "asset_class": "us_equity",
    "instrument_type": "common_stock",
    "venue": "NASDAQ",
    "decision": "accepted",
    "valid_from": "1999-01-22T00:00:00Z",
    "valid_to": null,
    "reviewer": "user:…",
    "reason": "Issuer/security identity verified against …",
    "evidence_refs": ["mention:…", "event:…"]
  }
}
```

Persist as a new revision and return the stored immutable record, timestamp, mapping hash and any conflicts. Reject missing reviewer/reason, invalid intervals, unsupported instrument class, non-existent/incompatible TAC symbol, and overlapping incompatible accepted mappings. Do not mutate prior decisions. A separate tool may record `rejected` or an explicit ambiguity group; resolving an entity mention remains a distinct action through `review_nip_entity_mention`.

### 5.2 Point-in-time export

Proposed tool: `export_nip_equity_features`.

Inputs: `symbols[]`, `start`, `end`, `timeframe="1d"`, `window="24h"`, required RFC3339 `as_of`, `market="US"`, feature-definition version set, accepted-review policy, and `reconstruction=false` by default. It returns a manifest path/hash, file rows/columns/hashes, skipped/unmapped/ambiguous diagnostics, per-field null/coverage ratios, mapping revision IDs/hashes and per-row snapshot metadata. It writes only to NIP-managed staging; it never writes TAC directly.

`start/end` select trading day `T`. For each T, calculate at 09:00 America/New_York and attach to prior trading day `T-1` at 16:00 ET, matching the established T-1 convention. The feature window is `[snapshot_at - 24h, snapshot_at]` (or an explicitly versioned alternative). Exclude `snapshot_at > as_of`. Strict mode requires source and review/resolution/mapping knowledge to have been available by that snapshot. If the day’s input/source completeness cannot be established, expose an incomplete/null state rather than treating lack of rows as verified “no news.”

### 5.3 TAC ingestion and QLib

Proposed tool: `ingest_nip_features(manifest_path, dry_run, request_id)`, registered in tac-engine and rooted under the configured staging directory using the same host path-containment policy as current ingest. Reuse generic validation/upsert primitives from `ingest_narrative_features`; do not let a caller pick an arbitrary TAC lake path. It validates every file and manifest before writes, performs a dry-run plan, upserts by `(symbol,t)` into `family=nip`, registers missing symbols explicitly, and updates coverage for family `nip`.

QLib change: add `"nip"` to `FEATURE_FAMILIES`, merge it by timestamp, discover fields, and accept `$nip_*` in workflow `feature_fields`. Keep feature columns and definitions versioned; require a dataset validator to report narr/nip coverage independently. Family separation allows experiments with `$narr_*`, `$nip_*`, either or both without conflating provenance.

## 6. Proposed `nip-v1` feature schema

### 6.1 Parquet schema

One row per `(market, timeframe=1d, symbol, t)` in a symbol partition. `t` is a timestamp (not text on disk).

| Column | Type | Definition / missingness |
|---|---|---|
| `t` | timestamp[us] | Prior trading day T-1 at 16:00 America/New_York, represented with an unambiguous timezone/UTC convention matching TAC. |
| `nip_claim_observation_count_24h` | int64 nullable | Distinct eligible `(source_id,event_id,normalized subject,predicate,object)` observations in the 24h window. Do not count duplicate claim rows as independent facts. |
| `nip_distinct_source_count_24h` | int64 nullable | Distinct source IDs among eligible observations. |
| `nip_positive_claim_count_24h` | int64 nullable | Distinct eligible observations with explicit `positive` polarity. |
| `nip_neutral_claim_count_24h` | int64 nullable | Distinct eligible observations with explicit `neutral` polarity. |
| `nip_negative_claim_count_24h` | int64 nullable | Distinct eligible observations with explicit `negative` polarity. |
| `nip_observation_coverage_24h` | int8 nullable | `1` when the window was evaluated with adequate source completeness and at least one eligible observation; `0` only when the window was evaluated and complete with none; null when completeness/identity/mapping is not knowable. A separate manifest reason disambiguates the state. |

Do not export generic sentiment or infer polarity from language. Keep confidence-weighted counts for a later schema/version after a defined calibration and validation study. Map the existing feature API’s `availability=available` to its numeric value and `insufficient`/`unavailable` to null. With today’s minimum-observation threshold of one, a measured complete empty window therefore has null count values and `nip_observation_coverage_24h=0`; it is not encoded as numeric zero. A future definition can deliberately set a zero-observation threshold only as a versioned formula change. If there is no usable mapping, incomplete acquisition or no trustworthy coverage assessment, feature values and coverage are null and the manifest reports why.

The names deliberately translate existing `nip.*` definitions to QLib-safe columns, while the Parquet schema is source-specific. For a given `nip-v1` file, columns are exact allowlist; no undeclared columns.

### 6.2 Manifest and lineage

Proposed manifest (illustrative; fields can be snake_case JSON):

```json
{
  "manifest_version": 1,
  "schema": "nip-v1",
  "feature_family": "nip",
  "as_of": "2026-12-04T14:00:00Z",
  "market": "US",
  "timeframe": "1d",
  "window": "24h",
  "snapshot_convention": "t_minus_1",
  "snapshot_time": "09:00 America/New_York",
  "attachment": "16:00 America/New_York on previous trading day",
  "reconstruction": false,
  "definition_set_hash": "sha256:…",
  "mapping_snapshot_hash": "sha256:…",
  "symbols": ["NVDA"],
  "files": [{
    "symbol": "NVDA",
    "path": "features/market=US/timeframe=1d/family=nip/symbol=NVDA.parquet",
    "rows": 120,
    "columns": ["t", "nip_claim_observation_count_24h", "…"],
    "sha256": "…",
    "snapshots": [{"trading_day":"2026-12-04", "snapshot_at":"…", "t":"…"}],
    "mapping_revision_ids": ["…"],
    "lineage_path": "lineage/NVDA.jsonl"
  }],
  "skipped_symbols": [],
  "rows_total": 120
}
```

The lineage sidecar should be content-addressed and bounded. Per `(symbol,t)` it includes feature-run ID, NIP entity IDs, mapping revision IDs, eligible claim IDs or a hashed reference list, source/event IDs, input hash, definition versions, mapping/claim review cutoff, and `availability_mode`. It should not copy full transcript quotes into the QLib feature partition. Store enough to audit/rebuild while honoring the source evidence’s access policy.

## 7. Existing API-to-export computation contract

For a target symbol and snapshot:

1. Resolve all accepted, effective instrument mapping revisions known at `snapshot_at` for `(market,symbol)`.
2. Find canonical NIP entities mapped to those instruments. For every candidate mention, select latest resolution history known by snapshot; only `resolve` decisions to those entities qualify.
3. Join claims through `nip_claim_entity_links` known by snapshot. Use relevant entity roles (default subject/object) and deduplicate the same canonical claim/fact across duplicate links.
4. Select claim annotation versions known by snapshot and valid in `[window_start,window_end]`; require latest review known by snapshot to equal `accepted`. Do not use pending/rejected claims. Use `nip_entity_mentions.availability` and source ingestion completeness to label/restrict reconstructed data.
5. Compute the five registered count features using exactly the formula/definition versions in the run’s `definition_set_hash`. Preserve explicit polarity only. Track `sample_count`, `availability`, null ratio, coverage and quality flags.
6. Write staging Parquet and manifest with a deterministic export hash including symbol set, window, as_of, tier/review policy, mapping snapshot, definition hash and reconstruction flag. Same inputs/versions must yield byte-identical logical rows and stable file hashes where writer determinism permits.
7. TAC validates manifest and files, including hash/path/schema/row count/symbol consistency, no duplicate `t`, timestamp `<= as_of`, and T-1 `snapshots` correspondence. Validate accepted mapping hash/revision and that file symbol/market are allowed by the manifest. Run all validation before writing.
8. Upsert into `family=nip`, update family coverage and report new symbols/rows ingested/skipped. Read back and verify QLib can merge with bars/TA/narr by timestamp.

Use the existing `compute_nip_feature_snapshot(entity_id, window_start, window_end, as_of)` to ground formula consistency, but the daily exporter must call it with per-T snapshot windows and the entity set obtained from PIT-valid instrument mappings. If multi-entity aggregation is needed, deduplicate fact observations at the symbol level rather than summing entity totals (which can double-count shared claims).

## 8. Store, MCP, UI and QLib implementation plan

### Phase A — activate existing instrument schema

- Add Rust record/draft types for instrument mappings, list/query-as-of and append-only decision methods in `crates/nip-store`.
- Enforce valid IDs/symbol casing/venue, revision/supersedes integrity, required reviewer/reason, valid intervals, and conflicts. Validate against a TAC symbol-master snapshot passed through a controlled service boundary; do not make the NIP store open arbitrary TAC Parquet paths.
- Add MCP tools in the fina-scraper runtime for listing/reviewing mappings. Audit action handlers and error envelopes; register them in the MCP tool catalog.
- Add UI mapping queue/details to the NIP Entities workflow. Display NIP event/claim evidence and existing fina-scraper/TAC mappings as distinct source blocks. Require explicit selection for issuer/security and venue. Show history, as-of eligibility, and why an item is blocked.

### Phase B — PIT export

- Create `nip-v1` definition registry (or explicitly pin the five existing `nip.feature.*` definitions) and an exporter using a TAC market calendar; for initial test, require `market=US` and daily bars/calendar present.
- Add `export_nip_equity_features` with deterministic output, staging paths, manifest and lineage sidecar. Do not add columns to `narr-v1` or route NIP input through the scraper’s ticker extractor.
- Extend exporter integration tests with accepted/rejected resolution and mapping revisions, backdated corrections, source incompleteness, duplicate claims and multi-entity/same-symbol cases.

### Phase C — TAC and QLib

- Generalize shared manifest validation safely or implement `ingest_nip_features` with separate exact schema allowlist. Preserve path containment and all-or-no-write validation. Make multi-file commit/recovery behavior explicit and failure-tested.
- Add `family=nip` to TAC coverage and QLib family reads/discovery. Verify column typing, timestamp coercion, sparse calendar handling, symbol spans sourced from bars, and null/coverage processing.
- Add `rd_validate_workflow` acceptance that reports feature coverage and availability by split. Ensure A/B experiment configs differ only by the selected `$nip_*` fields.

### Phase D — roll out and prove

- Migrate no historic files by guessing. Re-export a labelled historical cohort only with `reconstruction=true` and explicit reconstruction metadata.
- Seed deterministic synthetic data for tests, then run a separately approved representative data experiment with real bars and enough samples. Persist export hashes, mapping revisions, YAML hashes, QLib run IDs, metrics and blockers.
- Reconcile UI copy and docs: the current Builder is an event-family baseline persistence screen; the new equity export is a different workflow until explicitly integrated.

## 9. Test and acceptance criteria

| Concern | Required test / pass condition |
|---|---|
| Existing mapping migration | Existing 0023 databases open without loss; legacy rows deserialize; migration adds revisions/metadata without changing old IDs or accepted states. |
| Review / history | Create pending, accept, reject, supersede and conflict cases; no old row overwritten; as-of queries return exactly the then-known decision. |
| TAC validation | Symbol not found, wrong asset class, incompatible exchange, unknown market, stale mapping, overlapping accepted candidates and invalid instrument ID all fail closed with actionable reasons. |
| PIT claims | Future annotation/review/resolution/link/mapping is absent before `known_at`; claim review revocation takes effect only after its known time; effective validity boundaries are tested at `from` and `to`. |
| Evidence roles | Subject/object links can contribute; speaker/author does not become company sentiment/claim exposure by accident; multiple links do not double count. |
| Formula | Reproduce all five registered feature definitions exactly; explicit polarity only; normalization consistent; minimum observation/availability semantics stable; duplicate fact and multi-source cases exact. |
| Reconstruction | Strict mode excludes reconstructed material at historical snapshots; opt-in mode labels it and hashes mode; report prevents it being called live-captured. |
| Export | Correct T-1 timezone/DST/calendar behavior, per-row snapshot manifest, deterministic hash, strict schema, valid symbols, null/coverage semantics and symbol diagnostics. |
| Ingest | Dry run writes nothing; corrupted hash/path/schema/time/mapping metadata writes nothing; successful ingest is idempotent, upserts by timestamp, updates symbols/coverage, and preserves bars-based listing spans. Injected mid-write failures recover or are safely replayable. |
| QLib | `family=nip` discovery and merge; fields available to YAML; date index and types align; missingness is distinguishable; no forward-fill; span/coverage checks use bars, not the new family’s short span. |
| UI | Every mapping action has evidence, reviewer/reason, preview and history; unresolved/ambiguous states cannot export; sidecar-down and stale revision paths are clear; no claim that current event-family Builder wrote TAC. |
| End-to-end | For a representative symbol/date range, mapping snapshot → exported row → TAC readback → QLib merged row is reproducible from hashes and lineage. Both A/B workflows validate and complete before any performance conclusion. |

## 10. Operator and experiment flow after implementation

1. In NIP, review extracted mentions and evidence. Resolve mentions into canonical company/security entities; reject false positives. These steps do not assign a stock symbol.
2. In the instrument-mapping queue, choose an active TAC equity symbol/venue for the correct security, check TAC master metadata, and record an accepted mapping with reviewer, reason, effective interval and evidence. Leave ambiguity unresolved.
3. At an explicit `as_of`, run a dry-run NIP equity export for the intended symbols/date window. Inspect mapped/unmapped diagnostics, accepted mapping revision, reconstruction mode, rows, coverage, null ratios and T-1 snapshots. Do not run on an export with insufficient history or no measured coverage.
4. Call TAC `ingest_nip_features` with `dry_run=true`; compare the planned rows/files. Then run with `dry_run=false` and verify the `family=nip` partitions/coverage.
5. Run `rd_status` and dataset validation. Create matched baseline A (without `$nip_*`) and treatment B (with only the selected `$nip_*` fields). Use identical symbols, dates, labels, splits, processor fit windows, model, seed, costs and strategy. Confirm usable signal in each split.
6. Train/evaluate/backtest both QLib legs; retain distinct run IDs and report out-of-sample IC/Rank IC/ICIR and risk-adjusted portfolio metrics with paired chronological-fold uncertainty. If either leg does not complete, record the blocker; do not substitute NIP’s configuration-only simulation.

## 11. Source references and implementation truth

- Existing instruments and feature schemas: `crates/nip-store/migrations/0023_nip_phase5.sql` (`nip_entity_instruments`, `nip_feature_definitions`, `nip_feature_runs`, `nip_entity_feature_values`).
- Existing entity resolution and snapshot logic: `crates/nip-store/src/lib.rs` (`review_entity_mention`, `list_nip_entity_mentions`, `compute_nip_feature_snapshot`); snapshot tool handlers in `modules/fina-scraper/crates/fina-scraper/src/mcp.rs`.
- Current family baseline build, feature-set versioning and simulation-only experiment semantics: `crates/nip-store/src/fina_runtime_ext.rs`; UI in `src/features/narrative/components/NarrativeFeatureBuilder.tsx` and `NarrativeFeatureSets.tsx`.
- TAC symbol metadata fields: `modules/tac-engine/src/lake.rs` (`read_symbols`, `touch_symbols_as`); narrative ingest today is specific to `narr-v1` and `family=narr`.
- Existing scraper-to-TAC contract remains documented in `modules/fina-scraper/docs/NARRATIVE_FEATURES.md` and the prior study at `docs/NIP_ENTITY_NARRATIVE_QLIB_STUDY.md`.
