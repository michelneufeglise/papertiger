//! Model files: validation, status, resumable download, disk space.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const HF_PREFIX: &str = "https://huggingface.co/";

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ModelFile {
  pub name: String,
  pub sha256: String,
  pub size: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
  pub name: String,
  pub url: String,
  pub sha256: String,
  pub size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
  pub name: String,
  pub state: &'static str,
  pub bytes: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadEvent {
  pub phase: &'static str,
  pub received: u64,
  pub total: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsDirInfo {
  pub path: String,
  pub bytes: u64,
}

/// Names of downloads in flight, each with its cancel flag.
#[derive(Default)]
pub struct DownloadState {
  active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

struct ActiveGuard<'a> {
  state: &'a DownloadState,
  name: String,
}

impl Drop for ActiveGuard<'_> {
  fn drop(&mut self) {
    if let Ok(mut m) = self.state.active.lock() {
      m.remove(&self.name);
    }
  }
}

pub fn validate_file_name(name: &str) -> Result<(), String> {
  if name.is_empty()
    || name.starts_with('.')
    || name.contains('/')
    || name.contains('\\')
    || name.contains("..")
    || name.contains('\0')
    || name.len() > 200
  {
    return Err(format!("invalid file name: {name}"));
  }
  Ok(())
}

fn validate_sha(sha: &str) -> Result<String, String> {
  let s = sha.to_ascii_lowercase();
  if s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
    Ok(s)
  } else {
    Err("invalid sha256".into())
  }
}

pub fn models_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| e.to_string())?
    .join("models");
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir)
}

fn file_len(path: &Path) -> Option<u64> {
  std::fs::metadata(path).ok().filter(|m| m.is_file()).map(|m| m.len())
}

fn ollama_blob(sha: &str) -> Option<PathBuf> {
  let home = std::env::var_os("HOME")?;
  Some(
    PathBuf::from(home)
      .join(".ollama/models/blobs")
      .join(format!("sha256-{sha}")),
  )
}

fn part_path(dir: &Path, name: &str) -> PathBuf {
  dir.join(format!("{name}.part"))
}

pub fn status_in(dir: &Path, files: &[ModelFile]) -> Result<Vec<FileStatus>, String> {
  let mut out = Vec::with_capacity(files.len());
  for f in files {
    validate_file_name(&f.name)?;
    let sha = validate_sha(&f.sha256)?;
    let (state, bytes) = if file_len(&dir.join(&f.name)) == Some(f.size) {
      ("present", f.size)
    } else if let Some(n) = file_len(&part_path(dir, &f.name)) {
      ("partial", n)
    } else if ollama_blob(&sha)
      .and_then(|p| file_len(&p))
      .map(|n| n == f.size)
      .unwrap_or(false)
    {
      ("ollama", f.size)
    } else {
      ("missing", 0)
    };
    out.push(FileStatus { name: f.name.clone(), state, bytes });
  }
  Ok(out)
}

#[tauri::command]
pub fn model_files_status(app: tauri::AppHandle, files: Vec<ModelFile>) -> Result<Vec<FileStatus>, String> {
  status_in(&models_dir(&app)?, &files)
}

#[tauri::command]
pub fn cancel_download(state: tauri::State<'_, DownloadState>, name: String) {
  if let Ok(m) = state.active.lock() {
    if let Some(flag) = m.get(&name) {
      flag.store(true, Ordering::SeqCst);
    }
  }
}

#[tauri::command]
pub fn disk_free(app: tauri::AppHandle) -> Result<u64, String> {
  let dir = models_dir(&app)?;
  let c = std::ffi::CString::new(dir.to_string_lossy().as_bytes()).map_err(|e| e.to_string())?;
  let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
  let rc = unsafe { libc::statvfs(c.as_ptr(), &mut st) };
  if rc != 0 {
    return Err(std::io::Error::last_os_error().to_string());
  }
  Ok((st.f_bavail as u64).saturating_mul(st.f_frsize as u64))
}

#[tauri::command]
pub fn models_dir_info(app: tauri::AppHandle) -> Result<ModelsDirInfo, String> {
  let dir = models_dir(&app)?;
  let mut bytes = 0u64;
  if let Ok(rd) = std::fs::read_dir(&dir) {
    for e in rd.flatten() {
      let p = e.path();
      if p.extension().and_then(|x| x.to_str()) == Some("gguf") {
        bytes += file_len(&p).unwrap_or(0);
      }
    }
  }
  Ok(ModelsDirInfo { path: dir.to_string_lossy().into_owned(), bytes })
}

