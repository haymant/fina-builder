//! Host-owned bridge to the checked-in Comfy sidecar's Qwen3-TTS CLI.
//!
//! The webview never contacts ComfyUI and never supplies an executable, server
//! URL, or output path. All configuration comes from the trusted host process
//! and the same dotenv files used by the NIP engine.

use std::{
    io::Read,
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use url::Url;

const MODEL_ID: &str = "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice";
const WORKFLOW_ID: &str = "qwen3_tts_local";
const PROVIDER_ID: &str = "comfyui-qwen3-tts";
const SPEAKER_ID: &str = "Ryan";
const LANGUAGE: &str = "English";
const PRECISION: &str = "fp32";
const MAX_SCRIPT_CHARS: usize = 12_000;
const MAX_AUDIO_BYTES: u64 = 250 * 1024 * 1024;
const TTS_TIMEOUT_SECONDS: u64 = 900;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfyTtsStatus {
    pub ready: bool,
    pub provider: &'static str,
    pub model: &'static str,
    pub voice_id: &'static str,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComfyTtsArtifact {
    pub relative_path: String,
    pub content_hash: String,
    pub source_text_hash: String,
    pub byte_size: u64,
    pub duration_ms: u64,
    pub sample_count: u64,
    pub sample_rate: u32,
    pub channels: u16,
    pub provider: &'static str,
    pub workflow_id: &'static str,
    pub model: &'static str,
    pub voice_id: &'static str,
    pub language: &'static str,
    pub precision: &'static str,
}

fn env_setting(app: &AppHandle, key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            crate::mcp_commands::engine_env(app)
                .into_iter()
                .find(|(name, value)| name == key && !value.trim().is_empty())
                .map(|(_, value)| value)
        })
}

fn workspace_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn resolve_comfy_script(app: &AppHandle) -> Result<PathBuf, String> {
    let workspace = workspace_dir();
    if let Some(value) = env_setting(app, "NIP_COMFY_RENDER") {
        let configured = PathBuf::from(value);
        let path = if configured.is_absolute() {
            configured
        } else {
            workspace.join(configured)
        };
        return path
            .is_file()
            .then_some(path)
            .ok_or_else(|| "Configured Comfy render.py was not found".to_owned());
    }
    if let Some(value) = env_setting(app, "NIP_COMFY_DIR") {
        let configured = PathBuf::from(value);
        let dir = if configured.is_absolute() {
            configured
        } else {
            workspace.join(configured)
        };
        let path = dir.join("scripts/render.py");
        return path
            .is_file()
            .then_some(path)
            .ok_or_else(|| "NIP_COMFY_DIR does not contain scripts/render.py".to_owned());
    }
    let path = workspace.join("modules/comfy/scripts/render.py");
    path.is_file()
        .then_some(path)
        .ok_or_else(|| "Comfy scripts/render.py was not found".to_owned())
}

fn comfy_endpoint(app: &AppHandle) -> Result<String, String> {
    let value = env_setting(app, "NIP_COMFYUI_URL")
        .ok_or_else(|| "NIP_COMFYUI_URL is not configured".to_owned())?;
    validate_loopback_endpoint(&value)?;
    Ok(value.trim_end_matches('/').to_owned())
}

fn validate_loopback_endpoint(value: &str) -> Result<(), String> {
    let parsed = Url::parse(value).map_err(|_| "NIP_COMFYUI_URL is invalid".to_owned())?;
    let host = parsed
        .host()
        .ok_or_else(|| "NIP_COMFYUI_URL has no host".to_owned())?;
    let loopback = match host {
        url::Host::Ipv4(address) => address.is_loopback(),
        url::Host::Ipv6(address) => address.is_loopback(),
        url::Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
    };
    if !matches!(parsed.scheme(), "http" | "https")
        || !loopback
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.path().trim_matches('/').is_empty()
    {
        return Err(
            "NIP_COMFYUI_URL must be an HTTP(S) loopback origin without credentials or a path"
                .to_owned(),
        );
    }
    Ok(())
}

fn managed_media_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(value) = env_setting(app, "NIP_MEDIA_DIR") {
        return Ok(PathBuf::from(value));
    }
    Ok(crate::mcp_commands::resolve_nip_lake_dir(app)?.join("media"))
}

fn request_json(agent: &ureq::Agent, endpoint: &str) -> Result<Value, String> {
    let response = agent
        .get(endpoint)
        .call()
        .map_err(|_| "Could not reach the configured local ComfyUI server".to_owned())?;
    if response.status().as_u16() != 200 {
        return Err(format!(
            "ComfyUI readiness endpoint returned HTTP {}",
            response.status()
        ));
    }
    response
        .into_body()
        .read_json::<Value>()
        .map_err(|_| "ComfyUI readiness endpoint returned invalid JSON".to_owned())
}

