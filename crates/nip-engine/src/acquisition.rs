//! NIP-owned acquisition initialization and worker supervision.
//!
//! The scraper is invoked as a subordinate process instead of a Rust crate:
//! its optional MCP dependency pins an incompatible `rmcp` version in the root
//! workspace. NIP owns the child lifecycle, while the worker remains the
//! executor of acquisition mechanics. Legacy scraper write tools are not
//! called here; a future typed acquisition request must be validated and
//! committed by NIP before that surface is enabled.

use nip_domain::{NarrativeSource, SourceKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Mutex,
    },
    thread,
    time::Duration,
};

/// The acquisition sources configured in the shared lake, as observed by NIP.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcquisitionSiteProfile {
    pub site_id: String,
    pub display_name: String,
    pub kind: String,
    pub enabled: bool,
    pub poll_interval_min: u32,
    pub feed_url: Option<String>,
    pub source_seed_status: String,
    pub schedule_seed_status: String,
    pub credential_status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcquisitionInventory {
    pub sites: Vec<AcquisitionSiteProfile>,
    pub podcast_feed_urls: Vec<String>,
    pub site_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AcquisitionSourceBinding {
    pub worker_site_id: String,
    pub worker_kind: String,
    pub worker_locator: Option<String>,
    pub source_id: Option<String>,
    pub state: String,
    pub match_basis: Option<String>,
    pub detail: String,
    pub explicit: bool,
    pub reviewed_by: Option<String>,
    pub review_note: Option<String>,
}

/// Resolve worker profiles against NIP sources without creating sources or
/// treating a worker site ID as canonical identity. Only an exact locator plus
/// compatible source kind is sufficient for an automatic read-only binding.
pub fn resolve_source_bindings(
    sites: &[AcquisitionSiteProfile],
    sources: &[NarrativeSource],
) -> Vec<AcquisitionSourceBinding> {
    let mut bindings = sites
        .iter()
        .map(|site| {
            if !site.enabled || site.kind != "podcast" {
                return AcquisitionSourceBinding {
                    worker_site_id: site.site_id.clone(),
                    worker_kind: site.kind.clone(),
                    worker_locator: site.feed_url.clone(),
                    source_id: None,
                    state: "unresolved".to_owned(),
                    match_basis: None,
                    detail: if site.enabled {
                        "only podcast worker profiles can bind to NIP podcast sources".to_owned()
                    } else {
                        "worker profile is disabled; it cannot authorize acquisition".to_owned()
                    },
                    explicit: false,
                    reviewed_by: None,
                    review_note: None,
                };
            }
            let candidates = site
                .feed_url
                .as_deref()
                .map(canonical_locator)
                .map(|locator| {
                    sources
                        .iter()
                        .filter(|source| {
                            source.kind == SourceKind::Podcast
                                && source.state == nip_domain::SourceState::Active
                                && source.rights_status == "approved"
                                && source
                                    .locator
                                    .as_deref()
                                    .map(canonical_locator)
                                    .is_some_and(|candidate| candidate == locator)
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let (source_id, state, match_basis, detail) = match candidates.as_slice() {
                [source] => (
                    Some(source.source_id.as_str().to_owned()),
                    "bound".to_owned(),
                    Some("exact_feed_url_and_source_kind".to_owned()),
                    "worker profile matches one NIP podcast source by exact feed URL".to_owned(),
                ),
                [] if site.feed_url.is_some() => (
                    None,
                    "unresolved".to_owned(),
                    None,
                    "no active, rights-approved NIP podcast source matches the worker feed URL; no source was created".to_owned(),
                ),
                [] => (
                    None,
                    "unresolved".to_owned(),
                    None,
                    "worker profile has no canonical locator; no source was created".to_owned(),
                ),
                _ => (
                    None,
                    "ambiguous".to_owned(),
                    None,
                    "multiple NIP sources match the worker feed URL".to_owned(),
                ),
            };
            AcquisitionSourceBinding {
                worker_site_id: site.site_id.clone(),
                worker_kind: site.kind.clone(),
                worker_locator: site.feed_url.clone(),
                source_id,
                state,
                match_basis,
                detail,
                explicit: false,
                reviewed_by: None,
                review_note: None,
            }
        })
        .collect::<Vec<_>>();
    let mut profile_counts = HashMap::<String, usize>::new();
    for binding in &bindings {
        if binding.state == "bound" {
            if let Some(source_id) = binding.source_id.as_ref() {
                *profile_counts.entry(source_id.clone()).or_default() += 1;
            }
        }
    }
    for binding in &mut bindings {
        let duplicate_profiles = binding.state == "bound"
            && binding
                .source_id
                .as_ref()
                .and_then(|source_id| profile_counts.get(source_id))
                .is_some_and(|count| *count > 1);
        if duplicate_profiles {
            binding.source_id = None;
            binding.state = "ambiguous".to_owned();
            binding.match_basis = Some("multiple_enabled_profiles_match_source".to_owned());
            binding.detail =
                "multiple enabled podcast profiles match this NIP source feed URL".to_owned();
        }
    }
    bindings
}

pub(crate) fn canonical_locator(value: &str) -> String {
    value.trim().trim_end_matches('/').to_ascii_lowercase()
}

#[derive(Debug, Deserialize)]
struct InitResponse {
    site_inventory: Vec<SiteInventoryEntry>,
}

#[derive(Debug, Deserialize)]
struct SiteInventoryEntry {
    site_id: String,
    display_name: String,
    kind: String,
    enabled: bool,
    poll_interval_min: u32,
    feed_url: Option<String>,
    source_seed_status: String,
    schedule_seed_status: String,
    credential_status: String,
}

/// Initialize the existing acquisition layout through its CLI and return its
/// configured source inventory. NIP supplies the lake path explicitly.
pub fn initialize_storage(lake_dir: &Path) -> Result<AcquisitionInventory, String> {
    let binary = std::env::var_os("FINA_SCRAPER_BIN")
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| {
            "FINA_SCRAPER_BIN was not provided to nip-engine; build/resolve the acquisition worker first".to_owned()
        })?;
    initialize_storage_with_binary(&binary, lake_dir)
}

fn initialize_storage_with_binary(
    binary: &Path,
    lake_dir: &Path,
) -> Result<AcquisitionInventory, String> {
    let output = Command::new(binary)
        .arg("init")
        .env_clear()
        .env("NIP_LAKE_DIR", lake_dir)
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .output()
        .map_err(|error| format!("could not launch acquisition initializer: {error}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "acquisition initializer exited with {}: {}",
            output.status,
            stderr.trim()
        ));
    }

    let response: InitResponse = serde_json::from_slice(&output.stdout).map_err(|error| {
        format!(
            "acquisition initializer returned invalid inventory JSON: {error}; stderr: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )
    })?;
    let mut inventory = AcquisitionInventory {
        sites: Vec::with_capacity(response.site_inventory.len()),
        podcast_feed_urls: Vec::new(),
        site_ids: Vec::with_capacity(response.site_inventory.len()),
    };
    for site in response.site_inventory {
        if site.site_id.trim().is_empty()
            || site.site_id.trim() != site.site_id
            || site.site_id.chars().any(char::is_control)
        {
            return Err("acquisition initializer returned an invalid site ID".to_owned());
        }
        if site.kind == "podcast" {
            if let Some(feed_url) = site.feed_url.as_ref() {
                inventory.podcast_feed_urls.push(feed_url.clone());
            }
        }
        inventory.sites.push(AcquisitionSiteProfile {
            site_id: site.site_id.clone(),
            display_name: site.display_name,
            kind: site.kind,
            enabled: site.enabled,
            poll_interval_min: site.poll_interval_min,
            feed_url: site.feed_url,
            source_seed_status: site.source_seed_status,
            schedule_seed_status: site.schedule_seed_status,
            credential_status: site.credential_status,
        });
        inventory.site_ids.push(site.site_id);
    }
    Ok(inventory)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub struct AcquisitionWorkerStatus {
    pub state: String,
    pub pid: Option<u32>,
    pub exit_code: Option<i32>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerAcquisitionRequest {
    pub contract_version: u32,
    pub job_id: String,
    pub source_id: String,
    pub worker_site_id: String,
    pub as_of: String,
    pub since: Option<String>,
    pub max_items: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerAcquisitionResult {
    pub protocol: String,
    pub job_id: String,
    pub source_id: String,
    pub worker_site_id: String,
    pub status: String,
    pub worker_run_id: Option<String>,
    pub producer: WorkerAcquisitionProducer,
    pub started_at: String,
    pub completed_at: String,
    pub batches: Vec<Value>,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerAcquisitionProducer {
    pub name: String,
    pub version: String,
}

#[derive(Debug)]
enum WorkerState {
    Ready,
    Exited { code: Option<i32>, detail: String },
    Stopped,
}

/// NIP-owned lifecycle for one long-running `fina-scraper mcp --transport
/// stdio` child. This type deliberately exposes no generic worker tool-call
/// method: legacy scraper acquisition writes remain outside the product API.
pub struct AcquisitionSupervisor {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    messages: Mutex<mpsc::Receiver<Result<Value, String>>>,
    rpc_gate: Mutex<()>,
    next_rpc_id: AtomicU64,
    state: Mutex<WorkerState>,
    pid: u32,
    nip_acquire_available: bool,
}

impl AcquisitionSupervisor {
    /// Start the worker, complete the MCP handshake, and retain the child for
    /// the lifetime of the NIP service.
    pub fn start(binary: &Path, lake_dir: &Path) -> Result<Self, String> {
        let mut command = Command::new(binary);
        command
            .args(["mcp", "--transport", "stdio"])
            .env_clear()
            .env("NIP_LAKE_DIR", lake_dir)
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        if let Some(home) = std::env::var_os("HOME") {
            command.env("HOME", home);
        }
        let mut child = command
            .spawn()
            .map_err(|error| format!("could not start acquisition worker: {error}"))?;
        let pid = child.id();
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "acquisition worker stdin unavailable".to_owned())
            .map_err(|error| {
                let _ = child.kill();
                let _ = child.wait();
                error
            })?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "acquisition worker stdout unavailable".to_owned())
            .map_err(|error| {
                let _ = child.kill();
                let _ = child.wait();
                error
            })?;
        let (messages_tx, messages_rx) = mpsc::channel::<Result<Value, String>>();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                match read_bounded_line(&mut reader, 8 * 1024 * 1024) {
                    Ok(Some(line)) if !line.trim().is_empty() => {
                        match serde_json::from_str::<Value>(&line) {
                            Ok(message) => {
                                if messages_tx.send(Ok(message)).is_err() {
                                    return;
                                }
                            }
                            Err(error) => {
                                let _ = messages_tx.send(Err(format!(
                                    "acquisition worker emitted invalid MCP JSON: {error}"
                                )));
                                return;
                            }
                        }
                    }
                    Ok(Some(_)) => {}
                    Ok(None) => {
                        let _ =
                            messages_tx.send(Err("acquisition worker stdout closed".to_owned()));
                        return;
                    }
                    Err(error) => {
                        let _ = messages_tx
                            .send(Err(format!("acquisition worker stdout failed: {error}")));
                        return;
                    }
                }
            }
        });

        let initialize = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "nip-engine", "version": env!("CARGO_PKG_VERSION")}
            }
        });
        if let Err(error) = write_message(&mut stdin, &initialize) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        let response = receive_rpc_response(&messages_rx, 1, Duration::from_secs(20))
            .map_err(|error| format!("acquisition worker did not become ready: {error}"))?;
        if response.get("error").is_some() || response.get("result").is_none() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("acquisition worker initialize failed: {response}"));
        }
        let protocol_version = response
            .pointer("/result/protocolVersion")
            .and_then(Value::as_str)
            .ok_or_else(|| "acquisition worker omitted the negotiated MCP protocol".to_owned())?;
        if !supported_mcp_protocol(protocol_version) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "acquisition worker negotiated unsupported MCP protocol {protocol_version}"
            ));
        }
        if let Err(error) = write_message(
            &mut stdin,
            &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        ) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        if let Err(error) = write_message(
            &mut stdin,
            &json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}),
        ) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
        let tools_response = receive_rpc_response(&messages_rx, 2, Duration::from_secs(20))?;
        if tools_response.get("error").is_some() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "acquisition worker tools/list failed: {tools_response}"
            ));
        }
        let has_nip_acquire = tools_response
            .pointer("/result/tools")
            .and_then(Value::as_array)
            .is_some_and(|tools| {
                tools.iter().any(|tool| {
                    tool.get("name").and_then(Value::as_str) == Some("nip_acquire")
                        && tool
                            .get("description")
                            .and_then(Value::as_str)
                            .is_some_and(|description| description.contains("nip-acquire-v1"))
                })
            });
        if !has_nip_acquire {
            let _ = child.kill();
            let _ = child.wait();
            return Err("acquisition worker lacks nip-acquire-v1 capability".to_owned());
        }

        Ok(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            messages: Mutex::new(messages_rx),
            rpc_gate: Mutex::new(()),
            next_rpc_id: AtomicU64::new(3),
            state: Mutex::new(WorkerState::Ready),
            pid,
            nip_acquire_available: true,
        })
    }

    /// Invoke only the fixed nip_acquire capability. The session permits one
    /// in-flight request; callers cannot provide a tool name or raw MCP params.
    pub fn acquire_for_nip(
        &self,
        request: &WorkerAcquisitionRequest,
    ) -> Result<WorkerAcquisitionResult, String> {
        if !self.nip_acquire_available {
            return Err("worker_capability_unavailable: nip-acquire-v1 is not advertised".into());
        }
        if self.status().state != "ready" {
            return Err("worker_unavailable: acquisition worker is not ready".into());
        }
        let _single_flight = self
            .rpc_gate
            .lock()
            .map_err(|_| "worker RPC gate was poisoned".to_owned())?;
        let request_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
        let message = json!({
            "jsonrpc": "2.0",
            "id": request_id,
            "method": "tools/call",
            "params": {
                "name": "nip_acquire",
                "arguments": request,
            }
        });
        {
            let mut stdin = self
                .stdin
                .lock()
                .map_err(|_| "worker stdin lock was poisoned".to_owned())?;
            let stdin = stdin
                .as_mut()
                .ok_or_else(|| "worker stdin is closed".to_owned())?;
            write_message(stdin, &message)?;
        }
        let response = {
            let messages = self
                .messages
                .lock()
                .map_err(|_| "worker response channel was poisoned".to_owned())?;
            match receive_rpc_response(&messages, request_id, Duration::from_secs(180)) {
                Ok(response) => response,
                Err(error) if error.contains("timed out") => {
                    self.invalidate_after_uncertain_result();
                    return Err(format!("worker_timeout_indeterminate: {error}"));
                }
                Err(error) => return Err(format!("worker_rpc_failed: {error}")),
            }
        };
        let response_size = serde_json::to_vec(&response)
            .map_err(|error| format!("worker returned unserializable response: {error}"))?
            .len();
        if response_size > 8 * 1024 * 1024 {
            self.invalidate_after_uncertain_result();
            return Err("worker_response_too_large: response exceeded 8 MiB".into());
        }
        if response.get("error").is_some() {
            return Err(format!(
                "worker_tool_error: {}",
                safe_json_summary(&response)
            ));
        }
        let result = response
            .get("result")
            .ok_or_else(|| "worker response omitted JSON-RPC result".to_owned())?;
        if result.get("isError").and_then(Value::as_bool) == Some(true) {
            return Err(format!("worker_tool_error: {}", safe_json_summary(result)));
        }
        let structured = result
            .get("structuredContent")
            .cloned()
            .ok_or_else(|| "worker tool result omitted structuredContent".to_owned())?;
        let structured_size = serde_json::to_vec(&structured)
            .map_err(|error| error.to_string())?
            .len();
        if structured_size > 8 * 1024 * 1024 {
            self.invalidate_after_uncertain_result();
            return Err("worker_response_too_large: structured result exceeded 8 MiB".into());
        }
        let output: WorkerAcquisitionResult = serde_json::from_value(structured)
            .map_err(|error| format!("worker_contract_invalid: {error}"))?;
        if output.protocol != "nip-acquire-v1"
            || output.job_id != request.job_id
            || output.source_id != request.source_id
            || output.worker_site_id != request.worker_site_id
        {
            return Err("worker_contract_invalid: response identity or protocol mismatch".into());
        }
        if !matches!(
            output.status.as_str(),
            "succeeded" | "no_items" | "partial" | "failed"
        ) {
            return Err("worker_contract_invalid: unsupported outcome status".into());
        }
        if output.batches.len() > request.max_items as usize {
            return Err("worker_contract_invalid: response exceeded requested item limit".into());
        }
        if output.diagnostics.len() > 20
            || output.diagnostics.iter().any(|diagnostic| {
                diagnostic.len() > 512 || diagnostic.chars().any(char::is_control)
            })
        {
            return Err("worker_contract_invalid: diagnostics exceeded contract bounds".into());
        }
        let started = chrono::DateTime::parse_from_rfc3339(&output.started_at)
            .map_err(|_| "worker_contract_invalid: malformed started_at".to_owned())?;
        let completed = chrono::DateTime::parse_from_rfc3339(&output.completed_at)
            .map_err(|_| "worker_contract_invalid: malformed completed_at".to_owned())?;
        if completed < started {
            return Err("worker_contract_invalid: completed_at precedes started_at".into());
        }
        if output.producer.name.trim().is_empty() || output.producer.version.trim().is_empty() {
            return Err("worker_contract_invalid: producer metadata is missing".into());
        }
        if output.status == "no_items" && !output.batches.is_empty()
            || output.status == "succeeded" && output.batches.is_empty()
        {
            return Err("worker_contract_invalid: status does not match batch count".into());
        }
        Ok(output)
    }

    fn invalidate_after_uncertain_result(&self) {
        if let Ok(mut state) = self.state.lock() {
            *state = WorkerState::Exited {
                code: None,
                detail: "worker RPC outcome is uncertain; process was invalidated".to_owned(),
            };
        }
        if let Ok(mut stdin) = self.stdin.lock() {
            stdin.take();
        }
        if let Ok(mut child) = self.child.lock() {
            if let Some(mut child) = child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    /// Return lifecycle state and reap an early exit if one occurred.
    pub fn status(&self) -> AcquisitionWorkerStatus {
        let mut state = self.state.lock().expect("acquisition state lock poisoned");
        if matches!(*state, WorkerState::Ready) {
            if let Ok(mut child) = self.child.lock() {
                if let Some(child) = child.as_mut() {
                    if let Ok(Some(exit)) = child.try_wait() {
                        *state = WorkerState::Exited {
                            code: exit.code(),
                            detail: if let Some(signal) = exit.signal_name() {
                                format!("worker exited by {signal}")
                            } else {
                                "worker exited unexpectedly".to_owned()
                            },
                        };
                    }
                }
            }
        }
        let (state_name, exit_code, detail) = match &*state {
            WorkerState::Ready => ("ready", None, None),
            WorkerState::Exited { code, detail } => ("exited", *code, Some(detail.clone())),
            WorkerState::Stopped => ("stopped", None, None),
        };
        AcquisitionWorkerStatus {
            state: state_name.to_owned(),
            pid: (state_name == "ready").then_some(self.pid),
            exit_code,
            detail,
        }
    }

    /// Stop the worker and wait for it. Safe to call more than once.
    pub fn stop(&self) {
        if let Ok(mut state) = self.state.lock() {
            if matches!(*state, WorkerState::Stopped) {
                return;
            }
            *state = WorkerState::Stopped;
        }
        if let Ok(mut stdin) = self.stdin.lock() {
            stdin.take();
        }
        if let Ok(mut child) = self.child.lock() {
            if let Some(mut child) = child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for AcquisitionSupervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

fn write_message(stdin: &mut ChildStdin, message: &Value) -> Result<(), String> {
    writeln!(stdin, "{message}")
        .and_then(|_| stdin.flush())
        .map_err(|error| format!("could not write to acquisition worker: {error}"))
}

fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> std::io::Result<Option<String>> {
    use std::io::{Error, ErrorKind};
    let mut bytes = Vec::new();
    let mut too_large = false;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if bytes.is_empty() && !too_large {
                return Ok(None);
            }
            if too_large {
                return Err(Error::new(
                    ErrorKind::InvalidData,
                    "JSON-RPC frame exceeds limit",
                ));
            }
            return String::from_utf8(bytes)
                .map(Some)
                .map_err(|error| Error::new(ErrorKind::InvalidData, error));
        }
        let line_end = available.iter().position(|byte| *byte == b'\n');
        let count = line_end.unwrap_or(available.len());
        if bytes.len().saturating_add(count) > max_bytes {
            too_large = true;
        } else if !too_large {
            bytes.extend_from_slice(&available[..count]);
        }
        let consumed = line_end.map_or(count, |end| end + 1);
        reader.consume(consumed);
        if line_end.is_some() {
            if too_large {
                return Err(Error::new(
                    ErrorKind::InvalidData,
                    "JSON-RPC frame exceeds limit",
                ));
            }
            return String::from_utf8(bytes)
                .map(Some)
                .map_err(|error| Error::new(ErrorKind::InvalidData, error));
        }
    }
}

fn receive_rpc_response(
    receiver: &mpsc::Receiver<Result<Value, String>>,
    expected_id: u64,
    timeout: Duration,
) -> Result<Value, String> {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        if remaining.is_zero() {
            return Err("JSON-RPC request timed out".to_owned());
        }
        let message = receiver
            .recv_timeout(remaining)
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => "JSON-RPC request timed out".to_owned(),
                mpsc::RecvTimeoutError::Disconnected => "worker response channel closed".to_owned(),
            })??;
        if message.get("id").is_none() {
            // MCP notifications are independent of the single request slot.
            continue;
        }
        if message.get("id").and_then(Value::as_u64) != Some(expected_id) {
            return Err("worker returned a response with an unexpected JSON-RPC ID".to_owned());
        }
        if message.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return Err("worker response omitted JSON-RPC 2.0 marker".to_owned());
        }
        return Ok(message);
    }
}

