# EDGAR → Narrative Feature Sets → R&D Integration Plan

## 1. Objective

Wire the existing acquisition, narrative/NIP, and R&D systems so that a real SEC EDGAR source profile can be attached to a worker, executed manually and on schedule, and produce reproducible equity/entity feature data that the existing R&D workflow can recognize, import, and run as four controlled variants:

1. baseline;
2. ablation;
3. control;
4. treatment.

The final path must work for a real equity symbol/entity, not only fixtures:

```text
EDGAR site profile
  → canonical source/profile registration
  → worker source selection
  → manual or scheduled worker execution
  → SEC filings fetched by CIK and filtered by forms/window
  → canonical NIP events
  → claims + entity candidates
  → human claim acceptance and entity resolution
  → point-in-time NIP feature snapshots
  → NIP equity feature export
  → registered R&D dataset revision
  → concrete R&D feature set
  → four R&D variants
  → normal Qlib/MLflow run and comparison
```

The acquisition worker remains an upstream provenance and scheduling object. R&D must consume an immutable dataset/feature-set revision; it must not ask R&D users to select an acquisition worker as a substitute for a dataset.

## 2. Current repository facts and gaps

### Existing pieces to preserve

- EDGAR configuration already supports a profile with `kind: api`, an EDGAR submissions API URL, CIK/ticker entries, and allowed forms such as `8-K`, `10-Q`, and `10-K`.
- `fina-scraper` already has EDGAR fetching and filing-window filtering in `crates/fina-scraper/src/edgar.rs` and the acquisition path in `crates/fina-scraper/src/lib.rs`.
- The source-profile catalog can persist versioned canonical profiles.
- The Workers & schedules UI can attach enabled source profiles, create/update workers, run workers now, and configure interval/cron schedules.
- The worker scheduler and job store already persist worker revisions, scheduled slots, idempotency, job state, and source-level outcomes.
- The unstaged claim/entity work adds LLM entity candidates, evidence validation, claim review, entity-resolution review, and the NIP snapshot UI.
- NIP snapshots already enforce point-in-time eligibility: only accepted claims linked through an accepted entity resolution known by `as_of` are included.
- NIP already has an equity export planner/materializer that writes NIP-owned staging output and a manifest, including feature rows such as claim counts and polarity counts.
- The main R&D UI is YAML/qlib/MLflow driven and already exposes persisted dataset rows, result metrics, models, and blotter views.
- R&D workflow validation already reports feature fields and dataset preflight information.

### Gaps to close

1. The canonical worker dispatcher currently accepts only RSS and podcast profiles, while EDGAR profiles are `kind: api`. EDGAR therefore cannot be used by the worker/scheduler despite having a fetcher.
2. The EDGAR worker adapter must define how a worker source profile supplies the requested filing window and how CIK/ticker entries are selected. It must preserve profile revision and CIK/form provenance in every acquired event/job outcome.
3. Acquisition completion does not yet drive a complete, explicit narrative feature-generation workflow.
4. Narrative feature sets currently contain broad family names such as `claims`, `sentiment`, and `engineered_features`, not concrete NIP feature keys and definition versions.
5. NIP equity export is staging-only. R&D has no dataset registration/import contract for the manifest and Parquet revision.
6. The R&D YAML/data handler does not yet expose an approved NIP dataset source and concrete NIP columns.
7. The existing `SimulationResearch` panel is not the primary R&D workflow and should not be used as the integration point. It should either be removed, relabeled as legacy/experimental, or changed to create normal R&D YAML runs rather than simulation-only metadata.
8. Four-variant semantics need to be defined in the real R&D workflow, including exactly what baseline, ablation, control, and treatment differ in and how they are compared on identical dates, universe, labels, seed, and processors.

## 3. Target contracts

### 3.1 EDGAR canonical source profile

Keep EDGAR as a first-class `api` profile rather than pretending it is RSS. The validated profile should contain at least:

```yaml
id: edgar-nke
name: SEC EDGAR — Nike
kind: api
base_url: https://www.sec.gov/
enabled: true
discovery:
  api_url: https://data.sec.gov/submissions/
  poll_interval_min: 60
politeness:
  delay_ms: 200
  max_concurrency: 1
  respect_robots_txt: true
  user_agent: "<identified application contact>"
extraction:
  keep_links: false
edgar:
  ciks:
    - cik: "<NKE CIK>"
      ticker: NKE
      entity_id: "<canonical NIP entity id, optional until resolution>"
  forms: ["8-K", "10-Q", "10-K"]
```

