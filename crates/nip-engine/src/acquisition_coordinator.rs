//! NIP-owned coordinator for manual and scheduled scraper acquisition.
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    thread,
};

use chrono::{DateTime, Duration, Utc};
use nip_domain::{AcquisitionBatch, SourceId, SourceKind, SourceState};
use serde_json::Value;

use crate::{
    acquisition::{AcquisitionSupervisor, WorkerAcquisitionRequest, WorkerAcquisitionResult},
    acquisition_jobs::{AcquisitionItemOutcome, AcquisitionJob, AcquisitionJobRegistry},
    NipService,
};

static NEXT_JOB_ID: AtomicU64 = AtomicU64::new(1);
const MAX_ITEMS: u32 = 50;
const MAX_DIAGNOSTIC_CHARS: usize = 512;

/// Submit a manual source request. The current explicit binding is resolved
/// before a durable job is written and before any worker call is made.
pub fn submit_manual(
    service: Arc<Mutex<NipService>>,
    jobs: AcquisitionJobRegistry,
    worker: Arc<AcquisitionSupervisor>,
    source_id: &str,
    since: Option<DateTime<Utc>>,
    as_of: DateTime<Utc>,
    max_items: Option<u32>,
) -> Result<AcquisitionJob, String> {
    let site_id = {
        let service = service
            .lock()
            .map_err(|_| "NIP service lock failed".to_owned())?;
        let bindings = service
            .acquisition_source_bindings()
            .map_err(|error| error.to_string())?;
        let matches = bindings
            .into_iter()
            .filter(|binding| {
                binding.source_id.as_deref() == Some(source_id)
                    && binding.explicit
                    && binding.state == "bound"
            })
            .collect::<Vec<_>>();
        match matches.as_slice() {
            [binding] => binding.worker_site_id.clone(),
            [] => return Err("no current explicit worker binding authorizes acquisition for this source".to_owned()),
            _ => return Err("multiple worker profiles are explicitly bound to this source; select one binding before acquisition".to_owned()),
        }
    };
    submit_for_profile(
        service, jobs, worker, source_id, &site_id, "manual", since, as_of, max_items,
    )
}

