//! Durable NIP-owned execution records for the scraper acquisition adapter.
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

const MAX_JOB_DIAGNOSTICS: usize = 20;
const MAX_JOB_DIAGNOSTIC_CHARS: usize = 512;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcquisitionItemOutcome {
    pub worker_item_id: Option<String>,
    pub status: String,
    pub event_id: Option<String>,
    pub replay: bool,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AcquisitionJob {
    pub job_id: String,
    pub source_id: String,
    pub worker_site_id: String,
    pub trigger_origin: String,
    pub state: String,
    pub requested_since: Option<DateTime<Utc>>,
    pub requested_as_of: DateTime<Utc>,
    pub max_items: u32,
    pub worker_run_id: Option<String>,
    pub started_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
    pub accepted_items: u32,
    pub rejected_items: u32,
    pub item_outcomes: Vec<AcquisitionItemOutcome>,
    pub diagnostics: Vec<String>,
}

impl AcquisitionJob {
    pub(crate) fn record_diagnostic(&mut self, diagnostic: String) {
        if self.diagnostics.len() >= MAX_JOB_DIAGNOSTICS {
            return;
        }
        let safe = diagnostic
            .chars()
            .filter(|character| !character.is_control())
            .take(MAX_JOB_DIAGNOSTIC_CHARS)
            .collect::<String>();
        if !safe.is_empty() {
            self.diagnostics.push(safe);
        }
    }

    pub fn is_active(&self) -> bool {
        matches!(self.state.as_str(), "queued" | "running")
    }

    pub fn is_terminal(&self) -> bool {
        matches!(
            self.state.as_str(),
            "succeeded" | "partial" | "failed" | "cancelled" | "indeterminate"
        )
    }
}

#[derive(Clone)]
pub struct AcquisitionJobRegistry {
    root: PathBuf,
    jobs: Arc<Mutex<HashMap<String, AcquisitionJob>>>,
}

impl AcquisitionJobRegistry {
    pub fn open(root: impl Into<PathBuf>) -> Self {
        let root = root.into();
        let mut jobs = HashMap::new();
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.filter_map(Result::ok) {
                let path = entry.path();
                if path
                    .extension()
                    .is_some_and(|extension| extension == "json")
                {
                    let Ok(body) = fs::read_to_string(&path) else {
                        continue;
                    };
                    let Ok(mut job) = serde_json::from_str::<AcquisitionJob>(&body) else {
                        continue;
                    };
                    if job.state == "running" || job.state == "queued" {
                        job.state = "indeterminate".to_owned();
                        job.completed_at = Some(Utc::now());
                        job.record_diagnostic(
                            "NIP restarted while the worker outcome was unresolved".to_owned(),
                        );
                        let _ = persist_one(&root, &job);
                    }
                    jobs.insert(job.job_id.clone(), job);
                }
            }
        }
        Self {
            root,
            jobs: Arc::new(Mutex::new(jobs)),
        }
    }

    pub fn create(&self, job: AcquisitionJob) -> Result<AcquisitionJob, String> {
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| "acquisition job registry lock was poisoned")?;
        if jobs.values().any(|existing| {
            existing.is_active()
                && existing.source_id == job.source_id
                && existing.worker_site_id == job.worker_site_id
        }) {
            return Err("another acquisition job is active for this source/profile".to_owned());
        }
        if jobs.contains_key(&job.job_id) {
            return Err("acquisition job ID already exists".to_owned());
        }
        persist_one(&self.root, &job)?;
        jobs.insert(job.job_id.clone(), job.clone());
        Ok(job)
    }

    pub fn update<F>(&self, job_id: &str, mutate: F) -> Result<Option<AcquisitionJob>, String>
    where
        F: FnOnce(&mut AcquisitionJob),
    {
        let snapshot = {
            let mut jobs = self
                .jobs
                .lock()
                .map_err(|_| "acquisition job registry lock was poisoned")?;
            let Some(job) = jobs.get_mut(job_id) else {
                return Ok(None);
            };
            mutate(job);
            job.clone()
        };
        persist_one(&self.root, &snapshot)?;
        Ok(Some(snapshot))
    }

    pub fn get(&self, job_id: &str) -> Option<AcquisitionJob> {
        self.jobs.lock().ok()?.get(job_id).cloned()
    }

    pub fn list(&self, source_id: Option<&str>, limit: usize) -> Vec<AcquisitionJob> {
        let mut jobs = self
            .jobs
            .lock()
            .map(|jobs| {
                jobs.values()
                    .filter(|job| source_id.is_none_or(|source| job.source_id == source))
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        jobs.sort_by(|left, right| right.started_at.cmp(&left.started_at));
        jobs.truncate(limit.clamp(1, 100));
        jobs
    }

    pub fn latest_for(
        &self,
        source_id: &str,
        worker_site_id: &str,
        origin: &str,
    ) -> Option<AcquisitionJob> {
        self.jobs
            .lock()
            .ok()?
            .values()
            .filter(|job| {
                job.source_id == source_id
                    && job.worker_site_id == worker_site_id
                    && job.trigger_origin == origin
            })
            .max_by_key(|job| job.started_at)
            .cloned()
    }
}

fn persist_one(root: &Path, job: &AcquisitionJob) -> Result<(), String> {
    if job.job_id.is_empty()
        || !job
            .job_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        return Err("invalid acquisition job ID".to_owned());
    }
    fs::create_dir_all(root)
        .map_err(|error| format!("cannot create acquisition job directory: {error}"))?;
    let body = serde_json::to_vec_pretty(job)
        .map_err(|error| format!("cannot serialize acquisition job: {error}"))?;
    let path = root.join(format!("{}.json", job.job_id));
    let temporary = root.join(format!("{}.json.tmp", job.job_id));
    fs::write(&temporary, body)
        .map_err(|error| format!("cannot persist acquisition job: {error}"))?;
    fs::rename(&temporary, &path)
        .map_err(|error| format!("cannot atomically persist acquisition job: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn job(id: &str) -> AcquisitionJob {
        AcquisitionJob {
            job_id: id.into(),
            source_id: "source-a".into(),
            worker_site_id: "site-a".into(),
            trigger_origin: "manual".into(),
            state: "running".into(),
            requested_since: None,
            requested_as_of: Utc::now(),
            max_items: 3,
            worker_run_id: None,
            started_at: Utc::now(),
            completed_at: None,
            accepted_items: 0,
            rejected_items: 0,
            item_outcomes: Vec::new(),
            diagnostics: Vec::new(),
        }
    }

    #[test]
    fn active_jobs_are_unique_per_source_and_profile_and_persist() {
        let temp = tempdir().unwrap();
        let registry = AcquisitionJobRegistry::open(temp.path());
        registry.create(job("nipacq-one")).unwrap();
        assert!(registry.create(job("nipacq-two")).is_err());
        assert_eq!(registry.get("nipacq-one").unwrap().state, "running");
    }

    #[test]
    fn interrupted_running_job_recovers_as_indeterminate() {
        let temp = tempdir().unwrap();
        let registry = AcquisitionJobRegistry::open(temp.path());
        registry.create(job("nipacq-one")).unwrap();
        drop(registry);
        let reopened = AcquisitionJobRegistry::open(temp.path());
        assert_eq!(reopened.get("nipacq-one").unwrap().state, "indeterminate");
        let path = temp.path().join("nipacq-one.json");
        let restored: AcquisitionJob = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert!(restored.completed_at.is_some());
    }
}