Do not infer a canonical entity or TAC instrument mapping from the ticker alone. The CIK/ticker is an acquisition hint. Canonical entity resolution and entity-to-instrument mapping remain reviewed operations.

The profile validator must reject:

- missing/invalid CIK;
- invalid or unsupported forms;
- empty forms;
- missing EDGAR API base URL;
- absent identified user-agent/contact where the production policy requires it;
- duplicate CIK/ticker entries;
- symbols that do not match the configured symbol format.

### 3.2 Worker acquisition contract

Extend the worker dispatcher and trigger validation so `api` profiles with a valid EDGAR block are dispatchable. The worker must record:

- `worker_id` and worker revision hash;
- source/profile ID and profile revision hash;
- EDGAR CIK and ticker;
- selected forms;
- requested `since`, `until`, and `as_of` window;
- SEC request URLs and response/fetch diagnostics without storing secrets;
- filing accession number, form, filing date, accepted timestamp, primary document URL, and content hash;
- event ID and derivation/run lineage after canonical ingestion.

Do not weaken the existing fail-closed checks for source/profile identity, enabled/archived state, schedule revision, idempotency, or rights/audit state.

The dispatch decision should be explicit, for example:

```text
profile.kind == api
profile.edgar != null
→ EdgarAcquisitionAdapter
```

Unsupported `api` profiles must still fail with a typed, actionable error rather than being treated as EDGAR.

### 3.3 Concrete feature definitions

Retain broad narrative families for exploratory narrative builds, but add concrete NIP definitions with stable names and versions:

```text
nip.claim_observation_count_24h
nip.distinct_source_count_24h
nip.positive_claim_count_24h
nip.neutral_claim_count_24h
nip.negative_claim_count_24h
nip.observation_coverage_24h
```

Recommended subsequent definitions:

```text
nip.claim_observation_count_7d
nip.claim_observation_count_30d
nip.distinct_source_count_7d
nip.polarity_balance_7d
nip.corroboration_ratio_7d
nip.claim_velocity_7d
nip.sparse_observation_flag_24h
```

Each definition must have:

- feature key;
- definition version;
- family (`nip`);
- unit;
- formula/version;
- window;
- minimum observation rule;
- availability/missingness semantics;
- registered-at timestamp;
- definition hash participation.

A sparse Nike observation must remain a valid raw observation while exposing availability/quality flags. It must not be silently converted into a thesis-grade signal.

### 3.4 Feature-set contract

Change feature-set membership from family-only to concrete members while preserving family grouping for the UI:

```json
{
  "feature_set_id": "nke-edgar-nip-v1",
  "version": 1,
  "members": [
    {"feature_key": "nip.claim_observation_count_24h", "definition_version": 1},
    {"feature_key": "nip.distinct_source_count_24h", "definition_version": 1},
    {"feature_key": "nip.positive_claim_count_24h", "definition_version": 1},
    {"feature_key": "nip.neutral_claim_count_24h", "definition_version": 1},
    {"feature_key": "nip.negative_claim_count_24h", "definition_version": 1},
    {"feature_key": "nip.observation_coverage_24h", "definition_version": 1}
  ],
  "definition_set_hash": "..."
}
```

Feature-set revision hashes must change when members, definition versions, availability rules, or derived formulas change. Existing experiments must retain the feature-set version they were created with.

### 3.5 NIP export/import contract

The NIP export manifest should be the boundary between NIP and R&D. Add an R&D registration/import operation that accepts an immutable NIP export directory or manifest and creates a dataset revision without mutating NIP’s canonical store.

The importer must verify:

- manifest schema and version;
- every referenced file exists;
- file SHA-256 values;
- manifest SHA-256 and content digest;
- `definition_set_hash`;
- mapping snapshot hash;
- source/profile and worker lineage;
- symbol/entity mapping revision;
- trading calendar and timezone convention;
- row uniqueness on `(symbol, t)`;
- no post-`as_of` rows;
- no duplicate feature columns;
- numeric types and null/availability policy;
- expected market and timeframe;
- no unsupported or unknown feature keys.

