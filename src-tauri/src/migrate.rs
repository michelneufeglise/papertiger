//! One-time move of the app data folder from the old placeholder identifier
//! (`com.tauri.dev`) to `app.papertiger`. Never overwrites, never panics.

use std::fs;
use std::path::Path;

#[derive(Debug, PartialEq, Eq)]
pub enum MigrateOutcome {
  /// The old folder does not exist.
  NothingToDo,
  /// The whole old folder was renamed to the new location.
  Renamed,
  /// Both existed; this many files were moved across.
  Merged(usize),
}

fn move_if_absent(from: &Path, to: &Path) -> Result<bool, String> {
  if to.exists() {
    return Ok(false);
  }
  fs::rename(from, to).map_err(|e| format!("{}: {e}", from.display()))?;
  Ok(true)
}

pub fn migrate_dirs(old: &Path, new: &Path) -> Result<MigrateOutcome, String> {
  if !old.is_dir() {
    return Ok(MigrateOutcome::NothingToDo);
  }
  if !new.exists() {
    if let Some(parent) = new.parent() {
      fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(old, new).map_err(|e| e.to_string())?;
    return Ok(MigrateOutcome::Renamed);
  }

  let mut moved = 0;
  let old_models = old.join("models");
  if old_models.is_dir() {
    let new_models = new.join("models");
    fs::create_dir_all(&new_models).map_err(|e| e.to_string())?;
    let entries = fs::read_dir(&old_models).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
      let name = entry.file_name().to_string_lossy().into_owned();
      if !(name.ends_with(".gguf") || name.ends_with(".gguf.part")) || !entry.path().is_file() {
        continue;
      }
      match move_if_absent(&entry.path(), &new_models.join(&name)) {
        Ok(true) => moved += 1,
        Ok(false) => {}
        Err(e) => log::warn!("legacy data move skipped a file: {e}"),
      }
    }
  }
  let old_sources = old.join("sources.json");
  if old_sources.is_file() {
    match move_if_absent(&old_sources, &new.join("sources.json")) {
      Ok(true) => moved += 1,
      Ok(false) => {}
      Err(e) => log::warn!("legacy data move skipped sources.json: {e}"),
    }
  }
  Ok(MigrateOutcome::Merged(moved))
}

/// Resolve the old folder next to the new one and migrate. Logs only.
pub fn migrate_legacy_data_dir(app: &tauri::AppHandle) {
  use tauri::Manager;
  let Ok(new) = app.path().app_data_dir() else { return };
  let Some(parent) = new.parent() else { return };
  let old = parent.join("com.tauri.dev");
  match migrate_dirs(&old, &new) {
    Ok(MigrateOutcome::NothingToDo) => {}
    Ok(o) => log::info!("legacy data folder migrated: {o:?}"),
    Err(e) => log::warn!("legacy data folder migration failed: {e}"),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn scratch(tag: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("papertiger-migrate-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
  }

  #[test]
  fn missing_old_does_nothing() {
    let base = scratch("missing");
    let out = migrate_dirs(&base.join("old"), &base.join("new")).unwrap();
    assert_eq!(out, MigrateOutcome::NothingToDo);
    assert!(!base.join("new").exists());
    let _ = fs::remove_dir_all(&base);
  }

  #[test]
  fn renames_whole_folder() {
    let base = scratch("rename");
    let old = base.join("old");
    fs::create_dir_all(old.join("models")).unwrap();
    fs::write(old.join("models/a.gguf"), "A").unwrap();
    fs::write(old.join("sources.json"), "[]").unwrap();
    let out = migrate_dirs(&old, &base.join("deep/new")).unwrap();
    assert_eq!(out, MigrateOutcome::Renamed);
    assert!(!old.exists());
    assert_eq!(fs::read_to_string(base.join("deep/new/models/a.gguf")).unwrap(), "A");
    assert!(base.join("deep/new/sources.json").exists());
    let _ = fs::remove_dir_all(&base);
  }

  #[test]
  fn merge_never_overwrites() {
    let base = scratch("merge");
    let (old, new) = (base.join("old"), base.join("new"));
    fs::create_dir_all(old.join("models")).unwrap();
    fs::create_dir_all(new.join("models")).unwrap();
    fs::write(old.join("models/a.gguf"), "old-a").unwrap();
    fs::write(old.join("models/b.gguf"), "old-b").unwrap();
    fs::write(old.join("models/c.gguf.part"), "old-c").unwrap();
    fs::write(old.join("models/notes.txt"), "keep").unwrap();
    fs::write(old.join("sources.json"), "old-src").unwrap();
    fs::write(new.join("models/a.gguf"), "new-a").unwrap();
    fs::write(new.join("sources.json"), "new-src").unwrap();

    let out = migrate_dirs(&old, &new).unwrap();
    assert_eq!(out, MigrateOutcome::Merged(2));
    assert_eq!(fs::read_to_string(new.join("models/a.gguf")).unwrap(), "new-a");
    assert_eq!(fs::read_to_string(new.join("models/b.gguf")).unwrap(), "old-b");
    assert_eq!(fs::read_to_string(new.join("models/c.gguf.part")).unwrap(), "old-c");
    assert_eq!(fs::read_to_string(new.join("sources.json")).unwrap(), "new-src");
    assert!(old.join("models/a.gguf").exists());
    assert!(old.join("models/notes.txt").exists());
    assert!(!new.join("models/notes.txt").exists());
    let _ = fs::remove_dir_all(&base);
  }
}
