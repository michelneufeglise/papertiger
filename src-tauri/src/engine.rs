//! llama.cpp `llama-server` sidecar, run in router mode.

use crate::models::{models_dir, validate_file_name};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Manager;

const ALLOWED_ARGS: &[&str] = &[
  "sleep-idle-seconds",
  "parallel",
  "flash-attn",
  "temp",
  "dry-multiplier",
  "dry-base",
  "dry-allowed-length",
  "dry-penalty-last-n",
  "dry-sequence-breaker",
  "reasoning-format",
  "jinja",
  "n-gpu-layers",
  "cache-type-k",
  "cache-type-v",
  "batch-size",
  "ubatch-size",
  "image-min-tokens",
  "image-max-tokens",
];

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelSpec {
  pub alias: String,
  pub model: String,
  pub mmproj: Option<String>,
  pub ctx: u32,
  pub args: Option<Map<String, Value>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureReq {
  pub models: Vec<ModelSpec>,
  pub max_loaded: u32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Endpoint {
  pub base_url: String,
  pub api_key: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
  pub version: String,
  pub arch: &'static str,
  pub metal: bool,
}

pub struct Router {
  child: Child,
  pgid: i32,
  endpoint: Endpoint,
  fingerprint: String,
}

#[derive(Default)]
pub struct EngineState {
  /// Serialises configure calls.
  gate: tokio::sync::Mutex<()>,
  router: Mutex<Option<Router>>,
  info: tokio::sync::OnceCell<EngineInfo>,
}

pub fn validate_alias(alias: &str) -> Result<(), String> {
  if alias.is_empty()
    || alias.len() > 64
    || !alias.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
  {
    return Err(format!("invalid alias: {alias}"));
  }
  Ok(())
}

fn ini_value(v: &Value) -> Result<String, String> {
  match v {
    Value::String(s) => {
      if s.contains('\n') || s.contains('\r') || s.contains('\0') {
        Err("invalid argument value".into())
      } else {
        Ok(s.clone())
      }
    }
    Value::Number(n) => Ok(n.to_string()),
    Value::Bool(b) => Ok(if *b { "true" } else { "false" }.into()),
    _ => Err("invalid argument value".into()),
  }
}

/// Builds the preset INI text. Pure: file existence is checked by the caller.
pub fn build_preset(models: &[ModelSpec], dir: &Path) -> Result<String, String> {
  let mut out = String::from("version = 1\n");
  let mut seen: Vec<&str> = Vec::new();
  for m in models {
    validate_alias(&m.alias)?;
    if seen.contains(&m.alias.as_str()) {
      return Err(format!("duplicate alias: {}", m.alias));
    }
    seen.push(&m.alias);
    validate_file_name(&m.model)?;
    if let Some(p) = &m.mmproj {
      validate_file_name(p)?;
    }
    if m.ctx == 0 {
      return Err("ctx must be > 0".into());
    }
    out.push_str(&format!("\n[{}]\n", m.alias));
    out.push_str(&format!("model = {}\n", dir.join(&m.model).display()));
    if let Some(p) = &m.mmproj {
      out.push_str(&format!("mmproj = {}\n", dir.join(p).display()));
    }
    out.push_str(&format!("ctx-size = {}\n", m.ctx));
    if let Some(args) = &m.args {
      for (k, v) in args {
        if !ALLOWED_ARGS.contains(&k.as_str()) {
          return Err(format!("argument not allowed: {k}"));
        }
        out.push_str(&format!("{k} = {}\n", ini_value(v)?));
      }
    }
  }
  Ok(out)
}

// ---- process helpers -------------------------------------------------------

fn group_alive(pgid: i32) -> bool {
  unsafe { libc::killpg(pgid, 0) == 0 }
}

/// SIGTERM the group, wait up to 2 s, then SIGKILL whatever is left.
fn kill_group(pgid: i32) {
  if pgid <= 1 {
    return;
  }
  unsafe { libc::killpg(pgid, libc::SIGTERM) };
  let start = Instant::now();
  while group_alive(pgid) && start.elapsed() < Duration::from_secs(2) {
    std::thread::sleep(Duration::from_millis(50));
  }
  if group_alive(pgid) {
    unsafe { libc::killpg(pgid, libc::SIGKILL) };
  }
}

fn stop_router_sync(mut r: Router) {
  kill_group(r.pgid);
  let _ = r.child.wait();
}

fn pid_path(engine_dir: &Path) -> PathBuf {
  engine_dir.join("router.pid")
}

fn log_path(engine_dir: &Path) -> PathBuf {
  engine_dir.join("router.log")
}

/// Kills a router left behind by a crashed app.
pub fn cleanup_stale(engine_dir: &Path) {
  let p = pid_path(engine_dir);
  if let Ok(text) = std::fs::read_to_string(&p) {
    if let Ok(pid) = text.trim().parse::<i32>() {
      if pid > 1 {
        let comm = Command::new("ps")
          .args(["-p", &pid.to_string(), "-o", "comm="])
          .output()
          .ok()
          .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
          .unwrap_or_default();
        if comm.contains("llama-server") {
          if unsafe { libc::getpgid(pid) } == pid {
            kill_group(pid);
          } else {
            unsafe { libc::kill(pid, libc::SIGKILL) };
          }
        }
      }
    }
  }
  let _ = std::fs::remove_file(p);
}

/// Stops the running router, if any. Safe to call from the exit handler.
pub fn shutdown(state: &EngineState, engine_dir: Option<&Path>) {
  let taken = state.router.lock().ok().and_then(|mut g| g.take());
  if let Some(r) = taken {
    stop_router_sync(r);
  }
  if let Some(d) = engine_dir {
    let _ = std::fs::remove_file(pid_path(d));
  }
}

fn engine_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("engine");
  std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
  Ok(d)
}

pub fn engine_dir_opt(app: &tauri::AppHandle) -> Option<PathBuf> {
  engine_dir(app).ok()
}

fn sidecar_path() -> Result<PathBuf, String> {
  let exe = std::env::current_exe().map_err(|e| e.to_string())?;
  let p = exe.parent().ok_or("no executable dir")?.join("llama-server");
  if p.exists() {
    Ok(p)
  } else {
    Err(format!("engine binary not found at {}", p.display()))
  }
}

fn sidecar_command(sidecar: &Path) -> Command {
  let mut c = Command::new(sidecar);
  #[cfg(debug_assertions)]
  c.env(
    "DYLD_FALLBACK_LIBRARY_PATH",
    concat!(env!("CARGO_MANIFEST_DIR"), "/binaries/lib"),
  );
  c
}

fn random_key() -> Result<String, String> {
  use std::io::Read;
  let mut b = [0u8; 16];
  std::fs::File::open("/dev/urandom")
    .and_then(|mut f| f.read_exact(&mut b))
    .map_err(|e| e.to_string())?;
  Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

fn free_port() -> Result<u16, String> {
  let l = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
  l.local_addr().map(|a| a.port()).map_err(|e| e.to_string())
}

fn log_tail(engine_dir: &Path) -> String {
  let text = std::fs::read_to_string(log_path(engine_dir)).unwrap_or_default();
  let lines: Vec<&str> = text.lines().collect();
  lines[lines.len().saturating_sub(20)..].join("\n")
}

/// Spawns the router in its own process group. Does not wait for readiness.
fn spawn_router(
  sidecar: &Path,
  engine_dir: &Path,
  ini: &Path,
  max_loaded: u32,
  fingerprint: String,
) -> Result<Router, String> {
  let port = free_port()?;
  let key = random_key()?;
  let log = std::fs::File::create(log_path(engine_dir)).map_err(|e| e.to_string())?;
  let log2 = log.try_clone().map_err(|e| e.to_string())?;
  let child = sidecar_command(sidecar)
    .arg("--models-preset")
    .arg(ini)
    .arg("--models-max")
    .arg(max_loaded.to_string())
    .args(["--host", "127.0.0.1", "--port", &port.to_string(), "--api-key", &key])
    .env("LLAMA_CACHE", engine_dir.join("cache"))
    .stdin(Stdio::null())
    .stdout(log)
    .stderr(log2)
    .process_group(0)
    .spawn()
    .map_err(|e| format!("could not start the engine: {e}"))?;
  let pid = child.id() as i32;
  let _ = std::fs::write(pid_path(engine_dir), pid.to_string());
  Ok(Router {
    child,
    pgid: pid,
    endpoint: Endpoint { base_url: format!("http://127.0.0.1:{port}"), api_key: key },
    fingerprint,
  })
}

async fn wait_ready(router: &mut Router, engine_dir: &Path) -> Result<(), String> {
  let client = reqwest::Client::builder()
    .timeout(Duration::from_secs(2))
    .build()
    .map_err(|e| e.to_string())?;
  let url = format!("{}/health", router.endpoint.base_url);
  let start = Instant::now();
  while start.elapsed() < Duration::from_secs(20) {
    if let Ok(Some(status)) = router.child.try_wait() {
      return Err(format!("engine exited ({status}):\n{}", log_tail(engine_dir)));
    }
    for with_key in [false, true] {
      let mut req = client.get(&url);
      if with_key {
        req = req.bearer_auth(&router.endpoint.api_key);
      }
      if let Ok(r) = req.send().await {
        if r.status().as_u16() == 200 {
          return Ok(());
        }
      }
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
  }
  Err(format!("engine did not become ready in 20 s:\n{}", log_tail(engine_dir)))
}

/// Starts a router for `preset` (blocking spawn, async readiness). Used by the command and the smoke test.
async fn start_router(
  sidecar: &Path,
  engine_dir: &Path,
  preset: &str,
  max_loaded: u32,
  fingerprint: String,
) -> Result<Router, String> {
  let ini = engine_dir.join("preset.ini");
  std::fs::write(&ini, preset).map_err(|e| e.to_string())?;
  let mut r = spawn_router(sidecar, engine_dir, &ini, max_loaded, fingerprint)?;
  if let Err(e) = wait_ready(&mut r, engine_dir).await {
    let pgid = r.pgid;
    let _ = tokio::task::spawn_blocking(move || kill_group(pgid)).await;
    let _ = r.child.wait();
    let _ = std::fs::remove_file(pid_path(engine_dir));
    return Err(e);
  }
  Ok(r)
}

// ---- commands --------------------------------------------------------------

#[tauri::command]
pub async fn engine_info(state: tauri::State<'_, EngineState>) -> Result<EngineInfo, String> {
  state
    .info
    .get_or_try_init(|| async {
      let sidecar = sidecar_path()?;
      let out = tokio::process::Command::from(sidecar_command(&sidecar))
        .arg("--version")
        .output()
        .await
        .map_err(|e| e.to_string())?;
      let text = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
      );
      let build = parse_build(&text).ok_or_else(|| format!("unrecognised version output: {text}"))?;
      Ok::<_, String>(EngineInfo {
        version: format!("b{build}"),
        arch: if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" },
        metal: cfg!(target_arch = "aarch64"),
      })
    })
    .await
    .cloned()
}

fn parse_build(text: &str) -> Option<String> {
  // "version: 1.1.1-dev (build 13120, commit ...)" or "version: 13120 (abc)".
  if let Some(i) = text.find("build ") {
    let d: String = text[i + 6..].chars().take_while(|c| c.is_ascii_digit()).collect();
    if !d.is_empty() {
      return Some(d);
    }
  }
  let i = text.find("version:")?;
  let d: String = text[i + 8..]
    .trim_start()
    .chars()
    .take_while(|c| c.is_ascii_digit())
    .collect();
  if d.len() >= 3 { Some(d) } else { None }
}

#[tauri::command]
pub async fn engine_configure(
  app: tauri::AppHandle,
  state: tauri::State<'_, EngineState>,
  req: ConfigureReq,
) -> Result<Endpoint, String> {
  if req.max_loaded == 0 || req.max_loaded > 16 {
    return Err("maxLoaded must be 1-16".into());
  }
  let mdir = models_dir(&app)?;
  let edir = engine_dir(&app)?;
  let preset = build_preset(&req.models, &mdir)?;
  for m in &req.models {
    for name in std::iter::once(&m.model).chain(m.mmproj.iter()) {
      if !mdir.join(name).is_file() {
        return Err(format!("missing:{name}"));
      }
    }
  }
  let fingerprint = format!("{}\nmax={}", preset, req.max_loaded);

  let _gate = state.gate.lock().await;

  // Reuse a live router with the same preset.
  let old = {
    let mut g = state.router.lock().map_err(|e| e.to_string())?;
    if let Some(r) = g.as_mut() {
      if matches!(r.child.try_wait(), Ok(None)) && r.fingerprint == fingerprint {
        return Ok(r.endpoint.clone());
      }
    }
    g.take()
  };
  if let Some(r) = old {
    let _ = tokio::task::spawn_blocking(move || stop_router_sync(r)).await;
  }

  let sidecar = sidecar_path()?;
  let router = start_router(&sidecar, &edir, &preset, req.max_loaded, fingerprint).await?;
  let ep = router.endpoint.clone();
  *state.router.lock().map_err(|e| e.to_string())? = Some(router);
  Ok(ep)
}

#[tauri::command]
pub fn engine_endpoint(state: tauri::State<'_, EngineState>) -> Option<Endpoint> {
  let mut g = state.router.lock().ok()?;
  let alive = g.as_mut().map(|r| matches!(r.child.try_wait(), Ok(None)))?;
  if alive {
    g.as_ref().map(|r| r.endpoint.clone())
  } else {
    *g = None;
    None
  }
}

#[tauri::command]
pub async fn engine_stop(app: tauri::AppHandle, state: tauri::State<'_, EngineState>) -> Result<(), String> {
  let _gate = state.gate.lock().await;
  let taken = state.router.lock().map_err(|e| e.to_string())?.take();
  if let Some(r) = taken {
    let _ = tokio::task::spawn_blocking(move || stop_router_sync(r)).await;
  }
  if let Ok(d) = engine_dir(&app) {
    let _ = std::fs::remove_file(pid_path(&d));
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn spec(alias: &str) -> ModelSpec {
    ModelSpec { alias: alias.into(), model: "w.gguf".into(), mmproj: None, ctx: 8192, args: None }
  }

  #[test]
  fn alias_rules() {
    assert!(validate_alias("writer-16k").is_ok());
    for bad in ["", "Writer", "a_b", "a b", "a]\n[x", "é"] {
      assert!(validate_alias(bad).is_err(), "{bad}");
    }
  }

  #[test]
  fn preset_text() {
    let mut w = spec("writer");
    w.args = json!({"sleep-idle-seconds": 600, "flash-attn": "on", "jinja": true, "temp": 0.7})
      .as_object()
      .cloned();
    let mut o = spec("ocr");
    o.mmproj = Some("m.gguf".into());
    let ini = build_preset(&[w, o], Path::new("/d")).unwrap();
    assert!(ini.starts_with("version = 1\n"));
    assert!(ini.contains("[writer]\nmodel = /d/w.gguf\nctx-size = 8192\n"));
    assert!(ini.contains("sleep-idle-seconds = 600\n"));
    assert!(ini.contains("jinja = true\n"));
    assert!(ini.contains("flash-attn = on\n"));
    assert!(ini.contains("[ocr]\nmodel = /d/w.gguf\nmmproj = /d/m.gguf\nctx-size = 8192\n"));
  }

  #[test]
  fn preset_rejections() {
    let d = Path::new("/d");
    let mut m = spec("w");
    m.args = json!({"model": "/etc/passwd"}).as_object().cloned();
    assert!(build_preset(&[m], d).is_err());
    let mut m = spec("w");
    m.args = json!({"flash-attn": "on\n[evil]"}).as_object().cloned();
    assert!(build_preset(&[m], d).is_err());
    let mut m = spec("w");
    m.args = json!({"temp": [1]}).as_object().cloned();
    assert!(build_preset(&[m], d).is_err());
    let mut m = spec("w");
    m.model = "../x.gguf".into();
    assert!(build_preset(&[m], d).is_err());
    assert!(build_preset(&[spec("a"), spec("a")], d).is_err());
    let mut m = spec("w");
    m.ctx = 0;
    assert!(build_preset(&[m], d).is_err());
  }

  #[test]
  fn version_parse() {
    assert_eq!(parse_build("version: 1.1.1-dev (build 13120, commit 1352b6e50)").as_deref(), Some("13120"));
    assert_eq!(parse_build("version: 13120 (abcdef)").as_deref(), Some("13120"));
    assert_eq!(parse_build("nonsense"), None);
  }

  /// Live smoke test: `cargo test -- --ignored engine_smoke --nocapture`.
  /// Needs SMOKE_MODELS_DIR containing the writer GGUF.
  #[tokio::test]
  #[ignore]
  async fn engine_smoke() {
    let models = std::env::var("SMOKE_MODELS_DIR")
      .unwrap_or_else(|_| "/private/tmp/claude-501/s/438710910646/scratchpad/models".into());
    let writer = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf";
    if !Path::new(&models).join(writer).exists() {
      eprintln!("skipping: {writer} not found in {models}");
      return;
    }
    let tmp = std::env::temp_dir().join(format!("pt-smoke-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let mut w = spec("writer");
    w.model = writer.into();
    w.ctx = 4096;
    w.args = json!({"sleep-idle-seconds": 600, "flash-attn": "on", "jinja": true}).as_object().cloned();
    let preset = build_preset(&[w], Path::new(&models)).unwrap();
    let sidecar = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries/llama-server-aarch64-apple-darwin");
    let r = start_router(&sidecar, &tmp, &preset, 1, "fp".into()).await.unwrap();
    let pgid = r.pgid;
    let ep = r.endpoint.clone();
    let c = reqwest::Client::new();
    let h = c.get(format!("{}/health", ep.base_url)).send().await.unwrap();
    eprintln!("health without key: {}", h.status());
    let resp = c
      .post(format!("{}/v1/chat/completions", ep.base_url))
      .bearer_auth(&ep.api_key)
      .header("content-type", "application/json")
      .body(json!({"model":"writer","messages":[{"role":"user","content":"Say hi in 3 words"}],"max_tokens":16}).to_string())
      .send()
      .await
      .unwrap();
    let ok = resp.status().is_success();
    let body = resp.text().await.unwrap();
    eprintln!("chat: {ok} {}", &body[..body.len().min(200)]);
    let no_key = c.get(format!("{}/models", ep.base_url)).send().await.unwrap();
    eprintln!("/models without key: {}", no_key.status());
    tokio::task::spawn_blocking(move || stop_router_sync(r)).await.unwrap();
    assert!(!group_alive(pgid), "process group still alive");
    assert!(ok, "chat failed: {body}");
    let _ = std::fs::remove_dir_all(&tmp);
  }
}