The registered R&D dataset revision should include:

```text
dataset_id
revision_id
source = nip
manifest_path or content-addressed reference
manifest_sha256
feature_set_id
feature_set_version
definition_set_hash
mapping_snapshot_hash
market
symbols
window/timeframe
calendar hash
created_at
lineage JSON
```

### 3.6 R&D YAML contract

Extend the approved R&D workflow schema/handler to allow an explicitly registered NIP dataset, for example:

```yaml
experiment_name: nke-edgar-nip-four-variant

source:
  kind: nip
  dataset_id: nip-equity-features
  revision_id: <registered revision>
  feature_set_id: nke-edgar-nip-v1
  feature_set_version: 1

variants:
  - id: baseline
    features:
      - "$close"
      - "$volume"
  - id: ablation
    features:
      - "$close"
      - "$volume"
      - "$nip_claim_observation_count_24h"
      - "$nip_neutral_claim_count_24h"
  - id: control
    features:
      - "$close"
      - "$volume"
      - "$nip_claim_observation_count_24h"
      - "$nip_neutral_claim_count_24h"
    config:
      seed: 2026
  - id: treatment
    features:
      - "$close"
      - "$volume"
      - "$nip_claim_observation_count_24h"
      - "$nip_neutral_claim_count_24h"
      - "$nip_positive_claim_count_24h"
      - "$nip_negative_claim_count_24h"
      - "$nip_distinct_source_count_24h"
      - "$nip_observation_coverage_24h"
```

The exact YAML shape should follow the existing qlib workflow schema and handler conventions rather than introducing a second experiment engine. If the existing R&D service runs one workflow per experiment, create four linked run configurations under one experiment manifest and persist their shared dataset/feature-set provenance.

Recommended semantics:

- **baseline**: market features only; no NIP columns.
- **ablation**: baseline plus the selected minimal NIP group, or treatment with the NIP group removed. Pick one convention and persist it explicitly. The preferred convention is baseline vs treatment with the NIP group removed for ablation comparison.
- **control**: same NIP feature set and dates as treatment, but a neutral/configuration control such as shuffled NIP rows or a predeclared placebo feature, implemented by the R&D service without changing labels or leakage rules.
- **treatment**: baseline plus the complete approved NIP feature set.

All four variants must share:

- universe;
- market;
- frequency;
- label;
- train/valid/test/backtest dates;
- dataset revision;
- processor order;
- model class;
- seed policy, except where the control definition explicitly requires a predeclared permutation;
- cost and benchmark configuration.

## 4. Implementation phases

### Phase 0 — Freeze contracts and fixtures

1. Write the EDGAR-to-NIP-to-R&D lineage document and JSON schemas.
2. Define the canonical NKE test entity, CIK, symbol-master record, and fixture filing IDs.
3. Decide whether EDGAR source/profile creation requires explicit rights/user-agent confirmation in the current product policy.
4. Define feature keys, definition versions, minimum observations, and missingness rules.
5. Define the four variant semantics and acceptance metrics.
6. Add a deterministic SEC response fixture or recorded local HTTP fixture. Unit tests must never depend on live SEC availability.

Deliverable: versioned contract fixtures and a test data README.

### Phase 1 — Make EDGAR usable by workers

1. Update worker dispatch validation to route `api + edgar` profiles to an EDGAR adapter.
2. Keep RSS/podcast behavior unchanged.
3. Add the adapter’s request-window calculation from worker run slot, last successful watermark, and profile poll interval.
4. Fetch submissions, filter configured forms and filing dates, retrieve primary documents, normalize content, and create canonical acquisition items.
5. Persist filing accession/form/CIK/ticker/profile revision in event provenance.
6. Make repeated scheduled slots idempotent by accession number/content hash and preserve no-new-filing outcomes as successful, diagnosable jobs.
7. Ensure SEC rate-limit, HTTP error, malformed JSON, missing primary document, and empty-document cases produce typed job outcomes.
8. Add a real EDGAR profile template for one symbol/entity and expose it in the source-profile catalog without silently mapping the entity.

Primary code areas:

- `modules/fina-scraper/crates/fina-scraper/src/edgar.rs`
- `modules/fina-scraper/crates/fina-scraper/src/lib.rs`
- `modules/fina-scraper/crates/fina-scraper/src/job_dispatcher.rs`
- `modules/fina-scraper/crates/fina-scraper/src/acquisition_trigger.rs`
- `modules/fina-scraper/crates/fina-scraper/src/worker_api.rs`
- `modules/fina-scraper/crates/fina-scraper/src/config.rs`
- source-profile and worker UI/API files under `src/features/narrative/`

### Phase 2 — Make scheduled EDGAR runs produce usable narrative inputs

1. Confirm scheduled worker jobs create canonical NIP events, not only sidecar/lake rows.
2. Ensure event content includes enough filing text for deterministic and LLM claim/entity extraction.
3. Add an explicit post-acquisition action or job stage for extraction; do not silently accept claims or entity mappings.
4. Preserve extraction-run, provider/model, prompt-version, quote, content hash, and filing accession lineage.
5. Keep claim acceptance and entity resolution as separate review decisions.
6. Add a UI path from worker job → canonical event → claim review → entity review.
7. Add a clear status showing why a feature snapshot is unavailable: no filing, no claims, pending claims, unresolved entity, or no accepted symbol mapping.

### Phase 3 — Build concrete NIP feature sets

1. Register concrete NIP feature definitions and migrate existing snapshot calculations to emit them.
2. Add definition-version-aware feature-set storage while keeping backward compatibility for existing family-based sets.
3. Update the Feature sets UI to show family, concrete feature key, definition version, availability rule, and definition hash.
4. Add a “Create NIP equity feature set” flow that starts from available registered NIP definitions rather than broad family checkboxes.
5. Require a feature-set revision before export and include it in the export manifest.
6. Add rolling-window and sparse-observation quality fields as definitions mature.

### Phase 4 — Export and register the R&D dataset

1. Extend NIP export output to include a machine-readable schema file and complete lineage manifest.
2. Add a R&D-side dataset registration endpoint/tool.
3. Register the NIP export as an immutable dataset revision.
4. Validate the imported schema against the selected feature-set revision.
5. Add the NIP dataset and revision to the R&D dataset catalog/status response.
6. Add a UI panel in the main R&D Dashboard or Input page showing:
   - dataset ID/revision;
   - symbols/entities;
   - NIP feature-set ID/version;
   - manifest and definition hashes;
   - coverage and sparse rows;
   - import validation diagnostics.
7. Do not route this through the old worker-selection simulation panel.

### Phase 5 — Generate normal four-variant R&D experiments

1. Add an R&D “Create from registered feature set” action that chooses a dataset revision and concrete feature set.
2. Generate four linked YAML/run configurations using the existing R&D validation and execution path.
3. Persist one experiment manifest with four variant IDs and shared provenance.
4. Validate that baseline, ablation, control, and treatment differ only in their declared variant dimensions.
5. Run each variant through the normal qlib/MLflow service.
6. Display side-by-side metrics for IC, ICIR, Rank IC, Rank ICIR, annualized return, drawdown, and warnings.
7. Store the comparison payload and feature-set/dataset hashes with the experiment.
8. Keep live orders disabled; this is research/backtest output only.

### Phase 6 — Remove ambiguity from the transitional simulation panel

Choose one of the following before release:

- remove `SimulationResearch` and its `create_research_experiment`/`run_research_simulation` path; or
- relabel it as legacy and make it read-only; or
- replace it with the Phase 5 real four-variant workflow.

Do not leave two competing concepts of “R&D experiment” in the UI.

## 5. Testing plan

### 5.1 EDGAR unit tests

Add/retain tests for:

- CIK normalization to ten digits;
- invalid CIK rejection;
- form allowlist validation;
- duplicate CIK/ticker rejection;
- submissions response parsing;
- filing date/window filtering;
- configured-form filtering;
- accession-number normalization;
- primary-document URL construction;
- empty/malformed submissions response;
- no filings in window;
- multiple filings with stable ordering;
- content hash stability;
- user-agent and rate-limit configuration validation.

### 5.2 Worker dispatch tests

Test that:

- a valid `api + edgar` profile is accepted by worker creation and dispatch;
- an unsupported `api` profile is rejected with a typed error;
- RSS and podcast dispatch behavior remains unchanged;
- the worker references the exact source/profile revision;
- scheduled jobs use the correct worker revision and source IDs;
- repeated schedule slots are idempotent;
- manual Run now and scheduled execution use the same EDGAR adapter;
- archived/disabled profile or worker fails closed;
- no-new-filing is a successful, inspectable outcome;
- SEC errors do not create partial canonical events;
- job and item lineage contains worker, profile, CIK, ticker, forms, accession, and content hash.

### 5.3 HTTP fixture integration tests

Use a local deterministic HTTP server/fixture with:

- `submissions/CIK....json`;
- primary filing HTML or text;
- two valid filings and one filtered form;
- one filing outside the requested time window;
- rate-limit response;
- malformed response;
- missing primary document;
- duplicate/replayed filing.

Verify the full acquisition result without calling the live SEC service.

### 5.4 Narrative extraction and review tests

Test that an acquired EDGAR filing:

1. becomes a canonical NIP event;
2. produces claims/entities through the configured extraction path;
3. validates evidence quotes against retained filing text;
4. exposes the claim in the Claims review UI;
5. exposes entity candidates in the Entities review UI;
6. does not affect snapshots while claim/entity review is pending;
7. affects snapshots only after claim acceptance and entity resolution;
8. removes the contribution from a later as-of snapshot when the latest review decision is rejected or superseded;
9. preserves model/provider/prompt/evidence lineage;
10. correctly handles two filings from the same source without double counting observations.

### 5.5 Feature-definition and feature-set tests

Test that:

- definitions have stable version/hash behavior;
- feature calculations are deterministic for identical inputs;
- feature-set revisions increment on member/definition changes;
- stale expected revisions are rejected;
- family-only legacy sets remain readable during migration;
- concrete NIP feature keys are accepted;
- unknown feature keys are rejected;
- minimum-observation rules produce explicit `insufficient` values and quality flags;
- sparse observations do not become silently imputed signals;
- `input_hash` and `definition_set_hash` change when inputs/definitions change.

### 5.6 NIP export/import tests

Test that:

- export fails closed without an accepted point-in-time entity/instrument mapping;
- export contains the expected NIP columns and manifest hashes;
- repeated export requests are idempotent;
- tampered file content fails checksum validation;
- tampered manifest definition/mapping hash fails validation;
- duplicate `(symbol, t)` rows fail import;
- rows after `as_of` fail import;
- unknown columns/features fail import;
- invalid timezone/calendar metadata fails import;
- a valid manifest registers one immutable R&D dataset revision;
- re-registering the same manifest is idempotent;
- a different manifest creates a new revision rather than mutating the old one.

### 5.7 R&D workflow tests

Test that the registered NIP dataset:

- appears in the R&D dataset catalog/status;
- is selectable from the main R&D workflow, not only the legacy simulation panel;
- passes workflow YAML validation;
- appears in the Input page with the exact NIP columns;
- can be read in raw and inference representations;
- preserves the dataset revision and feature-set version in run metadata;
- produces four linked variants;
- rejects a variant with undeclared feature keys;
- rejects mismatched dataset/feature-set revisions;
- rejects different train/valid/test windows across variants;
- rejects leakage where NIP `as_of` is after the row timestamp;
- runs through the normal qlib/MLflow path;
- exposes all four results in Dashboard/Result views;
- computes comparison metrics from actual run outputs rather than simulation placeholders.

### 5.8 Four-variant semantics tests

Use a small deterministic fixture dataset with known outcomes and assert:

- baseline contains no NIP columns;
- ablation contains the declared reduced NIP group or explicitly removes the treatment group according to the chosen convention;
- control preserves the treatment feature schema but applies only the declared placebo/control transformation;
- treatment contains the full selected NIP feature set;
- all variants share universe, labels, dates, processors, benchmark, and cost settings;
- all variants have stable, distinct IDs and a common parent experiment ID;
- the comparison report records feature deltas and metric deltas;
- a failed variant is represented as failed with a reason and does not get reported as a successful comparison.

### 5.9 UI/component tests

Add tests for:

- EDGAR profile creation/editing and validation messages;
- selecting an EDGAR profile in Workers & schedules;
- saving interval/cron schedules;
- Run now and scheduled job status rendering;
- opening the canonical event from a job;
- claim acceptance and entity resolution controls;
- concrete NIP feature-set creation and revision display;
- R&D dataset registration/import status;
- creating and reviewing the four real variants;
- removal or explicit legacy labeling of `SimulationResearch`.

### 5.10 Real-data smoke test

Keep one opt-in, network-enabled smoke test separate from deterministic CI:

1. Use a configured EDGAR profile for a liquid equity with a known CIK/ticker.
2. Run a bounded EDGAR acquisition window with a compliant identified user-agent.
3. Assert at least one filing or an explicit no-new-filing result.
4. If a filing is acquired, verify canonical event, accession number, content hash, and source/profile lineage.
5. Run extraction and inspect candidate counts.
6. Accept/resolution-review only against visible evidence in the test environment.
7. Compute a NIP snapshot and verify the feature definition hash.
8. Export and register the NIP dataset.
9. Validate a four-variant R&D YAML workflow.
10. Run the workflow only against the bounded test date range and fixture/approved research dataset policy.

The smoke test must fail with a diagnostic if EDGAR is unavailable; it must not silently substitute fake data. It should be manually triggered or run on a scheduled integration lane, not on every pull request.

## 6. Suggested implementation order and checkpoints

### Checkpoint A — EDGAR worker path

Acceptance criteria:

- EDGAR profile is visible and valid;
- worker can attach it;
- manual and scheduled jobs dispatch it;
- fixture filings become canonical events with full lineage;
- RSS/podcast behavior is unchanged.

### Checkpoint B — Review-gated NIP features

Acceptance criteria:

- claims and entities are reviewable;
- unresolved/pending records are excluded;
- accepted claim + accepted entity resolution produces deterministic NIP snapshot values;
- feature definitions and concrete feature-set revisions are visible.

### Checkpoint C — R&D dataset registration

Acceptance criteria:

- a valid NIP export is registered as an immutable R&D dataset revision;
- hashes and mapping/profile provenance are visible;
- invalid/tampered exports are rejected;
- the R&D dataset catalog recognizes the revision.

### Checkpoint D — Four real R&D variants

Acceptance criteria:

- normal R&D YAML validation accepts the registered dataset;
- four linked variants are generated with explicit semantics;
- all four run through qlib/MLflow;
- results and comparison metadata are visible;
- no simulation-only placeholder metrics remain on the production path.

## 7. Operational safeguards

- Never silently replace live EDGAR data with fixtures in production or a user-triggered run.
- Keep the fixture server and live SEC smoke test paths visibly distinct.
- Respect SEC request rate limits and require an identified user-agent/contact.
- Preserve raw filing content hash and accession identity for replay/audit.
- Keep claim acceptance, entity resolution, and security mapping as separate review decisions.
- Do not map a ticker to a canonical entity solely because an EDGAR profile contains that ticker.
- Do not import NIP output directly into the TAC lake without checksum, schema, point-in-time, and mapping validation.
- Do not allow feature-set edits to mutate an existing R&D experiment’s pinned revision.
- Keep live trading disabled throughout this integration.

## 8. Definition of done

The work is complete when a reviewer can perform the following reproducibly:

1. Create or enable a real EDGAR profile for one equity symbol and its CIK.
2. Attach that profile to a worker and configure a scheduled cadence.
3. Run the worker manually and observe the same lineage shape used by scheduled runs.
4. Observe a real filing become a canonical NIP event.
5. Review and accept a claim and resolve its entity mention using retained evidence.
6. Compute a point-in-time NIP snapshot with concrete feature definitions.
7. Create a versioned concrete NIP feature set.
8. Export and register the NIP dataset revision in R&D.
9. Select the registered dataset/feature-set revision from the main R&D workflow.
10. Generate baseline, ablation, control, and treatment configurations.
11. Validate and run all four through the normal qlib/MLflow path.
12. Inspect input columns, results, model metadata, dataset rows, and comparison metrics.
13. Re-run the same revision and obtain the same lineage/configuration hashes.
14. Confirm that changing a claim review, entity resolution, mapping, feature definition, or export manifest creates a new reproducible revision rather than silently changing an old experiment.
