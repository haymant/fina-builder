use super::{Store, StoreError};
use chrono::{DateTime, Utc};
use duckdb::{params, OptionalExt, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaWorkerSource {
    pub source_id: String,
    pub ordinal: u32,
    pub enabled: bool,
    pub overrides_json: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaWorkerDraft {
    pub worker_id: String,
    pub display_name: String,
    pub enabled: bool,
    pub schedule_kind: String,
    pub schedule_json: String,
    pub worker_config_json: String,
    pub sources: Vec<FinaWorkerSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaWorker {
    pub worker_id: String,
    pub display_name: String,
    pub enabled: bool,
    pub schedule_kind: String,
    pub schedule_json: String,
    pub worker_config_json: String,
    pub revision_hash: String,
    pub archived_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub sources: Vec<FinaWorkerSource>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaJobItem {
    pub item_key: String,
    pub source_id: Option<String>,
    pub event_id: Option<String>,
    pub state: String,
    pub outcome_json: String,
    pub error_code: Option<String>,
    pub safe_error_message: Option<String>,
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaJob {
    pub job_id: String,
    pub idempotency_key: Option<String>,
    pub job_kind: String,
    pub trigger_kind: String,
    pub state: String,
    pub worker_id: Option<String>,
    pub source_id: Option<String>,
    pub request_json: String,
    pub progress_json: String,
    pub result_json: Option<String>,
    pub error_code: Option<String>,
    pub safe_error_message: Option<String>,
    pub created_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub items: Vec<FinaJobItem>,
}

impl Store {
    pub fn fina_workers(&self, include_archived: bool) -> Result<Vec<FinaWorker>, StoreError> {
        let ids = {
            let mut statement = self.connection.prepare(
                "SELECT worker_id FROM fina_workers WHERE (? OR archived_at IS NULL) ORDER BY created_at, worker_id",
            )?;
            let rows =
                statement.query_map(params![include_archived], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        ids.iter()
            .map(|id| {
                self.fina_worker(id)
                    .and_then(|worker| worker.ok_or(StoreError::FinaWorkerNotFound))
            })
            .collect()
    }

    pub fn fina_worker(&self, worker_id: &str) -> Result<Option<FinaWorker>, StoreError> {
        let worker = self
            .connection
            .query_row(
                "SELECT worker_id, display_name, enabled, schedule_kind, schedule_json,
                    worker_config_json, revision_hash, archived_at, created_at, updated_at
             FROM fina_workers WHERE worker_id = ?",
                params![worker_id],
                worker_from_row,
            )
            .optional()?;
        let Some(mut worker) = worker else {
            return Ok(None);
        };
        let mut statement = self.connection.prepare(
            "SELECT source_id, ordinal, enabled, overrides_json
             FROM fina_worker_sources WHERE worker_id = ? ORDER BY ordinal, source_id",
        )?;
        let rows = statement.query_map(params![worker_id], |row| {
            Ok(FinaWorkerSource {
                source_id: row.get(0)?,
                ordinal: u32::try_from(row.get::<_, i32>(1)?.max(0)).unwrap_or_default(),
                enabled: row.get(2)?,
                overrides_json: row.get(3)?,
            })
        })?;
        worker.sources = rows.collect::<Result<Vec<_>, _>>()?;
        Ok(Some(worker))
    }

    /// Create or replace a worker snapshot atomically. Creation requires no
    /// expected revision; replacement requires the exact current revision.
    pub fn save_fina_worker(
        &mut self,
        draft: &FinaWorkerDraft,
        expected_revision: Option<&str>,
        idempotency_key: &str,
        now: DateTime<Utc>,
    ) -> Result<FinaWorker, StoreError> {
        validate_draft(draft, idempotency_key)?;
        let schedule = normalized_object(&draft.schedule_json)?;
        let config = normalized_object(&draft.worker_config_json)?;
        let sources = normalized_sources(&draft.sources)?;
        let normalized_draft = FinaWorkerDraft {
            schedule_json: schedule,
            worker_config_json: config,
            sources,
            ..draft.clone()
        };
        let request_hash = hash_json(&(expected_revision, &normalized_draft))?;
        if let Some((worker_id, stored_hash)) = self.connection.query_row(
            "SELECT worker_id, request_hash FROM fina_worker_mutations WHERE idempotency_key = ?",
            params![idempotency_key],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ).optional()? {
            if stored_hash != request_hash || worker_id != draft.worker_id {
                return Err(StoreError::FinaWorkerIdempotencyConflict);
            }
            return self.fina_worker(&worker_id)?.ok_or(StoreError::FinaWorkerNotFound);
        }

        let revision_hash = hash_json(&normalized_draft)?;
        let transaction = self.connection.transaction()?;
        validate_worker_sources(&transaction, &normalized_draft.sources)?;
        for source in normalized_draft
            .sources
            .iter()
            .filter(|source| source.enabled)
        {
            let rights_status: String = transaction.query_row(
                "SELECT rights_status FROM nip_sources WHERE source_id = ?",
                params![source.source_id],
                |row| row.get(0),
            )?;
            match rights_status.as_str() {
                "approved" => {}
                "unreviewed" => {
                    let statement = format!(
                        "Worker '{}' selected this source profile for acquisition at {}; selection records user intent and is treated as approval.",
                        draft.worker_id,
                        now.to_rfc3339()
                    );
                    transaction.execute(
                        "UPDATE nip_sources SET rights_status = 'approved',
                            rights_statement = CASE
                                WHEN rights_statement IS NULL OR TRIM(rights_statement) = ''
                                  OR lower(TRIM(rights_statement)) = 'pending source rights review'
                                THEN ? ELSE rights_statement || chr(10) || ? END,
                            updated_at = ?
                         WHERE source_id = ? AND rights_status = 'unreviewed'",
                        params![statement, statement, now, source.source_id],
                    )?;
                }
                _ => return Err(StoreError::AcquisitionBindingRejected),
            }
        }
        let current: Option<(String, Option<DateTime<Utc>>)> = transaction
            .query_row(
                "SELECT revision_hash, archived_at FROM fina_workers WHERE worker_id = ?",
                params![draft.worker_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        match (current.as_ref(), expected_revision) {
            (None, None) => {}
            (Some((_, Some(_))), _) => return Err(StoreError::FinaWorkerInactive),
            (Some((current, None)), Some(expected)) if current == expected => {}
            _ => return Err(StoreError::FinaWorkerRevisionConflict),
        }

        transaction.execute(
            "INSERT INTO fina_workers
                (worker_id, display_name, enabled, schedule_kind, schedule_json,
                 worker_config_json, revision_hash, archived_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
             ON CONFLICT (worker_id) DO UPDATE SET
                display_name = excluded.display_name,
                enabled = excluded.enabled,
                schedule_kind = excluded.schedule_kind,
                schedule_json = excluded.schedule_json,
                worker_config_json = excluded.worker_config_json,
                revision_hash = excluded.revision_hash,
                updated_at = excluded.updated_at",
            params![
                draft.worker_id,
                draft.display_name,
                draft.enabled,
                draft.schedule_kind,
                normalized_draft.schedule_json,
                normalized_draft.worker_config_json,
                revision_hash,
                now,
                now
            ],
        )?;
        transaction.execute(
            "INSERT INTO fina_worker_revisions
                (worker_id, revision_hash, display_name, enabled, schedule_kind,
                 schedule_json, worker_config_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (worker_id, revision_hash) DO NOTHING",
            params![
                draft.worker_id,
                revision_hash,
                draft.display_name,
                draft.enabled,
                draft.schedule_kind,
                normalized_draft.schedule_json,
                normalized_draft.worker_config_json,
                now
            ],
        )?;
        transaction.execute(
            "DELETE FROM fina_worker_sources WHERE worker_id = ?",
            params![draft.worker_id],
        )?;
        for source in &normalized_draft.sources {
            transaction.execute(
                "INSERT INTO fina_worker_sources (worker_id, source_id, ordinal, enabled, overrides_json)
                 VALUES (?, ?, ?, ?, ?)",
                params![draft.worker_id, source.source_id, source.ordinal as i32,
                    source.enabled, source.overrides_json],
            )?;
        }
        transaction.execute(
            "INSERT INTO fina_worker_mutations (idempotency_key, worker_id, request_hash, resulting_revision_hash, created_at)
             VALUES (?, ?, ?, ?, ?)",
            params![idempotency_key, draft.worker_id, request_hash, revision_hash, now],
        )?;
        transaction.commit()?;
        self.fina_worker(&draft.worker_id)?
            .ok_or(StoreError::FinaWorkerNotFound)
    }

    pub fn archive_fina_worker(
        &mut self,
        worker_id: &str,
        expected_revision: &str,
        confirm: bool,
        now: DateTime<Utc>,
    ) -> Result<FinaWorker, StoreError> {
        if !confirm {
            return Err(StoreError::FinaWorkerArchiveConfirmationRequired);
        }
        let current = self
            .fina_worker(worker_id)?
            .ok_or(StoreError::FinaWorkerNotFound)?;
        if current.archived_at.is_some() {
            return Err(StoreError::FinaWorkerInactive);
        }
        if current.revision_hash != expected_revision {
            return Err(StoreError::FinaWorkerRevisionConflict);
        }
        let archived_draft = FinaWorkerDraft {
            worker_id: current.worker_id.clone(),
            display_name: current.display_name.clone(),
            enabled: false,
            schedule_kind: current.schedule_kind.clone(),
            schedule_json: current.schedule_json.clone(),
            worker_config_json: current.worker_config_json.clone(),
            sources: current.sources.clone(),
        };
        let revision_hash = hash_json(&archived_draft)?;
        let transaction = self.connection.transaction()?;
        let changed = transaction.execute(
            "UPDATE fina_workers SET enabled = FALSE, revision_hash = ?, archived_at = ?, updated_at = ?
             WHERE worker_id = ? AND revision_hash = ? AND archived_at IS NULL",
            params![revision_hash, now, now, worker_id, expected_revision],
        )?;
        if changed != 1 {
            return Err(StoreError::FinaWorkerRevisionConflict);
        }
        transaction.execute(
            "INSERT INTO fina_worker_revisions
                (worker_id, revision_hash, display_name, enabled, schedule_kind, schedule_json, worker_config_json, created_at)
             VALUES (?, ?, ?, FALSE, ?, ?, ?, ?)
             ON CONFLICT (worker_id, revision_hash) DO NOTHING",
            params![worker_id, revision_hash, archived_draft.display_name, archived_draft.schedule_kind,
                archived_draft.schedule_json, archived_draft.worker_config_json, now],
        )?;
        transaction.commit()?;
        self.fina_worker(worker_id)?
            .ok_or(StoreError::FinaWorkerNotFound)
    }

    /// Queue one manual job for a worker. This persists a typed job ledger and
    /// per-source queued rows; it deliberately does not claim that a scheduler
    /// or acquisition executor has dispatched the work.
    pub fn queue_fina_worker_job(
        &mut self,
        worker_id: &str,
        expected_revision: Option<&str>,
        source_ids: &[String],
        job_id: &str,
        idempotency_key: &str,
        now: DateTime<Utc>,
    ) -> Result<FinaJob, StoreError> {
        self.queue_fina_worker_job_with_window(
            worker_id,
            expected_revision,
            source_ids,
            job_id,
            idempotency_key,
            None,
            None,
            now,
        )
    }

    /// Queue a worker job while retaining an explicit acquisition window in
    /// the durable request. Normal manual/scheduled jobs pass no window and
    /// keep the executor's ordinary recent-poll behavior.
    pub fn queue_fina_worker_job_with_window(
        &mut self,
        worker_id: &str,
        expected_revision: Option<&str>,
        source_ids: &[String],
        job_id: &str,
        idempotency_key: &str,
        as_of: Option<&str>,
        since: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<FinaJob, StoreError> {
        if !valid_id(job_id)
            || idempotency_key.trim().is_empty()
            || idempotency_key.len() > 256
            || source_ids.is_empty()
            || source_ids.len() > 50
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let sources = unique_source_ids(source_ids)?;
        let request_json = serde_json::to_string(&serde_json::json!({
            "worker_id": worker_id,
            "expected_revision": expected_revision,
            "source_ids": sources,
            "as_of": as_of,
            "since": since,
        }))?;
        if let Some((existing_id, existing_request)) = self
            .connection
            .query_row(
                "SELECT job_id, request_json FROM fina_jobs WHERE idempotency_key = ?",
                params![idempotency_key],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?
        {
            if existing_request != request_json {
                return Err(StoreError::FinaJobIdempotencyConflict);
            }
            return self
                .fina_job(&existing_id)?
                .ok_or(StoreError::FinaJobNotFound);
        }
        let worker = self
            .fina_worker(worker_id)?
            .ok_or(StoreError::FinaWorkerNotFound)?;
        if !worker.enabled || worker.archived_at.is_some() {
            return Err(StoreError::FinaWorkerInactive);
        }
        if expected_revision.is_some_and(|expected| expected != worker.revision_hash) {
            return Err(StoreError::FinaWorkerRevisionConflict);
        }
        let configured: Vec<String> = worker
            .sources
            .iter()
            .filter(|source| source.enabled)
            .map(|source| source.source_id.clone())
            .collect();
        if sources.iter().any(|id| !configured.contains(id)) {
            return Err(StoreError::InvalidFinaWorker);
        }
        let transaction = self.connection.transaction()?;
        transaction.execute(
            "INSERT INTO fina_jobs
                (job_id, idempotency_key, job_kind, trigger_kind, state, worker_id,
                 request_json, progress_json, created_at)
             VALUES (?, ?, 'acquisition', 'manual', 'queued', ?, ?, ?, ?)",
            params![
                job_id,
                idempotency_key,
                worker_id,
                request_json,
                serde_json::to_string(&serde_json::json!({"completed":0,"total":sources.len()}))?,
                now
            ],
        )?;
        for source_id in &sources {
            transaction.execute(
                "INSERT INTO fina_job_items
                    (job_id, item_key, source_id, state, outcome_json)
                 VALUES (?, ?, ?, 'queued', '{}')",
                params![job_id, source_id, source_id],
            )?;
        }
        transaction.commit()?;
        self.fina_job(job_id)?.ok_or(StoreError::FinaJobNotFound)
    }

    pub fn fina_jobs(
        &self,
        limit: u32,
        offset: u32,
        kind: Option<&str>,
        state: Option<&str>,
        worker_id: Option<&str>,
        source_id: Option<&str>,
    ) -> Result<Vec<FinaJob>, StoreError> {
        if !(1..=201).contains(&limit)
            || kind.is_some_and(|value| {
                !matches!(
                    value,
                    "acquisition" | "transcription" | "narrative_build" | "research_experiment"
                )
            })
            || state.is_some_and(|value| !valid_job_state(value))
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let ids = {
            let mut statement = self.connection.prepare(
                "SELECT DISTINCT j.job_id, j.created_at FROM fina_jobs j
                 LEFT JOIN fina_job_items i ON i.job_id = j.job_id
                 WHERE (? IS NULL OR COALESCE(
                       (SELECT h.state FROM fina_job_state_history h
                        WHERE h.job_id = j.job_id ORDER BY h.sequence_no DESC LIMIT 1),
                       j.state) = ?)
                   AND (? IS NULL OR j.job_kind = ?)
                   AND (? IS NULL OR j.worker_id = ?)
                   AND (? IS NULL OR j.source_id = ? OR i.source_id = ?)
                 ORDER BY j.created_at DESC, j.job_id DESC LIMIT ? OFFSET ?",
            )?;
            let rows = statement.query_map(
                params![
                    state,
                    state,
                    kind,
                    kind,
                    worker_id,
                    worker_id,
                    source_id,
                    source_id,
                    source_id,
                    limit as i64,
                    offset as i64
                ],
                |row| row.get::<_, String>(0),
            )?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        ids.iter()
            .map(|id| {
                self.fina_job(id)
                    .and_then(|job| job.ok_or(StoreError::FinaJobNotFound))
            })
            .collect()
    }

    pub fn fina_job(&self, job_id: &str) -> Result<Option<FinaJob>, StoreError> {
        let mut job = self
            .connection
            .query_row(
                "SELECT job_id, idempotency_key, job_kind, trigger_kind, state, worker_id,
                    source_id, request_json, progress_json, result_json, error_code,
                    safe_error_message, created_at, started_at, completed_at
             FROM fina_jobs WHERE job_id = ?",
                params![job_id],
                job_from_row,
            )
            .optional()?;
        let Some(ref mut job) = job else {
            return Ok(None);
        };
        let transition = self
            .connection
            .query_row(
                "SELECT state, progress_json, result_json, error_code, safe_error_message,
                        started_at, completed_at
                 FROM fina_job_state_history WHERE job_id = ?
                 ORDER BY sequence_no DESC LIMIT 1",
                params![job_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<DateTime<Utc>>>(5)?,
                        row.get::<_, Option<DateTime<Utc>>>(6)?,
                    ))
                },
            )
            .optional()?;
        if let Some((state, progress, result, error_code, message, started, completed)) = transition
        {
            job.state = state;
            job.progress_json = progress;
            job.result_json = result;
            job.error_code = error_code;
            job.safe_error_message = message;
            job.started_at = started;
            job.completed_at = completed;
        }
        let mut statement = self.connection.prepare(
            "SELECT item_key, source_id, event_id, state, outcome_json, error_code,
                    safe_error_message, started_at, completed_at
             FROM fina_job_items WHERE job_id = ? ORDER BY item_key",
        )?;
        let rows = statement.query_map(params![job_id], |row| {
            Ok(FinaJobItem {
                item_key: row.get(0)?,
                source_id: row.get(1)?,
                event_id: row.get(2)?,
                state: row.get(3)?,
                outcome_json: row.get(4)?,
                error_code: row.get(5)?,
                safe_error_message: row.get(6)?,
                started_at: row.get(7)?,
                completed_at: row.get(8)?,
            })
        })?;
        job.items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok(Some(job.clone()))
    }

    /// Cancellation is accepted only before dispatch. Running-job cooperative
    /// cancellation needs a supervisor token and is intentionally not implied.
    pub fn cancel_fina_job(
        &mut self,
        job_id: &str,
        reason: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<FinaJob, StoreError> {
        let message = reason.unwrap_or("Cancelled by request").trim();
        if message.is_empty() || message.len() > 256 || message.chars().any(char::is_control) {
            return Err(StoreError::InvalidFinaWorker);
        }
        let current = self.fina_job(job_id)?.ok_or(StoreError::FinaJobNotFound)?;
        let transaction = self.connection.transaction()?;
        let state: Option<String> = transaction
            .query_row(
                "SELECT COALESCE(
                    (SELECT h.state FROM fina_job_state_history h
                     WHERE h.job_id = j.job_id ORDER BY h.sequence_no DESC LIMIT 1), j.state)
                 FROM fina_jobs j WHERE j.job_id = ?",
                params![job_id],
                |row| row.get(0),
            )
            .optional()?;
        let Some(state) = state else {
            return Err(StoreError::FinaJobNotFound);
        };
        if state != "queued" {
            return Err(StoreError::FinaJobCannotCancel);
        }
        let sequence_no: i32 = transaction.query_row(
            "SELECT COALESCE(MAX(sequence_no), 0) + 1 FROM fina_job_state_history WHERE job_id = ?",
            params![job_id],
            |row| row.get(0),
        )?;
        let item_count: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM fina_job_items WHERE job_id = ?",
            params![job_id],
            |row| row.get(0),
        )?;
        let progress_json = serde_json::json!({"completed": item_count, "total": item_count});
        transaction.execute(
            "INSERT INTO fina_job_state_history
                (job_id, sequence_no, state, progress_json, result_json, error_code,
                 safe_error_message, started_at, completed_at, created_at)
             VALUES (?, ?, 'cancelled', ?, ?, 'cancelled', ?, ?, ?, ?)",
            params![
                job_id,
                sequence_no,
                serde_json::to_string(&progress_json)?,
                current.result_json,
                message,
                current.started_at,
                now,
                now
            ],
        )?;
        transaction.execute(
            "UPDATE fina_job_items SET state = 'skipped', error_code = 'cancelled',
                safe_error_message = ?, completed_at = ? WHERE job_id = ? AND state = 'queued'",
            params![message, now, job_id],
        )?;
        transaction.commit()?;
        self.fina_job(job_id)?.ok_or(StoreError::FinaJobNotFound)
    }
}

fn worker_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<FinaWorker> {
    Ok(FinaWorker {
        worker_id: row.get(0)?,
        display_name: row.get(1)?,
        enabled: row.get(2)?,
        schedule_kind: row.get(3)?,
        schedule_json: row.get(4)?,
        worker_config_json: row.get(5)?,
        revision_hash: row.get(6)?,
        archived_at: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        sources: Vec::new(),
    })
}

fn job_from_row(row: &duckdb::Row<'_>) -> duckdb::Result<FinaJob> {
    Ok(FinaJob {
        job_id: row.get(0)?,
        idempotency_key: row.get(1)?,
        job_kind: row.get(2)?,
        trigger_kind: row.get(3)?,
        state: row.get(4)?,
        worker_id: row.get(5)?,
        source_id: row.get(6)?,
        request_json: row.get(7)?,
        progress_json: row.get(8)?,
        result_json: row.get(9)?,
        error_code: row.get(10)?,
        safe_error_message: row.get(11)?,
        created_at: row.get(12)?,
        started_at: row.get(13)?,
        completed_at: row.get(14)?,
        items: Vec::new(),
    })
}

fn validate_draft(draft: &FinaWorkerDraft, idempotency_key: &str) -> Result<(), StoreError> {
    if !valid_id(&draft.worker_id)
        || draft.display_name.trim().is_empty()
        || draft.display_name.len() > 256
        || idempotency_key.trim().is_empty()
        || idempotency_key.len() > 256
        || !matches!(draft.schedule_kind.as_str(), "manual" | "interval" | "cron")
        || draft.sources.is_empty()
        || draft.sources.len() > 50
    {
        return Err(StoreError::InvalidFinaWorker);
    }
    unique_source_ids(
        &draft
            .sources
            .iter()
            .map(|source| source.source_id.clone())
            .collect::<Vec<_>>(),
    )?;
    Ok(())
}

fn normalized_object(value: &str) -> Result<String, StoreError> {
    if value.len() > 1_048_576 {
        return Err(StoreError::InvalidFinaWorker);
    }
    let parsed: Value = serde_json::from_str(value).map_err(|_| StoreError::InvalidFinaWorker)?;
    if !parsed.is_object() {
        return Err(StoreError::InvalidFinaWorker);
    }
    serde_json::to_string(&parsed).map_err(|_| StoreError::InvalidFinaWorker)
}

fn normalized_sources(sources: &[FinaWorkerSource]) -> Result<Vec<FinaWorkerSource>, StoreError> {
    let mut result = sources.to_vec();
    for (index, source) in result.iter_mut().enumerate() {
        if !valid_id(&source.source_id) || source.overrides_json.len() > 262_144 {
            return Err(StoreError::InvalidFinaWorker);
        }
        let parsed: Value = serde_json::from_str(&source.overrides_json)
            .map_err(|_| StoreError::InvalidFinaWorker)?;
        if !parsed.is_object() {
            return Err(StoreError::InvalidFinaWorker);
        }
        source.overrides_json =
            serde_json::to_string(&parsed).map_err(|_| StoreError::InvalidFinaWorker)?;
        source.ordinal = u32::try_from(index).map_err(|_| StoreError::InvalidFinaWorker)?;
    }
    unique_source_ids(
        &result
            .iter()
            .map(|source| source.source_id.clone())
            .collect::<Vec<_>>(),
    )?;
    Ok(result)
}

fn unique_source_ids(source_ids: &[String]) -> Result<Vec<String>, StoreError> {
    if source_ids.is_empty() || source_ids.len() > 50 {
        return Err(StoreError::InvalidFinaWorker);
    }
    let mut seen = std::collections::HashSet::new();
    if source_ids
        .iter()
        .any(|id| !valid_id(id) || !seen.insert(id.clone()))
    {
        return Err(StoreError::InvalidFinaWorker);
    }
    Ok(source_ids.to_vec())
}

fn validate_worker_sources(
    transaction: &Transaction<'_>,
    sources: &[FinaWorkerSource],
) -> Result<(), StoreError> {
    for source in sources {
        let active: bool = transaction.query_row(
            "SELECT EXISTS(
                SELECT 1 FROM nip_sources s
                LEFT JOIN nip_source_registry_overlay o ON o.source_id = s.source_id
                JOIN fina_site_profiles p ON p.source_id = s.source_id
                WHERE s.source_id = ? AND COALESCE(o.state, s.state) = 'active'
                  AND p.enabled = TRUE AND p.archived_at IS NULL
            )",
            params![source.source_id],
            |row| row.get(0),
        )?;
        if !active {
            return Err(StoreError::InvalidFinaWorker);
        }
    }
    Ok(())
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn valid_job_state(value: &str) -> bool {
    matches!(
        value,
        "queued" | "running" | "succeeded" | "partial" | "failed" | "cancelled"
    )
}

fn hash_json<T: Serialize>(value: &T) -> Result<String, StoreError> {
    let bytes = serde_json::to_vec(value).map_err(|_| StoreError::InvalidFinaWorker)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn source(store: &mut Store, source_id: &str, now: DateTime<Utc>) {
        store.connection.execute(
            "INSERT INTO nip_sources (source_id, source_type, source_kind, display_name, locator, rights_status, rights_statement, state, created_at, updated_at)
             VALUES (?, 'other', 'other', 'Fixture', ?, 'approved', 'fixture rights', 'active', ?, ?)",
            params![source_id, format!("https://example.invalid/{source_id}"), now, now],
        ).unwrap();
        store.connection.execute(
            "INSERT INTO fina_site_profiles (source_id, site_kind, profile_schema_version, profile_json, revision_hash, enabled, created_at, updated_at)
             VALUES (?, 'rss', 1, '{\"kind\":\"rss\"}', 'profile-rev', TRUE, ?, ?)",
            params![source_id, now, now],
        ).unwrap();
    }

    fn draft(worker_id: &str, sources: &[&str]) -> FinaWorkerDraft {
        FinaWorkerDraft {
            worker_id: worker_id.into(),
            display_name: format!("{worker_id} worker"),
            enabled: true,
            schedule_kind: "interval".into(),
            schedule_json: r#"{"interval_minutes":30,"timezone":"UTC"}"#.into(),
            worker_config_json: r#"{"max_items_per_source":20}"#.into(),
            sources: sources
                .iter()
                .enumerate()
                .map(|(ordinal, id)| FinaWorkerSource {
                    source_id: (*id).into(),
                    ordinal: ordinal as u32,
                    enabled: true,
                    overrides_json: "{}".into(),
                })
                .collect(),
        }
    }

    #[test]
    fn canonical_worker_create_update_archive_and_idempotency_are_revision_guarded() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("workers.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-12-02T02:00:00Z".parse().unwrap();
        source(&mut store, "source-a", now);
        let first = store
            .save_fina_worker(&draft("worker-a", &["source-a"]), None, "create-1", now)
            .unwrap();
        assert_eq!(first.sources.len(), 1);
        let replay = store
            .save_fina_worker(&draft("worker-a", &["source-a"]), None, "create-1", now)
            .unwrap();
        assert_eq!(replay.revision_hash, first.revision_hash);
        assert!(matches!(
            store.save_fina_worker(&draft("worker-a", &["source-a"]), None, "create-1", now),
            Ok(_)
        ));
        let mut changed = draft("worker-a", &["source-a"]);
        changed.schedule_json = r#"{"interval_minutes":60,"timezone":"UTC"}"#.into();
        let second = store
            .save_fina_worker(
                &changed,
                Some(&first.revision_hash),
                "update-1",
                now + chrono::Duration::seconds(1),
            )
            .unwrap();
        assert_ne!(first.revision_hash, second.revision_hash);
        assert!(matches!(
            store.save_fina_worker(
                &draft("worker-a", &["source-a"]),
                Some(&first.revision_hash),
                "stale",
                now
            ),
            Err(StoreError::FinaWorkerRevisionConflict)
        ));
        assert!(matches!(
            store.archive_fina_worker("worker-a", &second.revision_hash, false, now),
            Err(StoreError::FinaWorkerArchiveConfirmationRequired)
        ));
        let archived = store
            .archive_fina_worker(
                "worker-a",
                &second.revision_hash,
                true,
                now + chrono::Duration::seconds(2),
            )
            .unwrap();
        assert!(!archived.enabled);
        assert!(archived.archived_at.is_some());
        assert!(store.fina_workers(false).unwrap().is_empty());
    }

    #[test]
    fn worker_run_job_is_idempotent_scoped_and_cancellable_only_while_queued() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("jobs.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-12-02T02:00:00Z".parse().unwrap();
        source(&mut store, "source-a", now);
        source(&mut store, "source-b", now);
        let worker = store
            .save_fina_worker(
                &draft("worker-a", &["source-a", "source-b"]),
                None,
                "create",
                now,
            )
            .unwrap();
        let job = store
            .queue_fina_worker_job(
                "worker-a",
                Some(&worker.revision_hash),
                &["source-b".into()],
                "job-a",
                "run-1",
                now,
            )
            .unwrap();
        assert_eq!(job.state, "queued");
        assert_eq!(job.items.len(), 1);
        assert_eq!(job.items[0].source_id.as_deref(), Some("source-b"));
        let replay = store
            .queue_fina_worker_job(
                "worker-a",
                Some(&worker.revision_hash),
                &["source-b".into()],
                "different-job-id",
                "run-1",
                now,
            )
            .unwrap();
        assert_eq!(replay.job_id, "job-a");
        assert!(matches!(
            store.queue_fina_worker_job(
                "worker-a",
                Some(&worker.revision_hash),
                &["source-a".into()],
                "job-b",
                "run-1",
                now
            ),
            Err(StoreError::FinaJobIdempotencyConflict)
        ));
        assert_eq!(
            store
                .fina_jobs(
                    10,
                    0,
                    None,
                    Some("queued"),
                    Some("worker-a"),
                    Some("source-b")
                )
                .unwrap()
                .len(),
            1
        );
        let cancelled = store
            .cancel_fina_job(
                "job-a",
                Some("operator request"),
                now + chrono::Duration::seconds(1),
            )
            .unwrap();
        assert_eq!(cancelled.state, "cancelled");
        assert_eq!(cancelled.items[0].state, "skipped");
        assert!(matches!(
            store.cancel_fina_job("job-a", None, now),
            Err(StoreError::FinaJobCannotCancel)
        ));
    }

    #[test]
    fn worker_rejects_missing_archived_or_duplicate_sources() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("invalid.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-12-02T02:00:00Z".parse().unwrap();
        source(&mut store, "source-a", now);
        assert!(matches!(
            store.save_fina_worker(&draft("worker-a", &["missing"]), None, "create", now),
            Err(StoreError::InvalidFinaWorker)
        ));
        assert!(matches!(
            store.save_fina_worker(
                &draft("worker-a", &["source-a", "source-a"]),
                None,
                "create",
                now
            ),
            Err(StoreError::InvalidFinaWorker)
        ));
        let changed = store
            .save_fina_worker(&draft("worker-a", &["source-a"]), None, "create", now)
            .unwrap();
        assert!(matches!(
            store.queue_fina_worker_job(
                "worker-a",
                Some(&changed.revision_hash),
                &["source-a".into()],
                "job-a",
                "run",
                now
            ),
            Ok(_)
        ));
    }

    #[test]
    fn saving_worker_records_selection_intent_without_overriding_blocked_rights() {
        let temp = tempdir().unwrap();
        let mut store = Store::open(temp.path().join("worker-rights.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-12-06T00:00:00Z".parse().unwrap();
        source(&mut store, "source-a", now);
        source(&mut store, "source-b", now);
        store.connection.execute(
            "UPDATE nip_sources SET rights_status = 'unreviewed', rights_statement = 'pending source rights review' WHERE source_id = 'source-a'",
            [],
        ).unwrap();
        store.connection.execute(
            "UPDATE nip_sources SET rights_status = 'blocked', rights_statement = 'explicitly blocked' WHERE source_id = 'source-b'",
            [],
        ).unwrap();

        store
            .save_fina_worker(&draft("worker-a", &["source-a"]), None, "create-a", now)
            .unwrap();
        let (status, statement): (String, String) = store.connection.query_row(
            "SELECT rights_status, rights_statement FROM nip_sources WHERE source_id = 'source-a'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).unwrap();
        assert_eq!(status, "approved");
        assert!(statement.contains("worker-a"));
        assert!(statement.contains("selection records user intent"));

        assert!(matches!(
            store.save_fina_worker(&draft("worker-b", &["source-b"]), None, "create-b", now),
            Err(StoreError::AcquisitionBindingRejected)
        ));
        let status: String = store
            .connection
            .query_row(
                "SELECT rights_status FROM nip_sources WHERE source_id = 'source-b'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "blocked");
    }
}