fn status_for(app: &AppHandle) -> ComfyTtsStatus {
    let unavailable = |detail: String| ComfyTtsStatus {
        ready: false,
        provider: PROVIDER_ID,
        model: MODEL_ID,
        voice_id: SPEAKER_ID,
        detail,
    };
    let script = match resolve_comfy_script(app) {
        Ok(path) => path,
        Err(error) => return unavailable(error),
    };
    if !script.is_file() {
        return unavailable("Comfy render.py is not available".into());
    }
    let endpoint = match comfy_endpoint(app) {
        Ok(value) => value,
        Err(error) => return unavailable(error),
    };
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(3)))
        .build()
        .into();
    if let Err(error) = request_json(&agent, &format!("{endpoint}/system_stats")) {
        return unavailable(error);
    }
    for node in ["Qwen3Loader", "Qwen3CustomVoice"] {
        match request_json(&agent, &format!("{endpoint}/object_info/{node}")) {
            Ok(definitions) if definitions.get(node).is_some() => {}
            Ok(_) => {
                return unavailable(format!(
                    "ComfyUI is running, but required Qwen3-TTS node {node} is unavailable"
                ));
            }
            Err(error) => {
                return unavailable(format!(
                    "ComfyUI is running, but required Qwen3-TTS node {node} is unavailable: {error}"
                ));
            }
        }
    }
    ComfyTtsStatus {
        ready: true,
        provider: PROVIDER_ID,
        model: MODEL_ID,
        voice_id: SPEAKER_ID,
        detail: "ComfyUI and the required Qwen3-TTS nodes are responding; model weights may download on first use.".into(),
    }
}

#[tauri::command]
pub async fn nip_comfy_tts_status(app: AppHandle) -> Result<ComfyTtsStatus, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(status_for(&app)))
        .await
        .map_err(|error| format!("ComfyUI status check failed: {error}"))?
}

fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file =
        std::fs::File::open(path).map_err(|_| "Generated audio could not be read".to_owned())?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Generated audio could not be read".to_owned())?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn probe_audio(app: &AppHandle, path: &Path) -> Result<(u64, u64, u32, u16), String> {
    let ffprobe = env_setting(app, "NIP_FFPROBE_BIN").unwrap_or_else(|| "ffprobe".into());
    let result = Command::new(ffprobe)
        .args([
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=sample_rate,channels,duration,duration_ts,time_base",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
        ])
        .arg(path)
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "ffprobe is required to validate generated narration".to_owned())?;
    if !result.status.success() {
        return Err("ffprobe could not inspect the generated narration".into());
    }
    let value: Value = serde_json::from_slice(&result.stdout)
        .map_err(|_| "ffprobe returned invalid audio metadata".to_owned())?;
    let stream = value
        .pointer("/streams/0")
        .ok_or_else(|| "Generated narration has no audio stream".to_owned())?;
    let sample_rate = stream
        .get("sample_rate")
        .and_then(Value::as_str)
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|v| *v > 0)
        .ok_or_else(|| "Generated narration has no valid sample rate".to_owned())?;
    let channels = stream
        .get("channels")
        .and_then(Value::as_u64)
        .and_then(|v| u16::try_from(v).ok())
        .filter(|v| *v > 0)
        .ok_or_else(|| "Generated narration has no valid channel count".to_owned())?;
    let duration = stream
        .get("duration")
        .and_then(Value::as_str)
        .and_then(|v| v.parse::<f64>().ok())
        .or_else(|| {
            value
                .pointer("/format/duration")
                .and_then(Value::as_str)
                .and_then(|v| v.parse::<f64>().ok())
        })
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or_else(|| "Generated narration has no valid duration".to_owned())?;
    let duration_ms = (duration * 1_000.0).round() as u64;
    let sample_count = (duration * f64::from(sample_rate)).round() as u64;
    if duration_ms == 0 || sample_count == 0 {
        return Err("Generated narration has zero duration".into());
    }
    Ok((duration_ms, sample_count, sample_rate, channels))
}

fn safe_relative_file(root: &Path, path: &Path) -> Result<String, String> {
    let canonical_root = root
        .canonicalize()
        .map_err(|_| "NIP media directory is not available".to_owned())?;
    let canonical_file = path
        .canonicalize()
        .map_err(|_| "ComfyUI did not produce the requested audio file".to_owned())?;
    if !canonical_file.is_file() || !canonical_file.starts_with(&canonical_root) {
        return Err("Generated audio is not a file inside the managed media directory".into());
    }
    let relative = canonical_file
        .strip_prefix(&canonical_root)
        .map_err(|_| "Generated audio escaped the managed media directory".to_owned())?;
    if relative
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Generated audio path is not a safe managed relative path".into());
    }
    Ok(relative.to_string_lossy().replace('\\', "/"))
}