/// Submit one exact binding. Used by the NIP scheduler as well as the manual
/// entry point after that entry point resolves its current explicit binding.
pub fn submit_for_profile(
    service: Arc<Mutex<NipService>>,
    jobs: AcquisitionJobRegistry,
    worker: Arc<AcquisitionSupervisor>,
    source_id: &str,
    worker_site_id: &str,
    origin: &str,
    since: Option<DateTime<Utc>>,
    as_of: DateTime<Utc>,
    max_items: Option<u32>,
) -> Result<AcquisitionJob, String> {
    if !matches!(origin, "manual" | "schedule") {
        return Err("unsupported acquisition trigger origin".to_owned());
    }
    if max_items.is_some_and(|limit| !(1..=MAX_ITEMS).contains(&limit)) {
        return Err("max_items must be between 1 and 50".to_owned());
    }
    if since.is_some_and(|since| since > as_of) {
        return Err("since must not be later than as_of".to_owned());
    }
    let source_id_typed = SourceId::new(source_id.to_owned()).map_err(|error| error.message)?;
    let item_limit = {
        let service = service
            .lock()
            .map_err(|_| "NIP service lock failed".to_owned())?;
        let binding = service
            .acquisition_source_bindings()
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|binding| binding.worker_site_id == worker_site_id)
            .ok_or_else(|| "worker profile is not in the current NIP inventory".to_owned())?;
        if !binding.explicit
            || binding.state != "bound"
            || binding.source_id.as_deref() != Some(source_id)
        {
            return Err(
                "current explicit worker binding does not authorize this source".to_owned(),
            );
        }
        let profile = service
            .config()
            .acquisition_sites()
            .iter()
            .find(|profile| profile.site_id == worker_site_id)
            .ok_or_else(|| "worker profile is not in the current NIP inventory".to_owned())?;
        if !profile.enabled || profile.kind != "podcast" {
            return Err("worker profile is disabled or has an unsupported source kind".to_owned());
        }
        let source = service
            .source(&source_id_typed)
            .map_err(|error| error.to_string())?;
        if source.kind != SourceKind::Podcast || source.state != SourceState::Active {
            return Err("NIP source is not an active podcast source".to_owned());
        }
        if source.rights_status != "approved" {
            return Err("NIP source rights are not approved".to_owned());
        }
        let profile_locator = profile
            .feed_url
            .as_deref()
            .ok_or_else(|| "worker profile has no canonical locator".to_owned())?;
        let source_locator = source
            .locator
            .as_deref()
            .ok_or_else(|| "NIP source has no canonical locator".to_owned())?;
        let canonical = |value: &str| value.trim().trim_end_matches('/').to_ascii_lowercase();
        if canonical(profile_locator) != canonical(source_locator)
            || binding
                .worker_locator
                .as_deref()
                .is_none_or(|locator| canonical(locator) != canonical(source_locator))
        {
            return Err(
                "current binding locator evidence does not match the NIP source".to_owned(),
            );
        }
        max_items.unwrap_or(source.per_scan_limit.max(1).min(MAX_ITEMS))
    };

    let now = Utc::now();
    let id = format!(
        "nipacq-{}-{}",
        now.timestamp_micros(),
        NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed)
    );
    let job = AcquisitionJob {
        job_id: id.clone(),
        source_id: source_id.to_owned(),
        worker_site_id: worker_site_id.to_owned(),
        trigger_origin: origin.to_owned(),
        state: "running".to_owned(),
        requested_since: since,
        requested_as_of: as_of,
        max_items: item_limit,
        worker_run_id: None,
        started_at: now,
        completed_at: None,
        accepted_items: 0,
        rejected_items: 0,
        item_outcomes: Vec::new(),
        diagnostics: Vec::new(),
    };
    // Persist the running state before any worker dispatch.
    let job = jobs.create(job)?;
    let service_for_worker = service.clone();
    let jobs_for_worker = jobs.clone();
    let worker_for_worker = worker.clone();
    let job_id = job.job_id.clone();
    let request = WorkerAcquisitionRequest {
        contract_version: 1,
        job_id: job.job_id.clone(),
        source_id: job.source_id.clone(),
        worker_site_id: job.worker_site_id.clone(),
        as_of: job.requested_as_of.to_rfc3339(),
        since: job.requested_since.map(|value| value.to_rfc3339()),
        max_items: job.max_items,
    };
    if let Err(error) = thread::Builder::new()
        .name(format!("nip-acquire-{job_id}"))
        .spawn(move || {
            execute_job(
                service_for_worker,
                jobs_for_worker.clone(),
                worker_for_worker,
                request,
            );
        })
    {
        let message = format!("could not start acquisition coordinator thread: {error}");
        let _ = jobs.update(&job.job_id, |record| {
            record.state = "failed".into();
            record.completed_at = Some(Utc::now());
            record.record_diagnostic(message.clone());
        });
        return Err(message);
    }
    Ok(job)
}