fn supported_mcp_protocol(value: &str) -> bool {
    matches!(
        value,
        "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25"
    )
}

fn safe_json_summary(_value: &Value) -> &'static str {
    "worker reported a tool error; details are withheld"
}

#[cfg(unix)]
trait ExitSignalName {
    fn signal_name(&self) -> Option<&'static str>;
}

#[cfg(unix)]
impl ExitSignalName for std::process::ExitStatus {
    fn signal_name(&self) -> Option<&'static str> {
        use std::os::unix::process::ExitStatusExt;
        self.signal().map(|signal| match signal {
            2 => "SIGINT",
            9 => "SIGKILL",
            15 => "SIGTERM",
            _ => "signal",
        })
    }
}

#[cfg(not(unix))]
trait ExitSignalName {
    fn signal_name(&self) -> Option<&'static str> {
        None
    }
}

#[cfg(not(unix))]
impl ExitSignalName for std::process::ExitStatus {}

#[cfg(all(test, unix))]
mod tests {
    use super::{
        initialize_storage_with_binary, resolve_source_bindings, AcquisitionInventory,
        AcquisitionSiteProfile, AcquisitionSupervisor,
    };
    use chrono::Utc;
    use nip_domain::{NarrativeSource, SourceId, SourceKind, SourceState};
    use std::{fs, os::unix::fs::PermissionsExt, thread, time::Duration};
    use tempfile::tempdir;

