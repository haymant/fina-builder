# NIP, Entity Features, and Commentary Video Journeys — Audit

**Date:** 2026-11-30

**Environment:** User-selected macOS device; local fixtures and disposable NIP stores

**Scope:** End-user journey audit, Playwright coverage, narrated tutorials, and NIP-to-TAC equity-feature integration. No Phase 7 data migration or DMG creation was performed.

## Executive summary

The end-to-end NIP tutorial now demonstrates a clean source-to-evidence journey, including rights confirmation, local transcription, immutable retained evidence, point-in-time selection, the remote-extraction disclosure and consent gate, claim extraction, provenance review, graph navigation, Radar and Timeline boundaries, and cached-media review. Its Playwright journey passed and its final narrated MP4 passed the exporter’s non-silence, cue-fit, and stream-layout checks.

Entity narrative features are available inside NIP as descriptive, point-in-time snapshots after independent claim review and entity resolution. They are not yet an equity-symbol feature feed for TAC. The missing work is principally a reviewed NIP-entity-to-TAC-instrument mapping and a versioned, provenance-preserving export bridge from NIP snapshots to TAC’s existing narrative-family ingestion path. The `fina-scraper` narrative-feature document is stale about that existing TAC ingestion/Qlib support and should be corrected separately.

The direct external-agent path is usable through NIP MCP tools, but it is an ingestion/import route—not an alternate execution of the configured remote provider. It can persist evidence-bounded claims and narrative drafts, while declaring its producer/model as caller-supplied and unattested. Entity resolution, claim review, feature eligibility, and thesis-stage gates still apply.

## 1. Recommended end-user journeys and best practices

### A. Build a NIP dataset from scratch

1. **Start with a fresh, disposable store for a tutorial or E2E run.** Assert that event and claim counts are zero before creating records; give every run a unique `NIP_E2E_RUN_ID` so persisted state cannot leak between runs.
2. **Record rights and source identity before fetching.** Require a user rights confirmation, stable source ID, exact feed locator, and a conservative per-scan limit. A registered source used by a scraper-owned acquisition worker should not accidentally create a duplicate subscription or fetch outside its explicit binding.
3. **Keep discovery, media download, and transcription visibly separate.** RSS metadata is not a transcript. Show local transcription as an explicit job with progress, failure state, and a retained audio/transcript review surface.
4. **Preserve source lineage and time.** Review the canonical event ID, source, published/captured/ingested timestamps, content hash, and retained text before using it downstream. Advance `as_of` deliberately; do not imply that a newly ingested event was historically knowable.
5. **Demonstrate remote-extraction consent before extraction.** Disclose what text leaves the device, show extraction blocked, record the explicit consent action, and only then invoke the provider. The completed tutorial now includes both the blocked state and the grant. Its RIGA bridge is a synthetic loopback fixture; no public model endpoint was contacted.
6. **Treat extraction tier and review as separate fields.** A known LLM route now labels its output `tier2_llm`, but that label is not a review decision. Claims remain unreviewed until a separate NIP review is recorded. Verify each evidence quote and its offsets against the retained payload.
7. **Use derived views as descriptive projections.** Rebuild and inspect the evidence-linked graph; follow an origin back to its immutable event. The weekly NIP Radar reports narrative counts, not entity sentiment or a signal. Timeline is dated and point-in-time, not a forecast.

### B. Produce entity narrative/sentiment features

- Treat a worker-provided entity ID, canonical ID, or ticker as an **untrusted candidate hint**. Resolve a mention only through an explicit reviewer decision with reviewer and rationale; a ticker such as `APX` does not establish the listed instrument.
- Review the underlying claim before expecting it in the default feature snapshot. Pending claims are excluded; entity resolution must also be known by the chosen `as_of`.
- Keep feature windows half-open and explicit, record `as_of`, and inspect the input hash and feature-definition hash. Sparse data is `insufficient` with a null value, not a zero or a ranked signal.
- Preserve the distinction between NIP’s current descriptive registry—observation count, distinct source count, and explicitly supplied positive/neutral/negative claim counts—and a provider’s continuous sentiment score. Do not silently translate one into the other.
- Use a held-out A/B feature ablation only after the downstream matrix and coverage are validated. Report the sample size, data coverage, look-ahead controls, and exact feature family; a fixture result is not evidence of live performance.