/// A scheduler tick considers only explicitly reviewed active bindings and
/// submits due work through the same coordinator used by manual triggers.
pub fn dispatch_due(
    service: Arc<Mutex<NipService>>,
    jobs: AcquisitionJobRegistry,
    worker: Arc<AcquisitionSupervisor>,
    now: DateTime<Utc>,
) -> Vec<Result<AcquisitionJob, String>> {
    let due = {
        let Ok(service_guard) = service.lock() else {
            return Vec::new();
        };
        let Ok(bindings) = service_guard.acquisition_source_bindings() else {
            return Vec::new();
        };
        bindings
            .into_iter()
            .filter_map(|binding| {
                if !binding.explicit || binding.state != "bound" {
                    return None;
                }
                let source_id = binding.source_id?;
                let profile = service_guard
                    .config()
                    .acquisition_sites()
                    .iter()
                    .find(|profile| profile.site_id == binding.worker_site_id)?;
                if !profile.enabled || profile.kind != "podcast" {
                    return None;
                }
                let interval = Duration::minutes(i64::from(profile.poll_interval_min.max(1)));
                if let Some(previous) =
                    jobs.latest_for(&source_id, &binding.worker_site_id, "schedule")
                {
                    if now - previous.completed_at.unwrap_or(previous.started_at) < interval {
                        return None;
                    }
                }
                let source = SourceId::new(source_id.clone()).ok()?;
                let source_record = service_guard.source(&source).ok()?;
                if source_record.kind != SourceKind::Podcast
                    || source_record.state != SourceState::Active
                    || source_record.rights_status != "approved"
                {
                    return None;
                }
                Some((
                    source_id,
                    binding.worker_site_id,
                    source_record.per_scan_limit.max(1).min(MAX_ITEMS),
                ))
            })
            .collect::<Vec<_>>()
    };
    due.into_iter()
        .map(|(source_id, site_id, max_items)| {
            submit_for_profile(
                service.clone(),
                jobs.clone(),
                worker.clone(),
                &source_id,
                &site_id,
                "schedule",
                None,
                now,
                Some(max_items),
            )
        })
        .collect()
}

fn execute_job(
    service: Arc<Mutex<NipService>>,
    jobs: AcquisitionJobRegistry,
    worker: Arc<AcquisitionSupervisor>,
    request: WorkerAcquisitionRequest,
) {
    // The service/store lock is intentionally not held during worker IPC.
    let result = worker.acquire_for_nip(&request);
    match result {
        Ok(result) => execute_result(service, &jobs, &request, result),
        Err(error) => {
            let state = if error.contains("indeterminate") || error.contains("timed out") {
                "indeterminate"
            } else {
                "failed"
            };
            let diagnostic = safe_diagnostic(&error);
            let _ = jobs.update(&request.job_id, |job| {
                job.state = state.into();
                job.completed_at = Some(Utc::now());
                job.rejected_items = job.rejected_items.saturating_add(1);
                job.record_diagnostic(diagnostic);
            });
        }
    }
}

fn execute_result(
    service: Arc<Mutex<NipService>>,
    jobs: &AcquisitionJobRegistry,
    request: &WorkerAcquisitionRequest,
    result: WorkerAcquisitionResult,
) {
    let _ = jobs.update(&request.job_id, |job| {
        job.worker_run_id = result.worker_run_id.clone();
        for text in &result.diagnostics {
            job.record_diagnostic(safe_diagnostic(text));
        }
    });
    if result.status == "no_items" {
        finish(jobs, &request.job_id, "succeeded");
        return;
    }
    let worker_partial = result.status == "partial";
    let worker_failed = result.status == "failed";
    for raw_batch in result.batches {
        match parse_and_check_batch(raw_batch, request) {
            Ok((batch, worker_item_id)) => {
                // A fresh service lock per item closes the rights/binding change race.
                let outcome = match service.lock() {
                    Ok(mut service_guard) => match service_guard
                        .ingest_acquisition_batch(&request.worker_site_id, &batch)
                    {
                        Ok(ingested) => AcquisitionItemOutcome {
                            worker_item_id: Some(ingested.worker_item_id),
                            status: if ingested.replay {
                                "replayed"
                            } else {
                                "accepted"
                            }
                            .into(),
                            event_id: Some(ingested.event_id),
                            replay: ingested.replay,
                            detail: None,
                        },
                        Err(error) => AcquisitionItemOutcome {
                            worker_item_id,
                            status: "rejected".into(),
                            event_id: None,
                            replay: false,
                            detail: Some(safe_diagnostic(&error.to_string())),
                        },
                    },
                    Err(_) => AcquisitionItemOutcome {
                        worker_item_id,
                        status: "rejected".into(),
                        event_id: None,
                        replay: false,
                        detail: Some("NIP service lock failed before item ingestion".into()),
                    },
                };
                let accepted = matches!(outcome.status.as_str(), "accepted" | "replayed");
                let _ = jobs.update(&request.job_id, |job| {
                    if accepted {
                        job.accepted_items = job.accepted_items.saturating_add(1);
                    } else {
                        job.rejected_items = job.rejected_items.saturating_add(1);
                    }
                    if let Some(detail) = outcome.detail.as_ref() {
                        job.record_diagnostic(detail.clone());
                    }
                    job.item_outcomes.push(outcome);
                });
            }
            Err((worker_item_id, error)) => {
                let diagnostic = safe_diagnostic(&error);
                let _ = jobs.update(&request.job_id, |job| {
                    job.rejected_items = job.rejected_items.saturating_add(1);
                    job.record_diagnostic(diagnostic.clone());
                    job.item_outcomes.push(AcquisitionItemOutcome {
                        worker_item_id,
                        status: "rejected".into(),
                        event_id: None,
                        replay: false,
                        detail: Some(diagnostic),
                    });
                });
            }
        }
    }
    let Some(job) = jobs.get(&request.job_id) else {
        return;
    };
    let state = if worker_failed && job.accepted_items == 0 {
        "failed"
    } else if worker_partial || worker_failed || job.rejected_items > 0 {
        "partial"
    } else if job.accepted_items > 0 {
        "succeeded"
    } else {
        "failed"
    };
    finish(jobs, &request.job_id, state);
}

