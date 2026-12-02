use crate::{FinaJob, Store, StoreError};
use chrono::{DateTime, Utc};
use duckdb::{params, OptionalExt, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

const FAMILIES: [&str; 8] = [
    "entities",
    "sentiment",
    "radar",
    "timeline",
    "graph",
    "claims",
    "hypotheses",
    "engineered_features",
];
fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}
fn digest<T: Serialize>(value: &T) -> Result<String, StoreError> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(value).map_err(|_| StoreError::InvalidFinaWorker)?)
    ))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NarrativeFamilyResult {
    pub family: String,
    pub state: String,
    pub event_ids: Vec<String>,
    pub provenance: Value,
    pub values: Value,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NarrativeBuild {
    pub build_id: String,
    pub state: String,
    pub results: Vec<NarrativeFamilyResult>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaFeatureSetDraft {
    pub feature_set_id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub feature_keys: Vec<String>,
    pub expected_revision: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FinaFeatureSet {
    pub feature_set_id: String,
    pub display_name: String,
    pub description: Option<String>,
    pub version: i32,
    pub revision_hash: String,
    pub feature_keys: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FinaResearchVariantDraft {
    pub variant_id: String,
    pub variant_key: String,
    pub variant_kind: String,
    pub feature_group: Option<String>,
    pub config: Value,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FinaResearchExperimentDraft {
    pub experiment_id: String,
    pub display_name: String,
    pub worker_id: String,
    pub feature_set_id: String,
    pub feature_set_version: i32,
    pub execution_mode: String,
    pub variants: Vec<FinaResearchVariantDraft>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FinaResearchVariant {
    pub variant_id: String,
    pub variant_key: String,
    pub variant_kind: String,
    pub feature_group: Option<String>,
    pub state: String,
    pub metrics: Option<Value>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FinaResearchExperiment {
    pub experiment_id: String,
    pub display_name: String,
    pub state: String,
    pub worker_id: String,
    pub feature_set_id: String,
    pub feature_set_version: i32,
    pub reproducibility_hash: String,
    pub execution_mode: String,
    pub variants: Vec<FinaResearchVariant>,
}

impl Store {
    pub fn create_narrative_build(
        &mut self,
        build_id: &str,
        event_ids: &[String],
        families: &[String],
        idempotency_key: &str,
        now: DateTime<Utc>,
    ) -> Result<NarrativeBuild, StoreError> {
        if !valid_id(build_id)
            || idempotency_key.trim().is_empty()
            || idempotency_key.len() > 256
            || event_ids.is_empty()
            || event_ids.len() > 200
            || families.is_empty()
            || families.iter().any(|f| !FAMILIES.contains(&f.as_str()))
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let mut unique = HashSet::new();
        if event_ids.iter().any(|id| !unique.insert(id.as_str())) {
            return Err(StoreError::InvalidFinaWorker);
        }
        let mut fam = families.to_vec();
        fam.sort();
        fam.dedup();
        if fam.len() != families.len() {
            return Err(StoreError::InvalidFinaWorker);
        }
        let all = self.all_events()?;
        let mut selected = Vec::new();
        for id in event_ids {
            selected.push(
                all.iter()
                    .find(|e| e.event_id.as_str() == id)
                    .cloned()
                    .ok_or(StoreError::InvalidFinaWorker)?,
            );
        }
        let tx = self.connection.transaction()?;
        let existing: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM fina_narrative_build_results WHERE build_id=?)",
            params![build_id],
            |r| r.get(0),
        )?;
        if existing {
            drop(tx);
            return self.read_narrative_build(build_id);
        }
        for family in &fam {
            for event in &selected {
                let provenance = serde_json::json!({"event_id":event.event_id.as_str(),"source_id":event.source_id.as_str(),"content_hash":event.content_hash,"published_at":event.times.published_at,"ingested_at":event.times.ingested_at,"idempotency_key":idempotency_key});
                let values = serde_json::json!({"available":true,"family":family});
                let result = serde_json::json!({"family":family,"state":"succeeded","event_id":event.event_id.as_str(),"values":values});
                tx.execute("INSERT INTO fina_narrative_build_results(build_id,family,event_id,state,result_json,provenance_json,input_hash,algorithm_version,created_at) VALUES(?,?,?,'succeeded',?,?,?,'narrative-baseline-v1',?)",params![build_id,family,event.event_id.as_str(),result.to_string(),provenance.to_string(),digest(&(family,&event.content_hash))?,now])?;
            }
        }
        tx.commit()?;
        self.read_narrative_build(build_id)
    }
    fn read_narrative_build(&self, id: &str) -> Result<NarrativeBuild, StoreError> {
        let mut st=self.connection.prepare("SELECT family,event_id,state,result_json,provenance_json FROM fina_narrative_build_results WHERE build_id=? ORDER BY family,event_id")?;
        let rows = st.query_map(params![id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        let mut groups: BTreeMap<String, NarrativeFamilyResult> = BTreeMap::new();
        for row in rows {
            let (family, event_id, state, result, prov) = row?;
            let values: Value =
                serde_json::from_str(&result).map_err(|_| StoreError::InvalidFinaWorker)?;
            let provenance: Value =
                serde_json::from_str(&prov).map_err(|_| StoreError::InvalidFinaWorker)?;
            let e = groups
                .entry(family.clone())
                .or_insert_with(|| NarrativeFamilyResult {
                    family,
                    state: state.clone(),
                    event_ids: vec![],
                    provenance: Value::Array(vec![]),
                    values: Value::Array(vec![]),
                });
            e.event_ids.push(event_id);
            e.provenance.as_array_mut().unwrap().push(provenance);
            e.values.as_array_mut().unwrap().push(values);
        }
        if groups.is_empty() {
            return Err(StoreError::InvalidFinaWorker);
        }
        Ok(NarrativeBuild {
            build_id: id.to_owned(),
            state: "succeeded".into(),
            results: groups.into_values().collect(),
        })
    }
    pub fn latest_narrative_build(&self) -> Result<Option<NarrativeBuild>, StoreError> {
        let id:Option<String>=self.connection.query_row("SELECT build_id FROM fina_narrative_build_results ORDER BY created_at DESC,build_id DESC LIMIT 1",[],|r|r.get(0)).optional()?;
        id.map(|v| self.read_narrative_build(&v)).transpose()
    }

    pub fn list_fina_feature_sets(&self) -> Result<Vec<FinaFeatureSet>, StoreError> {
        let mut st = self.connection.prepare(
            "SELECT feature_set_id FROM fina_feature_sets ORDER BY created_at,feature_set_id",
        )?;
        let ids = st
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        ids.iter()
            .map(|id| {
                self.fina_feature_set(id)?
                    .ok_or(StoreError::InvalidFinaWorker)
            })
            .collect()
    }
    pub fn fina_feature_set(&self, id: &str) -> Result<Option<FinaFeatureSet>, StoreError> {
        let row=self.connection.query_row("SELECT display_name,description,current_version,revision_hash FROM fina_feature_sets WHERE feature_set_id=?",params![id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,i32>(2)?,r.get::<_,String>(3)?))).optional()?;
        let Some((display_name, description, version, revision_hash)) = row else {
            return Ok(None);
        };
        let mut st=self.connection.prepare("SELECT feature_key FROM fina_feature_set_members WHERE feature_set_id=? AND feature_set_version=? ORDER BY ordinal,feature_key")?;
        let keys = st
            .query_map(params![id, version], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Some(FinaFeatureSet {
            feature_set_id: id.into(),
            display_name,
            description,
            version,
            revision_hash,
            feature_keys: keys,
        }))
    }
    pub fn save_fina_feature_set(
        &mut self,
        d: &FinaFeatureSetDraft,
        now: DateTime<Utc>,
    ) -> Result<FinaFeatureSet, StoreError> {
        let mut keys = d.feature_keys.clone();
        keys.sort();
        keys.dedup();
        if !valid_id(&d.feature_set_id)
            || d.display_name.trim().is_empty()
            || d.display_name.len() > 256
            || d.description.as_ref().is_some_and(|v| v.len() > 4096)
            || keys.is_empty()
            || keys.len() > 8
            || keys.len() != d.feature_keys.len()
            || keys.iter().any(|k| !FAMILIES.contains(&k.as_str()))
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let previous = self.fina_feature_set(&d.feature_set_id)?;
        let version = if let Some(old) = previous {
            if d.expected_revision.as_deref() != Some(old.revision_hash.as_str()) {
                return Err(StoreError::FinaWorkerRevisionConflict);
            }
            old.version + 1
        } else {
            if d.expected_revision.is_some() {
                return Err(StoreError::FinaWorkerRevisionConflict);
            }
            1
        };
        let body = serde_json::json!({"display_name":d.display_name.trim(),"description":d.description,"feature_keys":keys,"version":version});
        let hash = digest(&body)?;
        let tx = self.connection.transaction()?;
        for key in &keys {
            let family = match key.as_str() {
                "entities" => "entity",
                "claims" => "claim",
                "hypotheses" => "hypothesis",
                "engineered_features" => "engineered",
                x => x,
            };
            tx.execute("INSERT INTO fina_feature_definitions(feature_key,definition_version,family,definition_json,algorithm_version,created_at) VALUES(?,1,?,?,?,?) ON CONFLICT DO NOTHING",params![key,family,serde_json::json!({"family":key}).to_string(),"narrative-baseline-v1",now])?;
        }
        tx.execute("INSERT INTO fina_feature_sets(feature_set_id,display_name,description,current_version,revision_hash,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(feature_set_id) DO UPDATE SET display_name=excluded.display_name,description=excluded.description,current_version=excluded.current_version,revision_hash=excluded.revision_hash,updated_at=excluded.updated_at",params![d.feature_set_id,d.display_name.trim(),d.description,version,hash,now,now])?;
        tx.execute("INSERT INTO fina_feature_set_revisions(feature_set_id,version,revision_hash,definition_json,created_at) VALUES(?,?,?,?,?)",params![d.feature_set_id,version,hash,body.to_string(),now])?;
        for (i, key) in keys.iter().enumerate() {
            tx.execute("INSERT INTO fina_feature_set_members(feature_set_id,feature_set_version,feature_key,definition_version,ordinal,required) VALUES(?,?,?,1,?,TRUE)",params![d.feature_set_id,version,key,i as i32])?;
        }
        tx.commit()?;
        self.fina_feature_set(&d.feature_set_id)?
            .ok_or(StoreError::InvalidFinaWorker)
    }
    pub fn delete_fina_feature_set(&mut self, id: &str, revision: &str) -> Result<(), StoreError> {
        let old = self
            .fina_feature_set(id)?
            .ok_or(StoreError::InvalidFinaWorker)?;
        if old.revision_hash != revision {
            return Err(StoreError::FinaWorkerRevisionConflict);
        }
        let tx = self.connection.transaction()?;
        let used: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM fina_research_variants WHERE feature_set_id=?)",
            params![id],
            |r| r.get(0),
        )?;
        if used {
            return Err(StoreError::InvalidFinaWorker);
        }
        tx.execute(
            "DELETE FROM fina_feature_set_members WHERE feature_set_id=?",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM fina_feature_set_revisions WHERE feature_set_id=?",
            params![id],
        )?;
        tx.execute(
            "DELETE FROM fina_feature_sets WHERE feature_set_id=?",
            params![id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn create_fina_research_experiment(
        &mut self,
        d: &FinaResearchExperimentDraft,
        now: DateTime<Utc>,
    ) -> Result<FinaResearchExperiment, StoreError> {
        if !valid_id(&d.experiment_id)
            || d.display_name.trim().is_empty()
            || d.display_name.len() > 256
            || d.execution_mode != "simulation"
            || d.variants.len() != 4
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let fs = self
            .fina_feature_set(&d.feature_set_id)?
            .ok_or(StoreError::InvalidFinaWorker)?;
        if fs.version != d.feature_set_version {
            return Err(StoreError::FinaWorkerRevisionConflict);
        }
        let worker = self
            .fina_worker(&d.worker_id)?
            .ok_or(StoreError::FinaWorkerNotFound)?;
        for kind in ["baseline", "ablation", "control", "treatment"] {
            if d.variants.iter().filter(|v| v.variant_kind == kind).count() != 1 {
                return Err(StoreError::InvalidFinaWorker);
            }
        }
        let mut keys = HashSet::new();
        if d.variants.iter().any(|v| {
            !valid_id(&v.variant_id)
                || !valid_id(&v.variant_key)
                || !keys.insert(v.variant_key.clone())
                || !v.config.is_object()
        }) {
            return Err(StoreError::InvalidFinaWorker);
        }
        let spec = serde_json::json!({"worker_id":worker.worker_id,"feature_set_id":fs.feature_set_id,"feature_set_version":fs.version,"execution_mode":"simulation","variants":d.variants});
        let hash = digest(&spec)?;
        let tx = self.connection.transaction()?;
        tx.execute("INSERT INTO fina_research_experiments(experiment_id,display_name,state,dataset_spec_json,evaluation_spec_json,reproducibility_hash,created_at) VALUES(?,?,'draft',?,?,?,?)",params![d.experiment_id,d.display_name.trim(),serde_json::json!({"worker_id":worker.worker_id,"source_ids":worker.sources.iter().map(|s|s.source_id.clone()).collect::<Vec<_>>()}).to_string(),spec.to_string(),hash,now])?;
        for v in &d.variants {
            if v.variant_kind == "ablation"
                && !fs
                    .feature_keys
                    .contains(&v.feature_group.clone().unwrap_or_default())
            {
                return Err(StoreError::InvalidFinaWorker);
            }
            let mut config = v.config.clone();
            if let Some(g) = &v.feature_group {
                config
                    .as_object_mut()
                    .ok_or(StoreError::InvalidFinaWorker)?
                    .insert("feature_group".into(), Value::String(g.clone()));
            }
            tx.execute("INSERT INTO fina_research_variants(variant_id,experiment_id,variant_key,variant_kind,feature_set_id,feature_set_version,config_json,state) VALUES(?,?,?,?,?,?,?,'draft')",params![v.variant_id,d.experiment_id,v.variant_key,v.variant_kind,fs.feature_set_id,fs.version,config.to_string()])?;
        }
        tx.commit()?;
        self.fina_research_experiment(&d.experiment_id)?
            .ok_or(StoreError::InvalidFinaWorker)
    }
    pub fn run_fina_research_simulation(
        &mut self,
        id: &str,
        now: DateTime<Utc>,
    ) -> Result<FinaResearchExperiment, StoreError> {
        let e = self
            .fina_research_experiment(id)?
            .ok_or(StoreError::InvalidFinaWorker)?;
        if e.state == "completed" {
            return Ok(e);
        }
        if e.state != "draft" {
            return Err(StoreError::InvalidFinaWorker);
        }
        let tx = self.connection.transaction()?;
        tx.execute("UPDATE fina_research_experiments SET state='completed',started_at=?,completed_at=? WHERE experiment_id=? AND state='draft'",params![now,now,id])?;
        for v in &e.variants {
            let metrics = serde_json::json!({"simulation_only":true,"metrics":{},"note":"Configuration replay only; no market-performance data supplied."});
            tx.execute("UPDATE fina_research_variants SET state='completed',metrics_json=? WHERE variant_id=?",params![metrics.to_string(),v.variant_id])?;
        }
        tx.commit()?;
        self.fina_research_experiment(id)?
            .ok_or(StoreError::InvalidFinaWorker)
    }
    pub fn fina_research_experiment(
        &self,
        id: &str,
    ) -> Result<Option<FinaResearchExperiment>, StoreError> {
        let row=self.connection.query_row("SELECT display_name,state,dataset_spec_json,evaluation_spec_json,reproducibility_hash FROM fina_research_experiments WHERE experiment_id=?",params![id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<String>>(4)?))).optional()?;
        let Some((display_name, state, ds, es, hash)) = row else {
            return Ok(None);
        };
        let ds: Value = serde_json::from_str(&ds).map_err(|_| StoreError::InvalidFinaWorker)?;
        let es: Value = serde_json::from_str(&es).map_err(|_| StoreError::InvalidFinaWorker)?;
        let mut st=self.connection.prepare("SELECT variant_id,variant_key,variant_kind,config_json,state,metrics_json FROM fina_research_variants WHERE experiment_id=? ORDER BY variant_key")?;
        let rows = st.query_map(params![id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
            ))
        })?;
        let mut variants = Vec::new();
        for r in rows {
            let (a, b, c, config, state, metrics) = r?;
            let config: Value =
                serde_json::from_str(&config).map_err(|_| StoreError::InvalidFinaWorker)?;
            variants.push(FinaResearchVariant {
                variant_id: a,
                variant_key: b,
                variant_kind: c,
                feature_group: config
                    .get("feature_group")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                state,
                metrics: metrics
                    .map(|m| serde_json::from_str(&m).map_err(|_| StoreError::InvalidFinaWorker))
                    .transpose()?,
            });
        }
        Ok(Some(FinaResearchExperiment {
            experiment_id: id.into(),
            display_name,
            state,
            worker_id: ds
                .get("worker_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            feature_set_id: es
                .get("feature_set_id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            feature_set_version: es
                .get("feature_set_version")
                .and_then(Value::as_i64)
                .unwrap_or_default() as i32,
            reproducibility_hash: hash.unwrap_or_default(),
            execution_mode: "simulation".into(),
            variants,
        }))
    }

    pub fn fina_worker_schedule_state(
        &self,
        id: &str,
    ) -> Result<Option<(String, DateTime<Utc>)>, StoreError> {
        self.connection.query_row("SELECT revision_hash,last_scheduled_for FROM fina_worker_schedule_state WHERE worker_id=?",params![id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(StoreError::from)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn reserve_scheduled_fina_worker_job(
        &mut self,
        worker_id: &str,
        revision: &str,
        sources: &[String],
        slot: DateTime<Utc>,
        job_id: &str,
        key: &str,
        now: DateTime<Utc>,
    ) -> Result<Option<FinaJob>, StoreError> {
        if !valid_id(job_id)
            || key.trim().is_empty()
            || key.len() > 256
            || sources.is_empty()
            || sources.len() > 50
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let worker = self
            .fina_worker(worker_id)?
            .ok_or(StoreError::FinaWorkerNotFound)?;
        if !worker.enabled || worker.archived_at.is_some() {
            return Err(StoreError::FinaWorkerInactive);
        }
        if worker.revision_hash != revision {
            return Err(StoreError::FinaWorkerRevisionConflict);
        }
        let enabled = worker
            .sources
            .iter()
            .filter(|s| s.enabled)
            .map(|s| s.source_id.as_str())
            .collect::<HashSet<_>>();
        let mut seen = HashSet::new();
        if sources
            .iter()
            .any(|s| !valid_id(s) || !seen.insert(s.as_str()) || !enabled.contains(s.as_str()))
        {
            return Err(StoreError::InvalidFinaWorker);
        }
        let request=serde_json::json!({"worker_id":worker_id,"worker_revision":revision,"source_ids":sources,"scheduled_for":slot}).to_string();
        let tx = self.connection.transaction()?;
        let watermark:Option<(String,DateTime<Utc>)>=tx.query_row("SELECT revision_hash,last_scheduled_for FROM fina_worker_schedule_state WHERE worker_id=?",params![worker_id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
        if let Some((r, t)) = watermark {
            if r == revision && t >= slot {
                return Ok(None);
            }
        }
        if let Some((existing, body)) = tx
            .query_row(
                "SELECT job_id,request_json FROM fina_jobs WHERE idempotency_key=?",
                params![key],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        {
            if body != request {
                return Err(StoreError::FinaJobIdempotencyConflict);
            }
            tx.execute("INSERT INTO fina_worker_schedule_state(worker_id,revision_hash,last_scheduled_for,updated_at) VALUES(?,?,?,?) ON CONFLICT(worker_id) DO UPDATE SET revision_hash=excluded.revision_hash,last_scheduled_for=excluded.last_scheduled_for,updated_at=excluded.updated_at",params![worker_id,revision,slot,now])?;
            tx.commit()?;
            return self
                .fina_job(&existing)?
                .map(Some)
                .ok_or(StoreError::FinaJobNotFound);
        }
        tx.execute("INSERT INTO fina_jobs(job_id,idempotency_key,job_kind,trigger_kind,state,worker_id,request_json,progress_json,created_at) VALUES(?,?,'acquisition','scheduled','queued',?,?,?,?)",params![job_id,key,worker_id,request,serde_json::json!({"completed":0,"total":sources.len()}).to_string(),now])?;
        for s in sources {
            tx.execute("INSERT INTO fina_job_items(job_id,item_key,source_id,state,outcome_json) VALUES(?,?,?,'queued','{}')",params![job_id,s,s])?;
        }
        tx.execute("INSERT INTO fina_worker_schedule_state(worker_id,revision_hash,last_scheduled_for,updated_at) VALUES(?,?,?,?) ON CONFLICT(worker_id) DO UPDATE SET revision_hash=excluded.revision_hash,last_scheduled_for=excluded.last_scheduled_for,updated_at=excluded.updated_at",params![worker_id,revision,slot,now])?;
        tx.commit()?;
        self.fina_job(job_id)?
            .map(Some)
            .ok_or(StoreError::FinaJobNotFound)
    }
    pub fn claim_next_fina_job(
        &mut self,
        now: DateTime<Utc>,
    ) -> Result<Option<FinaJob>, StoreError> {
        let tx = self.connection.transaction()?;
        let id:Option<String>=tx.query_row("SELECT j.job_id FROM fina_jobs j WHERE COALESCE((SELECT h.state FROM fina_job_state_history h WHERE h.job_id=j.job_id ORDER BY h.sequence_no DESC LIMIT 1),j.state)='queued' AND j.job_kind='acquisition' ORDER BY j.created_at,j.job_id LIMIT 1",[],|r|r.get(0)).optional()?;
        let Some(id) = id else { return Ok(None) };
        let seq: i32 = tx.query_row(
            "SELECT COALESCE(MAX(sequence_no),0)+1 FROM fina_job_state_history WHERE job_id=?",
            params![id],
            |r| r.get(0),
        )?;
        let progress: String = tx.query_row(
            "SELECT progress_json FROM fina_jobs WHERE job_id=?",
            params![id],
            |r| r.get(0),
        )?;
        tx.execute("INSERT INTO fina_job_state_history(job_id,sequence_no,state,progress_json,started_at,created_at) VALUES(?,?,'running',?,?,?)",params![id,seq,progress,now,now])?;
        tx.commit()?;
        self.fina_job(&id)?
            .map(Some)
            .ok_or(StoreError::FinaJobNotFound)
    }
    pub fn start_fina_job_item(
        &mut self,
        job: &str,
        item: &str,
        now: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        if self
            .fina_job(job)?
            .ok_or(StoreError::FinaJobNotFound)?
            .state
            != "running"
        {
            return Err(StoreError::FinaJobTransitionConflict);
        }
        if self.connection.execute("UPDATE fina_job_items SET state='running',started_at=? WHERE job_id=? AND item_key=? AND state='queued'",params![now,job,item])?!=1{return Err(StoreError::InvalidFinaJobItem)}
        Ok(())
    }
    #[allow(clippy::too_many_arguments)]
    pub fn complete_fina_job_item(
        &mut self,
        job: &str,
        item: &str,
        state: &str,
        outcome: &Value,
        event_id: Option<&str>,
        error: Option<&str>,
        message: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<(), StoreError> {
        if !matches!(state, "succeeded" | "no_items" | "failed") {
            return Err(StoreError::InvalidFinaJobItem);
        }
        let stored = if state == "no_items" {
            "succeeded"
        } else {
            state
        };
        if self.connection.execute("UPDATE fina_job_items SET state=?,outcome_json=?,event_id=?,error_code=?,safe_error_message=?,completed_at=? WHERE job_id=? AND item_key=? AND state='running'",params![stored,outcome.to_string(),event_id,error,message,now,job,item])?!=1{return Err(StoreError::InvalidFinaJobItem)}
        Ok(())
    }
    pub fn finish_fina_job(
        &mut self,
        job: &str,
        state: &str,
        result: &Value,
        error: Option<&str>,
        message: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<FinaJob, StoreError> {
        if !matches!(state, "succeeded" | "partial" | "failed") {
            return Err(StoreError::FinaJobTransitionConflict);
        }
        let old = self.fina_job(job)?.ok_or(StoreError::FinaJobNotFound)?;
        if old.state != "running"
            || old
                .items
                .iter()
                .any(|i| !matches!(i.state.as_str(), "succeeded" | "failed" | "skipped"))
        {
            return Err(StoreError::FinaJobTransitionConflict);
        }
        let seq: i32 = self.connection.query_row(
            "SELECT COALESCE(MAX(sequence_no),0)+1 FROM fina_job_state_history WHERE job_id=?",
            params![job],
            |r| r.get(0),
        )?;
        let progress =
            serde_json::json!({"completed":old.items.len(),"total":old.items.len()}).to_string();
        self.connection.execute("INSERT INTO fina_job_state_history(job_id,sequence_no,state,progress_json,result_json,error_code,safe_error_message,started_at,completed_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",params![job,seq,state,progress,result.to_string(),error,message,old.started_at,now,now])?;
        self.fina_job(job)?.ok_or(StoreError::FinaJobNotFound)
    }
}

#[allow(dead_code)]
fn _row_ref<'a>(_tx: &'a Transaction<'_>) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{FinaWorkerDraft, FinaWorkerSource};
    use tempfile::tempdir;
    #[test]
    fn feature_sets_and_rd_experiments_are_versioned_and_simulation_only() {
        let dir = tempdir().unwrap();
        let mut store = Store::open(dir.path().join("rd.duckdb")).unwrap();
        let now: DateTime<Utc> = "2026-12-03T00:00:00Z".parse().unwrap();
        store.connection.execute("INSERT INTO nip_sources(source_id,source_type,source_kind,display_name,locator,rights_status,rights_statement,state,created_at,updated_at) VALUES('rd-source','other','other','fixture','https://fixture.invalid','approved','local fixture','active',?,?)",params![now,now]).unwrap();
        store.connection.execute("INSERT INTO fina_site_profiles(source_id,site_kind,profile_schema_version,profile_json,revision_hash,enabled,created_at,updated_at) VALUES('rd-source','rss',1,'{}','rev-1',TRUE,?,?)",params![now,now]).unwrap();
        store
            .save_fina_worker(
                &FinaWorkerDraft {
                    worker_id: "rd-worker".into(),
                    display_name: "R&D fixture".into(),
                    enabled: true,
                    schedule_kind: "manual".into(),
                    schedule_json: "{}".into(),
                    worker_config_json: "{}".into(),
                    sources: vec![FinaWorkerSource {
                        source_id: "rd-source".into(),
                        ordinal: 0,
                        enabled: true,
                        overrides_json: "{}".into(),
                    }],
                },
                None,
                "worker-create",
                now,
            )
            .unwrap();
        let keys = FAMILIES.iter().map(|k| k.to_string()).collect::<Vec<_>>();
        let set = store
            .save_fina_feature_set(
                &FinaFeatureSetDraft {
                    feature_set_id: "rd-set".into(),
                    display_name: "Eight families".into(),
                    description: None,
                    feature_keys: keys.clone(),
                    expected_revision: None,
                },
                now,
            )
            .unwrap();
        assert_eq!(set.feature_keys.len(), 8);
        let mut changed = FinaFeatureSetDraft {
            feature_set_id: "rd-set".into(),
            display_name: "Eight families v2".into(),
            description: None,
            feature_keys: keys.clone(),
            expected_revision: Some(set.revision_hash.clone()),
        };
        let revised = store
            .save_fina_feature_set(&changed, now + chrono::Duration::seconds(1))
            .unwrap();
        assert_eq!(revised.version, 2);
        changed.expected_revision = Some(set.revision_hash);
        assert!(matches!(
            store.save_fina_feature_set(&changed, now),
            Err(StoreError::FinaWorkerRevisionConflict)
        ));
        let variants = [
            ("base", "baseline", None),
            ("ablate", "ablation", Some("sentiment")),
            ("control", "control", None),
            ("treat", "treatment", None),
        ]
        .into_iter()
        .map(|(id, kind, group)| FinaResearchVariantDraft {
            variant_id: id.into(),
            variant_key: id.into(),
            variant_kind: kind.into(),
            feature_group: group.map(str::to_owned),
            config: serde_json::json!({}),
        })
        .collect();
        let exp = store
            .create_fina_research_experiment(
                &FinaResearchExperimentDraft {
                    experiment_id: "rd-exp".into(),
                    display_name: "simulation".into(),
                    worker_id: "rd-worker".into(),
                    feature_set_id: "rd-set".into(),
                    feature_set_version: 2,
                    execution_mode: "simulation".into(),
                    variants,
                },
                now,
            )
            .unwrap();
        assert_eq!(exp.state, "draft");
        let complete = store
            .run_fina_research_simulation("rd-exp", now + chrono::Duration::seconds(2))
            .unwrap();
        assert_eq!(complete.state, "completed");
        assert!(complete
            .variants
            .iter()
            .all(|v| v.state == "completed"
                && v.metrics.as_ref().unwrap()["simulation_only"] == true));
        assert!(store
            .delete_fina_feature_set("rd-set", &revised.revision_hash)
            .is_err());
    }
}