The Phase 5 contract in `docs/NIP_PHASE5_CONTRACT.md` is explicit: quote offsets are checked against retained content, ticker/canonical IDs remain hints, review decisions are append-only, and the Phase 5 snapshots are corpus descriptions—not validated predictive signals or investment advice.

### C. Create a commentary video from retained evidence

- Define audience, destination platform, and project revision before drafting an episode.
- Link the canonical NIP event by ID. The transcript remains in NIP; the Video project should reference evidence rather than silently copying a new source of truth.
- Select exact-span claims deliberately. Build storyboard slides only from selected, evidence-linked claims and show the source lineage beside each slide; do not invent a claim in the rendering step.
- Keep product rendering and tutorial narration distinct. In the tutorial fixture, the product renderer produces a **silent** deterministic MP4; the separately synthesized narration belongs to the tutorial export, not the product asset. TTS and generative-video capabilities are shown only when configured.
- Require the native QA/preflight/export workflow and verify job status, registered asset, and lineage. Do not accept caller-authored QA/export success or describe a draft as a finished public video.

The `playwright/video-dashboard-tutorial.spec.ts` journey covers a reviewable project, retained-event linking, exact-span claim selection, storyboard construction, deterministic rendering, and asset review. `playwright/video-commentary-e2e.spec.ts` covers the MCP/external-agent route and the provider-consent boundary.

## 2. Playwright coverage and outcomes

| Journey | Coverage and outcome |
|---|---|
| NIP setup and derived workspace | `playwright/narrative-intelligence-demo.spec.ts` passed **1/1** with a fresh store. It exercises feed rights, discovery, local ASR, retained provenance, `as_of`, consent blocked/granted states, claim tier and evidence review, graph/origin navigation, Radar/Timeline, ETF/editorial boundaries, and cached media. The final run had 21 narration cues and 21 demo beats. |
| Entity features and direct external agent | `playwright/nip-entity-feature-e2e.spec.ts` passed **1/1** on a clean store. It verifies evidence-backed AcquisitionBatch ingestion, unresolved ticker hint, human entity resolution, pending-claim exclusion, accepted-claim feature snapshot, direct agent graph persistence, unattested provenance, unresolved agent entity candidate, and refusal to promote a provisional thesis to `backtested`. |
| Video Dashboard tutorial | The final tutorial artifact is complete and validated. The spec uses deterministic evidence setup while driving the actual Video Dashboard UI; it keeps product audio/rendering separate from tutorial narration. |
| Commentary MCP journey | Earlier coverage passed **2/2** in `playwright/video-commentary-e2e.spec.ts`; the local-fixture path includes rights, provider consent, multi-speaker retained evidence, quote spans, and the native QA-gated preview/export flow. |
| Other earlier checks | Prior run results: focused F7 suite **8/8**, Phase 5 entity-feature E2E **1/1**, clean-store NIP-to-video journey **1/1**, and `cargo test -p nip-engine` **147 library + 17 binary tests passed**. Scoped formatting checks for `nip-domain` and `nip-engine` passed. Workspace-wide `cargo fmt --all --check` still reports unrelated existing formatting differences in `modules/riga`. |

Two stale accessible-heading assertions in the NIP demo were corrected against the rendered UI: Radar is titled `Radar — hourly, per entity`, and the Timeline panel is titled `Timeline`. The content and feature-boundary checks were retained; this was test/UI-label drift, not a NIP data-path failure.

## 3. Remote provider extraction vs. direct external-agent mode

**Why the earlier walkthrough did not show consent:** the earlier flow concentrated on local transcription and did not stage the configured remote-extraction gate as an explicit viewer decision. The updated tutorial now stops at the disclosure, proves extraction is blocked, grants consent, and then extracts through the synthetic local bridge. This demonstrates the product gate without contacting a public provider.

**What an external agent can do:** with access to the fina-builder NIP MCP surface and the `fina-thesis-review` workflow, an agent can search canonical evidence, submit already-generated narrative/claim/entity candidates through `build_agent_narrative_graph`, request entity and claim reviews, compute NIP feature snapshots, and save a thesis draft. It can therefore use the same tools for downstream entity/claim/thesis work, subject to the same review gates.