fn parse_and_check_batch(
    raw: Value,
    request: &WorkerAcquisitionRequest,
) -> Result<(AcquisitionBatch, Option<String>), (Option<String>, String)> {
    let batch: AcquisitionBatch = serde_json::from_value(raw)
        .map_err(|error| (None, format!("worker batch schema rejected: {error}")))?;
    let item = batch.items.first();
    let worker_item_id = item.map(|item| item.worker_item_id.clone());
    if batch.items.len() != 1 {
        return Err((
            worker_item_id,
            "worker batch must contain exactly one item".into(),
        ));
    }
    if item.is_some_and(|item| {
        item.source_id.as_str() != request.source_id
            || item.worker_source_key != request.worker_site_id
    }) {
        return Err((
            worker_item_id,
            "worker batch source/profile identity does not match the NIP request".into(),
        ));
    }
    batch.validate().map_err(|error| {
        (
            worker_item_id.clone(),
            format!("AcquisitionBatch validation failed: {error}"),
        )
    })?;
    Ok((batch, worker_item_id))
}

fn finish(jobs: &AcquisitionJobRegistry, job_id: &str, state: &str) {
    let _ = jobs.update(job_id, |job| {
        job.state = state.to_owned();
        job.completed_at = Some(Utc::now());
    });
}

