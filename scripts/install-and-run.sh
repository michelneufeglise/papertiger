#!/usr/bin/env bash
# Install everything papertiger needs on a Mac, build the universal DMG,
# install the app into /Applications and start it.
#
# Usage:
#   scripts/install-and-run.sh               install deps, build DMG, install to /Applications, open app
#   scripts/install-and-run.sh --dev         install deps, then run the app from source (tauri dev)
#   scripts/install-and-run.sh --no-launch   do everything except opening the app at the end
#
# Installs only what is missing: Xcode Command Line Tools, Homebrew (only if Node 22+
# is not present), Node 22+, Rust (rustup) with the macOS targets, and the npm packages.

set -euo pipefail

usage() { sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0; }

DEV=0
LAUNCH=1
for arg in "$@"; do
  case "$arg" in
    --dev) DEV=1 ;;
    --no-launch) LAUNCH=0 ;;
    -h|--help) usage ;;
    *) echo "Unknown option: $arg" >&2; usage ;;
  esac
done

APP_NAME="papertiger"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

log()  { printf '\n==> %s\n' "$*"; }
die()  { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "This script is for macOS only."

# --- 1. Xcode Command Line Tools (git, clang, codesign, lipo, otool, install_name_tool) ---
ensure_clt() {
  if xcode-select -p >/dev/null 2>&1; then
    return
  fi
  log "Installing Xcode Command Line Tools"
  xcode-select --install || true
  die "A macOS dialog asked to install the Command Line Tools. Finish that install, then run this script again."
}

# --- 2. Node 22+ (via Homebrew if missing or too old) ---
node_ok() {
  command -v node >/dev/null 2>&1 && \
    [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]
}

brew_path() {
  if [ -x /opt/homebrew/bin/brew ]; then echo /opt/homebrew/bin/brew
  elif [ -x /usr/local/bin/brew ]; then echo /usr/local/bin/brew
  fi
}

ensure_node() {
  if node_ok; then
    return
  fi
  if [ -z "$(brew_path)" ]; then
    log "Installing Homebrew (needed to install Node 22)"
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  fi
  local brew
  brew="$(brew_path)"
  [ -n "$brew" ] || die "Homebrew was not found after installation."
  eval "$("$brew" shellenv)"
  log "Installing Node 22 (Homebrew)"
  brew install node@22
  brew link --overwrite --force node@22
  node_ok || die "Node 22 or newer is still not available. Check 'node --version'."
}

# --- 3. Rust toolchain + macOS targets (universal build needs both) ---
ensure_rust() {
  if [ -f "$HOME/.cargo/env" ]; then
    # shellcheck disable=SC1091
    . "$HOME/.cargo/env"
  fi
  if ! command -v cargo >/dev/null 2>&1; then
    log "Installing Rust (rustup, stable toolchain)"
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable
    # shellcheck disable=SC1091
    . "$HOME/.cargo/env"
  fi
  command -v rustup >/dev/null 2>&1 || die "cargo is installed without rustup. Install Rust with rustup (https://rustup.rs) and run again."
  log "Adding Rust targets for Apple Silicon and Intel"
  rustup target add aarch64-apple-darwin x86_64-apple-darwin
}

# --- 4. npm packages ---
install_npm() {
  log "Installing npm packages"
  npm ci
}

ensure_clt
ensure_node
ensure_rust
install_npm

if [ "$DEV" -eq 1 ]; then
  log "Starting papertiger from source (tauri dev)"
  exec npm run tauri dev
fi

# --- 5. Build the universal DMG (also stages the llama.cpp engine) ---
log "Building the universal DMG (this takes a while)"
npm run build:mac

VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version")"
DMG="$ROOT/dist-release/${APP_NAME}_${VERSION}_universal.dmg"
[ -f "$DMG" ] || die "DMG not found at $DMG"

# --- 6. Install the app into /Applications ---
APP_BUILT="$ROOT/src-tauri/target/universal-apple-darwin/release/bundle/macos/${APP_NAME}.app"
[ -d "$APP_BUILT" ] || die "Built app not found at $APP_BUILT"

DEST_DIR="/Applications"
if [ ! -w "$DEST_DIR" ]; then
  DEST_DIR="$HOME/Applications"
  mkdir -p "$DEST_DIR"
  echo "/Applications is not writable for this user; installing into $DEST_DIR instead."
fi

log "Installing ${APP_NAME}.app into $DEST_DIR"
rm -rf "$DEST_DIR/${APP_NAME}.app"
ditto "$APP_BUILT" "$DEST_DIR/${APP_NAME}.app"

echo
echo "DMG:      $DMG"
echo "App:      $DEST_DIR/${APP_NAME}.app"

# --- 7. Start the app ---
if [ "$LAUNCH" -eq 1 ]; then
  log "Starting papertiger"
  open "$DEST_DIR/${APP_NAME}.app"
fi