    fn executable(root: &std::path::Path, body: &str) -> std::path::PathBuf {
        let path = root.join("fina-scraper-fixture");
        fs::write(&path, body).unwrap();
        let mut permissions = fs::metadata(&path).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&path, permissions).unwrap();
        path
    }

    #[test]
    fn subprocess_inventory_is_typed_and_only_podcast_feeds_are_collected() {
        let temp = tempdir().unwrap();
        let binary = executable(
            temp.path(),
            "#!/bin/sh\n[ \"$1\" = \"init\" ] || exit 2\n[ -n \"$NIP_LAKE_DIR\" ] || exit 3\nprintf '%s\\n' '{\"site_inventory\":[{\"site_id\":\"podcast-main\",\"display_name\":\"Podcast\",\"kind\":\"podcast\",\"enabled\":true,\"poll_interval_min\":360,\"feed_url\":\"https://example.test/feed.xml\",\"source_seed_status\":\"already_present\",\"schedule_seed_status\":\"already_present\",\"credential_status\":\"not_required\"},{\"site_id\":\"news-main\",\"display_name\":\"News\",\"kind\":\"website\",\"enabled\":true,\"poll_interval_min\":60,\"feed_url\":null,\"source_seed_status\":\"already_present\",\"schedule_seed_status\":\"already_present\",\"credential_status\":\"not_required\"}]}'\n",
        );
        let inventory = initialize_storage_with_binary(&binary, temp.path()).unwrap();
        assert_eq!(
            inventory,
            AcquisitionInventory {
                sites: vec![
                    AcquisitionSiteProfile {
                        site_id: "podcast-main".to_owned(),
                        display_name: "Podcast".to_owned(),
                        kind: "podcast".to_owned(),
                        enabled: true,
                        poll_interval_min: 360,
                        feed_url: Some("https://example.test/feed.xml".to_owned()),
                        source_seed_status: "already_present".to_owned(),
                        schedule_seed_status: "already_present".to_owned(),
                        credential_status: "not_required".to_owned(),
                    },
                    AcquisitionSiteProfile {
                        site_id: "news-main".to_owned(),
                        display_name: "News".to_owned(),
                        kind: "website".to_owned(),
                        enabled: true,
                        poll_interval_min: 60,
                        feed_url: None,
                        source_seed_status: "already_present".to_owned(),
                        schedule_seed_status: "already_present".to_owned(),
                        credential_status: "not_required".to_owned(),
                    },
                ],
                podcast_feed_urls: vec!["https://example.test/feed.xml".to_owned()],
                site_ids: vec!["podcast-main".to_owned(), "news-main".to_owned()],
            }
        );
    }

    #[test]
    fn source_binding_requires_exact_feed_evidence_and_never_creates_sources() {
        let site = AcquisitionSiteProfile {
            site_id: "podcast-main".to_owned(),
            display_name: "Podcast".to_owned(),
            kind: "podcast".to_owned(),
            enabled: true,
            poll_interval_min: 360,
            feed_url: Some("https://example.test/feed.xml".to_owned()),
            source_seed_status: "already_present".to_owned(),
            schedule_seed_status: "already_present".to_owned(),
            credential_status: "not_required".to_owned(),
        };
        let source = NarrativeSource {
            source_id: SourceId::new("nip-podcast").unwrap(),
            kind: SourceKind::Podcast,
            display_name: "Podcast".to_owned(),
            locator: Some("https://example.test/feed.xml/".to_owned()),
            rights_status: "approved".to_owned(),
            rights_statement: Some("fixture rights".to_owned()),
            topics: Vec::new(),
            state: SourceState::Active,
            poll_interval_minutes: 360,
            per_scan_limit: 3,
            notes: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
            event_count: 0,
            episode_count: 0,
        };
        let bindings = resolve_source_bindings(&[site], &[source]);
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[0].state, "bound");
        assert_eq!(bindings[0].source_id.as_deref(), Some("nip-podcast"));

        let unresolved = resolve_source_bindings(
            &[AcquisitionSiteProfile {
                site_id: "news-main".to_owned(),
                display_name: "News".to_owned(),
                kind: "website".to_owned(),
                enabled: true,
                poll_interval_min: 60,
                feed_url: None,
                source_seed_status: "already_present".to_owned(),
                schedule_seed_status: "already_present".to_owned(),
                credential_status: "not_required".to_owned(),
            }],
            &[],
        );
        assert_eq!(unresolved[0].state, "unresolved");
        assert!(unresolved[0].source_id.is_none());
    }

    #[test]
    fn source_binding_rejects_multiple_profiles_matching_the_same_source() {
        let profiles = ["profile-a", "profile-b"].map(|site_id| AcquisitionSiteProfile {
            site_id: site_id.to_owned(),
            display_name: site_id.to_owned(),
            kind: "podcast".to_owned(),
            enabled: true,
            poll_interval_min: 60,
            feed_url: Some("https://example.test/feed.xml".to_owned()),
            source_seed_status: "observed".to_owned(),
            schedule_seed_status: "observed".to_owned(),
            credential_status: "not_required".to_owned(),
        });
        let source = NarrativeSource {
            source_id: SourceId::new("source-a").unwrap(),
            kind: SourceKind::Podcast,
            display_name: "Podcast".to_owned(),
            locator: Some("https://example.test/feed.xml".to_owned()),
            rights_status: "approved".to_owned(),
            rights_statement: Some("fixture rights".to_owned()),
            topics: Vec::new(),
            state: SourceState::Active,
            poll_interval_minutes: 60,
            per_scan_limit: 3,
            notes: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
            event_count: 0,
            episode_count: 0,
        };

        let matches = resolve_source_bindings(&profiles, &[source]);
        assert_eq!(matches.len(), 2);
        assert!(matches.iter().all(|binding| binding.state == "ambiguous"));
        assert!(matches.iter().all(|binding| binding.source_id.is_none()));
    }

    #[test]
    fn worker_startup_shutdown_and_safe_reuse_are_typed() {
        let temp = tempdir().unwrap();
        let binary = executable(
            temp.path(),
            "#!/bin/sh\nif [ \"$1\" = \"mcp\" ]; then while IFS= read -r line; do case \"$line\" in *'\"id\":1'*) printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-11-25\",\"serverInfo\":{\"name\":\"fixture\"}}}' ;; *'\"id\":2'*) printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"nip_acquire\",\"description\":\"nip-acquire-v1 fixture\"}]}}' ;; esac; done; else exit 2; fi\n",
        );
        let worker = AcquisitionSupervisor::start(&binary, temp.path()).unwrap();
        assert_eq!(worker.status().state, "ready");
        worker.stop();
        assert_eq!(worker.status().state, "stopped");
        let worker_again = AcquisitionSupervisor::start(&binary, temp.path()).unwrap();
        assert_eq!(worker_again.status().state, "ready");
    }

    #[test]
    fn worker_early_exit_is_reported() {
        let temp = tempdir().unwrap();
        let binary = executable(
            temp.path(),
            "#!/bin/sh\nif [ \"$1\" = \"mcp\" ]; then read line; printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-11-25\"}}'; read line; read line; printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"nip_acquire\",\"description\":\"nip-acquire-v1 fixture\"}]}}'; exit 7; else exit 2; fi\n",
        );
        let worker = AcquisitionSupervisor::start(&binary, temp.path()).unwrap();
        thread::sleep(Duration::from_millis(50));
        let status = worker.status();
        assert_eq!(status.state, "exited");
        assert_eq!(status.exit_code, Some(7));
    }
}