fn safe_diagnostic(value: &str) -> String {
    let normalized = value
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_DIAGNOSTIC_CHARS)
        .collect::<String>();
    if normalized.is_empty() {
        "acquisition failed without a safe diagnostic".into()
    } else {
        normalized
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{
        acquisition::AcquisitionSiteProfile,
        podcast::{FeedClient, FeedClientError, FeedRequest, FeedResponse},
        NipConfig, SourceDraft,
    };
    use nip_domain::{
        AcquisitionAvailability, AcquisitionContentKind, AcquisitionItem, AcquisitionProducer,
    };
    use sha2::{Digest, Sha256};
    use std::{
        collections::BTreeMap, fs, os::unix::fs::PermissionsExt, path::Path,
        time::Duration as StdDuration,
    };
    use tempfile::tempdir;

    struct NoNetworkFeed;

    impl FeedClient for NoNetworkFeed {
        fn fetch(&self, _request: &FeedRequest) -> Result<FeedResponse, FeedClientError> {
            Err(FeedClientError::Request)
        }
    }

    fn executable(root: &Path, mode: &str, batch: &Value) -> std::path::PathBuf {
        let path = root.join(format!("fixture-worker-{mode}.py"));
        let body = r##"#!/usr/bin/env python3
import datetime, json, os, sys, time
MODE = "__MODE__"
BATCH = json.loads(r'''__BATCH_JSON__''')
for line in sys.stdin:
    message = json.loads(line)
    method = message.get("method")
    if method == "initialize":
        response = {"protocolVersion":"2025-11-25","serverInfo":{"name":"fixture-worker","version":"1"}}
    elif method == "tools/list":
        response = {"tools":[{"name":"nip_acquire","description":"nip-acquire-v1 fixture"}]}
    elif method == "tools/call":
        args = message["params"]["arguments"]
        open(os.path.join(os.path.dirname(__file__), "worker-called"), "w").close()
        if MODE == "delayed":
            time.sleep(0.4)
        if MODE == "failed":
            envelope = {"jsonrpc":"2.0", "id":message["id"], "error":{"code":-32000,"message":"fixture worker failure"}}
            print(json.dumps(envelope), flush=True)
            continue
        now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
        status = "no_items" if MODE == "no_items" else ("partial" if MODE == "partial" else "succeeded")
        batches = [] if MODE == "no_items" else [BATCH]
        if MODE == "malformed":
            batches[0]["items"][0]["title"] = ""
        result = {"structuredContent":{
            "protocol":"nip-acquire-v1", "job_id":args["job_id"],
            "source_id":args["source_id"], "worker_site_id":args["worker_site_id"],
            "status":status, "worker_run_id":"fixture-run",
            "producer":{"name":"fina-scraper","version":"fixture"},
            "started_at":now,"completed_at":now,"batches":batches,"diagnostics":[]
        },"isError":False}
        envelope = {"jsonrpc":"2.0", "id":message["id"], "result":result}
    else:
        continue
    if "id" in message:
        if method != "tools/call":
            envelope = {"jsonrpc":"2.0", "id":message["id"], "result":response}
        print(json.dumps(envelope), flush=True)
"##;
        let body = body
            .replace("__MODE__", mode)
            .replace("__BATCH_JSON__", &serde_json::to_string(batch).unwrap());
        fs::write(&path, body).unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    fn valid_batch() -> Value {
        let now = Utc::now();
        let started_at = now - Duration::seconds(10);
        let completed_at = now - Duration::seconds(2);
        let content_text = "Coordinator fixture episode notes.";
        let content_hash = format!("{:x}", Sha256::digest(content_text.as_bytes()));
        serde_json::to_value(AcquisitionBatch {
            contract_version: 1,
            producer: AcquisitionProducer {
                name: "fina-scraper".into(),
                version: "fixture-0.1".into(),
            },
            run_id: "fixture-batch-run".into(),
            started_at,
            completed_at,
            items: vec![AcquisitionItem {
                source_id: SourceId::new("fixture-source").unwrap(),
                worker_source_key: "fixture-site".into(),
                worker_item_id: "episode-1".into(),
                source_url: "https://fixture.test/episode/1".into(),
                title: "Fixture episode".into(),
                content_kind: AcquisitionContentKind::Article,
                content_text: content_text.into(),
                content_hash,
                published_at: Some(started_at),
                ingested_at: completed_at,
                valid_from: started_at,
                valid_to: None,
                availability: AcquisitionAvailability::Live,
                transcript: None,
                claims: Vec::new(),
                entities: Vec::new(),
                features: Vec::new(),
                derivation_manifest: None,
            }],
        })
        .unwrap()
    }

    fn fixture(
        root: &Path,
        mode: &str,
        batch: &Value,
    ) -> (
        Arc<Mutex<NipService>>,
        AcquisitionJobRegistry,
        Arc<AcquisitionSupervisor>,
        String,
    ) {
        let mut config = NipConfig::resolve(
            &BTreeMap::from([(
                "NIP_LAKE_DIR".to_owned(),
                root.join("lake").display().to_string(),
            )]),
            root,
            None,
            true,
        )
        .unwrap();
        let profile = AcquisitionSiteProfile {
            site_id: "fixture-site".into(),
            display_name: "Fixture podcast worker".into(),
            kind: "podcast".into(),
            enabled: true,
            poll_interval_min: 60,
            feed_url: Some("https://fixture.test/feed.xml".into()),
            source_seed_status: "observed".into(),
            schedule_seed_status: "observed".into(),
            credential_status: "not_required".into(),
        };
        config.set_acquisition_site_profiles(vec![profile]).unwrap();
        let mut service = NipService::open(config).unwrap();
        let source_id = SourceId::new("fixture-source").unwrap();
        service
            .create_source(
                SourceDraft {
                    source_id: source_id.clone(),
                    kind: SourceKind::Podcast,
                    display_name: "Fixture podcast".into(),
                    locator: Some("https://fixture.test/feed.xml".into()),
                    rights_statement: "temporary test fixture".into(),
                    topics: Vec::new(),
                    poll_interval_minutes: Some(60),
                    per_scan_limit: Some(3),
                    notes: None,
                },
                true,
                &NoNetworkFeed,
                Utc::now(),
            )
            .unwrap();
        service
            .bind_acquisition_source("fixture-site", source_id, "fixture-reviewer", None, true)
            .unwrap();
        let service = Arc::new(Mutex::new(service));
        let jobs = AcquisitionJobRegistry::open(root.join("jobs"));
        let worker =
            Arc::new(AcquisitionSupervisor::start(&executable(root, mode, batch), root).unwrap());
        (service, jobs, worker, "fixture-source".into())
    }

    fn wait_terminal(jobs: &AcquisitionJobRegistry, job_id: &str) -> AcquisitionJob {
        for _ in 0..200 {
            if let Some(job) = jobs.get(job_id) {
                if job.is_terminal() {
                    return job;
                }
            }
            std::thread::sleep(StdDuration::from_millis(10));
        }
        panic!("acquisition job did not finish: {:?}", jobs.get(job_id));
    }

    #[test]
    fn manual_and_scheduler_dispatch_share_the_coordinator_and_complete_no_items() {
        let temp = tempdir().unwrap();
        let no_batch = Value::Null;
        let (service, jobs, worker, source_id) = fixture(temp.path(), "no_items", &no_batch);
        let manual = submit_manual(
            service.clone(),
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(2),
        )
        .unwrap();
        assert_eq!(manual.state, "running");
        let completed_manual = wait_terminal(&jobs, &manual.job_id);
        assert_eq!(completed_manual.state, "succeeded");
        assert_eq!(completed_manual.accepted_items, 0);
        assert_eq!(completed_manual.rejected_items, 0);
        assert_eq!(
            completed_manual.worker_run_id.as_deref(),
            Some("fixture-run")
        );

        let scheduled = dispatch_due(service, jobs.clone(), worker.clone(), Utc::now());
        assert_eq!(scheduled.len(), 1);
        let scheduled = scheduled.into_iter().next().unwrap().unwrap();
        assert_eq!(scheduled.trigger_origin, "schedule");
        let completed_scheduled = wait_terminal(&jobs, &scheduled.job_id);
        assert_eq!(completed_scheduled.state, "succeeded");
        worker.stop();
    }

    #[test]
    fn valid_batch_is_ingested_and_exact_replay_returns_the_same_event() {
        let temp = tempdir().unwrap();
        let batch = valid_batch();
        let (service, jobs, worker, source_id) = fixture(temp.path(), "batch", &batch);
        let first = submit_manual(
            service.clone(),
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(1),
        )
        .unwrap();
        let first = wait_terminal(&jobs, &first.job_id);
        assert_eq!(first.state, "succeeded", "{first:?}");
        assert_eq!(first.accepted_items, 1);
        assert_eq!(first.rejected_items, 0);
        let first_outcome = &first.item_outcomes[0];
        assert_eq!(first_outcome.status, "accepted");
        assert!(!first_outcome.replay);

        let second = submit_manual(
            service,
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(1),
        )
        .unwrap();
        let second = wait_terminal(&jobs, &second.job_id);
        assert_eq!(second.state, "succeeded", "{second:?}");
        assert_eq!(second.accepted_items, 1);
        assert_eq!(second.item_outcomes[0].status, "replayed");
        assert!(second.item_outcomes[0].replay);
        assert_eq!(second.item_outcomes[0].event_id, first_outcome.event_id);
        worker.stop();
    }

    #[test]
    fn malformed_batch_is_rejected_without_accepting_an_item() {
        let temp = tempdir().unwrap();
        let batch = valid_batch();
        let (service, jobs, worker, source_id) = fixture(temp.path(), "malformed", &batch);
        let submitted = submit_manual(
            service,
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(1),
        )
        .unwrap();
        let completed = wait_terminal(&jobs, &submitted.job_id);
        assert_eq!(completed.state, "partial");
        assert_eq!(completed.accepted_items, 0);
        assert_eq!(completed.rejected_items, 1);
        assert_eq!(completed.item_outcomes[0].status, "rejected");
        assert!(completed.item_outcomes[0].event_id.is_none());
        assert!(completed.diagnostics[0].contains("AcquisitionBatch validation failed"));
        worker.stop();
    }

    #[test]
    fn binding_revoked_while_worker_is_running_blocks_ingestion() {
        let temp = tempdir().unwrap();
        let batch = valid_batch();
        let (service, jobs, worker, source_id) = fixture(temp.path(), "delayed", &batch);
        let submitted = submit_manual(
            service.clone(),
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(1),
        )
        .unwrap();
        let marker = temp.path().join("worker-called");
        for _ in 0..100 {
            if marker.exists() {
                break;
            }
            std::thread::sleep(StdDuration::from_millis(5));
        }
        assert!(marker.exists(), "worker was not dispatched");
        service
            .lock()
            .unwrap()
            .unbind_acquisition_source(
                "fixture-site",
                "fixture-reviewer",
                Some("revoked during acquisition"),
                true,
            )
            .unwrap();
        let completed = wait_terminal(&jobs, &submitted.job_id);
        assert_eq!(completed.state, "partial");
        assert_eq!(completed.accepted_items, 0);
        assert_eq!(completed.rejected_items, 1);
        assert!(completed.item_outcomes[0].event_id.is_none());
        worker.stop();
    }

    #[test]
    fn worker_failure_finishes_the_durable_job_as_failed() {
        let temp = tempdir().unwrap();
        let no_batch = Value::Null;
        let (service, jobs, worker, source_id) = fixture(temp.path(), "failed", &no_batch);
        let submitted = submit_manual(
            service,
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(1),
        )
        .unwrap();
        let completed = wait_terminal(&jobs, &submitted.job_id);
        assert_eq!(completed.state, "failed");
        assert_eq!(completed.rejected_items, 1);
        assert!(completed.diagnostics[0].contains("worker_tool_error"));
        worker.stop();
    }

    #[test]
    fn partial_worker_result_keeps_accepted_item_and_partial_job_state() {
        let temp = tempdir().unwrap();
        let batch = valid_batch();
        let (service, jobs, worker, source_id) = fixture(temp.path(), "partial", &batch);
        let submitted = submit_manual(
            service,
            jobs.clone(),
            worker.clone(),
            &source_id,
            None,
            Utc::now(),
            Some(1),
        )
        .unwrap();
        let completed = wait_terminal(&jobs, &submitted.job_id);
        assert_eq!(completed.state, "partial");
        assert_eq!(completed.accepted_items, 1);
        assert_eq!(completed.rejected_items, 0);
        assert_eq!(completed.item_outcomes[0].status, "accepted");
        worker.stop();
    }
}