fn generate_tts(app: &AppHandle, text: String) -> Result<ComfyTtsArtifact, String> {
    let text = text.trim().to_owned();
    if text.is_empty()
        || text.chars().count() > MAX_SCRIPT_CHARS
        || text.chars().any(char::is_control)
    {
        return Err(format!("Narration text must be non-empty, at most {MAX_SCRIPT_CHARS} characters, and contain no control characters"));
    }
    let status = status_for(app);
    if !status.ready {
        return Err(format!("Qwen3-TTS is unavailable: {}", status.detail));
    }
    let endpoint = comfy_endpoint(app)?;
    let script = resolve_comfy_script(app)?;
    let workspace = workspace_dir();
    let python = env_setting(app, "NIP_PYTHON_BIN").unwrap_or_else(|| "python3".into());
    let root = managed_media_root(app)?;
    std::fs::create_dir_all(&root)
        .map_err(|_| "Could not create the managed media directory".to_owned())?;
    let canonical_root = root
        .canonicalize()
        .map_err(|_| "NIP media directory is not available".to_owned())?;
    let run_dir = canonical_root
        .join("audio")
        .join("qwen3_tts")
        .join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&run_dir)
        .map_err(|_| "Could not create a managed narration directory".to_owned())?;
    if !run_dir
        .canonicalize()
        .map_err(|_| "Could not validate the narration directory".to_owned())?
        .starts_with(&canonical_root)
    {
        return Err("Narration output directory escaped the managed media directory".into());
    }
    let output_path = run_dir.join("speech.flac");
    let result = Command::new(python)
        .current_dir(script.parent().and_then(Path::parent).unwrap_or(&workspace))
        .arg(script)
        .arg("tts")
        .arg(&text)
        .args([
            "--speaker",
            SPEAKER_ID,
            "--language",
            LANGUAGE,
            "--precision",
            PRECISION,
            "--output",
        ])
        .arg(&output_path)
        .args([
            "--server",
            &endpoint,
            "--timeout",
            &TTS_TIMEOUT_SECONDS.to_string(),
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| {
            "Could not start the configured Python interpreter for Comfy TTS".to_owned()
        })?;
    if !result.status.success() {
        let detail = String::from_utf8_lossy(&result.stderr);
        let summary = detail
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("ComfyUI TTS failed");
        return Err(format!(
            "ComfyUI Qwen3-TTS failed: {}",
            summary.chars().take(240).collect::<String>()
        ));
    }
    let relative_path = safe_relative_file(&canonical_root, &output_path)?;
    let metadata = std::fs::metadata(&output_path)
        .map_err(|_| "Generated audio could not be inspected".to_owned())?;
    if metadata.len() == 0 || metadata.len() > MAX_AUDIO_BYTES {
        return Err("Generated audio is empty or exceeds the managed asset size limit".into());
    }
    let (duration_ms, sample_count, sample_rate, channels) = probe_audio(app, &output_path)?;
    let content_hash = sha256_file(&output_path)?;
    let source_text_hash = format!("sha256:{:x}", Sha256::digest(text.as_bytes()));
    Ok(ComfyTtsArtifact {
        relative_path,
        content_hash,
        source_text_hash,
        byte_size: metadata.len(),
        duration_ms,
        sample_count,
        sample_rate,
        channels,
        provider: PROVIDER_ID,
        workflow_id: WORKFLOW_ID,
        model: MODEL_ID,
        voice_id: SPEAKER_ID,
        language: LANGUAGE,
        precision: PRECISION,
    })
}

#[tauri::command]
pub async fn nip_comfy_tts_generate(
    app: AppHandle,
    text: String,
) -> Result<ComfyTtsArtifact, String> {
    tauri::async_runtime::spawn_blocking(move || generate_tts(&app, text))
        .await
        .map_err(|error| format!("ComfyUI TTS worker failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comfy_endpoint_requires_loopback_origin() {
        for value in [
            "http://127.0.0.1:8188",
            "https://[::1]:8188",
            "http://localhost:8188/",
        ] {
            assert!(validate_loopback_endpoint(value).is_ok(), "{value}");
        }
        for value in [
            "ftp://127.0.0.1:8188",
            "http://192.168.1.8:8188",
            "http://user:secret@127.0.0.1:8188",
            "http://127.0.0.1:8188/path",
            "http://127.0.0.1:8188/?token=x",
        ] {
            assert!(validate_loopback_endpoint(value).is_err(), "{value}");
        }
    }

    #[test]
    fn audio_paths_must_resolve_inside_the_managed_root() {
        let root = std::env::temp_dir().join(format!("comfy-tts-test-{}", uuid::Uuid::new_v4()));
        let generated = root.join("audio/qwen3_tts/run/speech.flac");
        std::fs::create_dir_all(generated.parent().unwrap()).unwrap();
        std::fs::write(&generated, b"fixture").unwrap();
        let relative = safe_relative_file(&root, &generated).unwrap();
        assert!(relative.ends_with("audio/qwen3_tts/run/speech.flac"));
        assert!(safe_relative_file(&root, &root.with_extension("outside.flac")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ffprobe_metadata_requires_real_audio_facts() {
        let parsed: Value = serde_json::from_str(r#"{"streams":[{"sample_rate":"24000","channels":1,"duration":"1.25"}],"format":{"duration":"1.25"}}"#).unwrap();
        let stream = parsed.pointer("/streams/0").unwrap();
        let rate = stream["sample_rate"]
            .as_str()
            .unwrap()
            .parse::<u32>()
            .unwrap();
        let duration = stream["duration"].as_str().unwrap().parse::<f64>().unwrap();
        assert_eq!((duration * 1000.0).round() as u64, 1250);
        assert_eq!((duration * f64::from(rate)).round() as u64, 30_000);
    }
}