**Why this is not remote-extraction parity:** `build_agent_narrative_graph` persists caller-generated results; it does not call an LLM or attest that the declared producer/model actually ran. Provenance is marked `caller_declared_external_agent_unattested`. Exact evidence quotes are validated, but entity candidates remain unresolved and imported claims remain unreviewed until separately adjudicated. In the E2E, the candidate `tier2_llm` label is retained while `review_status` stays unset, and a provisional thesis is rejected when directly promoted to `backtested`. By contrast, provider-driven extraction requires explicit NIP remote consent and invokes the configured extraction route. These routes may share evidence schemas and downstream review tools, but must not be presented as the same execution or attestation.

## 4. What remains for NIP equity-symbol features to reach TAC

### Already present downstream

The existing fina-scraper contract emits `narr-v1` staged feature files. Current TAC code has `ingest_narrative_features` in `modules/tac-engine/src/lake_tools.rs` and validation/merge logic in `modules/tac-engine/src/lake.rs`. It validates manifests, schema/columns, hashes, row counts and point-in-time constraints, then merges the `family=narr` partition and updates coverage. Qlib’s `modules/tac-qlib/tests/test_narr_family.py` covers `FEATURE_FAMILIES` including `narr`, field discovery, and merging narrative columns with TA columns. This is why the current `modules/fina-scraper/docs/NARRATIVE_FEATURES.md` is stale: its §0 and §4 still say the TAC ingest tool and Qlib family support are missing, and its cited checkout is from 2025-11-25.

### Still missing on the NIP side

1. **Reviewed instrument mapping.** Add an explicit, auditable mapping from a resolved NIP entity ID to the TAC instrument identity (market, symbol, and any required listing/instrument key), with reviewer, rationale, effective/known time, and history. Do not promote producer ticker hints automatically.
2. **A NIP-to-TAC export contract.** Convert eligible NIP snapshots to a versioned staging manifest and per-symbol rows while carrying feature-definition version/hash, exact input hash, source/evidence scope, review state, `window_start`/`window_end`, `as_of`, observation counts, and null/insufficient coverage. NIP’s current counts and polarity fields are not automatically equivalent to fina-scraper’s continuous `narr-v1` sentiment fields; either prove semantic compatibility or introduce a separate schema/version rather than relabeling values.
3. **A bridge into the existing TAC writer.** Have the trusted integration call TAC’s existing `ingest_narrative_features` tool (or an explicitly versioned successor) using a host-resolved staging path. Preserve its dry-run, all-or-nothing validation, atomic upsert, and coverage updates; do not write Parquet directly from NIP or an agent.
4. **Cross-system E2E and Qlib validation.** Add a clean-store test that requires a reviewed entity, reviewed claims, a valid instrument mapping, and point-in-time snapshot; exports and ingests one symbol; proves an unreviewed/unmapped entity, future data, invalid manifest, or unsupported column is rejected; then verifies Qlib discovers and merges the resulting fields alongside TA/macro data. Follow with an explicit held-out A/B ablation only after the lake coverage and feature definitions are validated.

The Phase 5 contract calls feature-matrix export, reviewed instrument mapping, and TradeAC/QLib integration out of scope. Current NIP offers descriptive snapshots such as `nip.claim_observation_count`, `nip.distinct_source_count`, and explicit polarity counts; its registered MCP surface includes `compute_nip_feature_snapshot` and `list_nip_feature_snapshots`, but no NIP `export_symbol_features` or NIP-to-TAC bridge was found. **The blocker is not a missing generic `narr-v1` TAC ingest tool; it is the reviewed mapping plus the NIP-owned export/orchestration and end-to-end contract.**

## 5. Final tutorial artifacts

All three professional-final MP4s have exactly one H.264 1280×720 video stream and one AAC stereo 48 kHz audio stream, and have non-silent narration. The exporter checked cue/beat fit for all 44 cues. The MP4s, export reports, and intermediate narration are generated outputs kept locally and excluded from the source commit.

| Tutorial | Duration | Mean / peak audio | File |
|---|---:|---:|---|
| NIP setup and evidence review | 496.36 s | −24.9 / −5.5 dB | `narrative-intelligence-professional-final.mp4` (local output) |
| Video Dashboard commentary | 209.88 s | −26.3 / −6.2 dB | `video-dashboard-professional-final.mp4` (local output) |
| Algo-trading feature engineering | 327.76 s | −24.0 / −5.4 dB | `narrative-feature-engineering-professional-final.mp4` (local output) |

The NIP export report for the professional-final tutorial is at `artifacts/demo/work/narrative-intelligence-professional-final/export-report.json`. No Phase 7 migration or DMG build was performed.