#[tauri::command]
pub fn reveal_models_dir(app: tauri::AppHandle) -> Result<(), String> {
  let dir = models_dir(&app)?;
  std::process::Command::new("open")
    .arg(&dir)
    .spawn()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn emit(ch: &Channel<DownloadEvent>, phase: &'static str, received: u64, total: u64) {
  let _ = ch.send(DownloadEvent { phase, received, total });
}

#[tauri::command]
pub async fn download_model_file(
  app: tauri::AppHandle,
  state: tauri::State<'_, DownloadState>,
  file: DownloadRequest,
  on_event: Channel<DownloadEvent>,
) -> Result<(), String> {
  validate_file_name(&file.name)?;
  if !file.url.starts_with(HF_PREFIX) {
    return Err("only https://huggingface.co/ downloads are allowed".into());
  }
  let sha = validate_sha(&file.sha256)?;
  let dir = models_dir(&app)?;

  let cancel = Arc::new(AtomicBool::new(false));
  {
    let mut m = state.active.lock().map_err(|e| e.to_string())?;
    if m.contains_key(&file.name) {
      return Err("already downloading".into());
    }
    m.insert(file.name.clone(), cancel.clone());
  }
  let _guard = ActiveGuard { state: &state, name: file.name.clone() };

  run_download(&dir, &file, &sha, &cancel, &on_event).await
}

async fn run_download(
  dir: &Path,
  file: &DownloadRequest,
  sha: &str,
  cancel: &AtomicBool,
  ch: &Channel<DownloadEvent>,
) -> Result<(), String> {
  let total = file.size;
  let final_path = dir.join(&file.name);
  let part = part_path(dir, &file.name);

  if file_len(&final_path) == Some(total) {
    emit(ch, "done", total, total);
    return Ok(());
  }

  // Reuse a byte-identical Ollama blob (APFS clone, no extra disk use).
  if let Some(blob) = ollama_blob(sha).filter(|p| file_len(p) == Some(total)) {
    emit(ch, "cloning", 0, total);
    let _ = tokio::fs::remove_file(&part).await;
    let cloned = tokio::process::Command::new("/bin/cp")
      .arg("-c")
      .arg(&blob)
      .arg(&part)
      .status()
      .await
      .map(|s| s.success())
      .unwrap_or(false);
    if !cloned {
      let _ = tokio::fs::remove_file(&part).await;
      tokio::fs::copy(&blob, &part).await.map_err(|e| e.to_string())?;
    }
    tokio::fs::rename(&part, &final_path).await.map_err(|e| e.to_string())?;
    emit(ch, "done", total, total);
    return Ok(());
  }

  // Resume state.
  let mut existing = file_len(&part).unwrap_or(0);
  if existing > total {
    let _ = tokio::fs::remove_file(&part).await;
    existing = 0;
  }
  let mut hasher = Sha256::new();
  let mut received = 0u64;
  let mut append = false;

  if existing > 0 {
    // Hash what we already have; if the server then refuses the range we start over.
    let mut f = tokio::fs::File::open(&part).await.map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    loop {
      if cancel.load(Ordering::SeqCst) {
        return Err("cancelled".into());
      }
      let n = f.read(&mut buf).await.map_err(|e| e.to_string())?;
      if n == 0 {
        break;
      }
      hasher.update(&buf[..n]);
      received += n as u64;
    }
    append = true;
  }

  if received < total {
    let client = reqwest::Client::builder()
      .user_agent("papertiger")
      .connect_timeout(Duration::from_secs(20))
      .read_timeout(Duration::from_secs(60))
      .build()
      .map_err(|e| e.to_string())?;
    let mut req = client.get(&file.url);
    if append {
      req = req.header("Range", format!("bytes={received}-"));
    }
    let resp = req.send().await.map_err(|e| format!("network error: {e}"))?;
    let status = resp.status();
    if status.as_u16() == 416 {
      let _ = tokio::fs::remove_file(&part).await;
      return Err("server refused the resume range; try again".into());
    }
    if !(status.is_success()) {
      return Err(format!("download failed: HTTP {status}"));
    }
    if status.as_u16() == 200 {
      // Full body: start from zero.
      hasher = Sha256::new();
      received = 0;
      append = false;
    }

    let mut out = tokio::fs::OpenOptions::new()
      .create(true)
      .write(true)
      .append(append)
      .truncate(!append)
      .open(&part)
      .await
      .map_err(|e| e.to_string())?;

    let mut stream = resp.bytes_stream();
    let mut last = Instant::now() - Duration::from_secs(1);
    emit(ch, "downloading", received, total);
    while let Some(chunk) = stream.next().await {
      if cancel.load(Ordering::SeqCst) {
        let _ = out.flush().await;
        return Err("cancelled".into());
      }
      let chunk = chunk.map_err(|e| format!("network error: {e}"))?;
      hasher.update(&chunk);
      out.write_all(&chunk).await.map_err(|e| e.to_string())?;
      received += chunk.len() as u64;
      if last.elapsed() >= Duration::from_millis(200) {
        last = Instant::now();
        emit(ch, "downloading", received, total);
      }
    }
    out.flush().await.map_err(|e| e.to_string())?;
    out.sync_all().await.map_err(|e| e.to_string())?;
    drop(out);
  }

  if received != total {
    return Err(format!("incomplete download ({received} of {total} bytes); retry to resume"));
  }
  emit(ch, "verifying", received, total);
  let digest = hasher.finalize();
  let got: String = digest.iter().map(|b| format!("{b:02x}")).collect();
  if got != sha {
    let _ = tokio::fs::remove_file(&part).await;
    return Err("checksum mismatch".into());
  }
  tokio::fs::rename(&part, &final_path).await.map_err(|e| e.to_string())?;
  emit(ch, "done", total, total);
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn file_names() {
    assert!(validate_file_name("Qwen3-4B-Q4_K_M.gguf").is_ok());
    for bad in ["", ".hidden", "a/b", "..", "a..b", "a\\b", "/etc/passwd"] {
      assert!(validate_file_name(bad).is_err(), "{bad}");
    }
  }

  #[test]
  fn status_states() {
    let dir = std::env::temp_dir().join(format!("pt-status-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("a.gguf"), b"12345").unwrap();
    std::fs::write(dir.join("b.gguf.part"), b"123").unwrap();
    let sha = "0".repeat(64);
    let mk = |n: &str, s: u64| ModelFile { name: n.into(), sha256: sha.clone(), size: s };
    let r = status_in(&dir, &[mk("a.gguf", 5), mk("a.gguf", 6), mk("b.gguf", 9), mk("c.gguf", 1)]).unwrap();
    assert_eq!(r[0].state, "present");
    assert_eq!(r[1].state, "missing");
    assert_eq!(r[2].state, "partial");
    assert_eq!(r[2].bytes, 3);
    assert_eq!(r[3].state, "missing");
    let _ = std::fs::remove_dir_all(&dir);
  }
}
