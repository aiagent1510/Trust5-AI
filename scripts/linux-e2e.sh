#!/usr/bin/env bash
# Linux end-to-end check for Trust5.
# Sets up a private headless Chrome for Testing + the system libs it needs
# under /tmp (no root needed), then runs scripts/e2e-linux.mjs against fake
# n8n, Postiz and model servers.
#
# Usage: bash scripts/linux-e2e.sh
# Needs: x86_64 Linux, Node 22+ (Node 24 recommended), curl, unzip, dpkg-deb, apt-get.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHROME_VERSION="159.0.8154.112"
CHROME_DIR="${T5_CHROME_DIR:-/tmp/t5chrome}"
CACHE="${T5_LINUX_CACHE:-/tmp/t5libs}"
LIBROOT="$CACHE/root"
APT_LISTS="$CACHE/apt-lists"
FONT_CONF="$CACHE/fonts.conf"

log() { printf '\n[linux-e2e] %s\n' "$*"; }
die() { printf '\n[linux-e2e] ERROR: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || die "This script is for Linux only."
[ "$(uname -m)" = "x86_64" ] || die "This script needs x86_64 Linux."
command -v node >/dev/null || die "Node.js is not installed."
node -e 'if (typeof WebSocket !== "function" || typeof fetch !== "function") process.exit(1)' \
  || die "Node 22 or newer is needed (for built-in WebSocket and fetch)."
for tool in curl unzip dpkg-deb apt-get; do
  command -v "$tool" >/dev/null || die "Missing tool: $tool"
done

# 1. Chrome for Testing (headless-capable build that still accepts --load-extension)
CHROME_BIN="${CHROME_BIN:-$CHROME_DIR/chrome-linux64/chrome}"
if [ ! -x "$CHROME_BIN" ]; then
  for sys in /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
    if [ -x "$sys" ]; then CHROME_BIN="$sys"; break; fi
  done
fi
if [ ! -x "$CHROME_BIN" ]; then
  log "Downloading Chrome for Testing $CHROME_VERSION into $CHROME_DIR"
  mkdir -p "$CHROME_DIR"
  ZIP="$CHROME_DIR/chrome-linux64.zip"
  URL="https://storage.googleapis.com/chrome-for-testing-public/$CHROME_VERSION/linux64/chrome-linux64.zip"
  curl -fL --retry 3 -o "$ZIP" "$URL" || die "Could not download Chrome from $URL"
  unzip -q -o "$ZIP" -d "$CHROME_DIR" || die "Could not unzip Chrome."
  rm -f "$ZIP"
  CHROME_BIN="$CHROME_DIR/chrome-linux64/chrome"
fi
[ -x "$CHROME_BIN" ] || die "Chrome binary is not runnable: $CHROME_BIN"
log "Chrome: $CHROME_BIN"

# 2. Chrome system libs + fonts, unpacked under /tmp so no root install is needed.
if [ ! -f "$LIBROOT/usr/lib/x86_64-linux-gnu/libnss3.so" ] || [ ! -d "$LIBROOT/usr/share/fonts" ]; then
  log "Downloading Chrome runtime libs and fonts into $LIBROOT"
  mkdir -p "$LIBROOT" "$APT_LISTS/partial" "$CACHE/aptcache/archives/partial"
  APT_OPTS=(
    -o "Dir::State::lists=$APT_LISTS"
    -o "Dir::Cache=$CACHE/aptcache"
    -o "Dir::Cache::archives=$CACHE/aptcache/archives"
    -o "Debug::NoLocking=1"
  )
  if [ -z "$(ls -A "$APT_LISTS" 2>/dev/null | grep -v '^partial$' || true)" ]; then
    apt-get "${APT_OPTS[@]}" -o APT::Get::Download-Only=1 update >/dev/null
  fi
  PKGS=(
    fontconfig fonts-liberation fonts-dejavu-core
    libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64
    libcairo2 libcups2t64 libdbus-1-3 libdrm2 libgbm1 libglib2.0-0t64
    libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1
    libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2
  )
  apt-get "${APT_OPTS[@]}" -y --download-only --reinstall install "${PKGS[@]}" >/dev/null \
    || die "Could not download Chrome libraries with apt-get."
  for deb in "$CACHE/aptcache/archives"/*.deb; do
    dpkg-deb -x "$deb" "$LIBROOT"
  done
fi

cat > "$FONT_CONF" <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>$LIBROOT/usr/share/fonts</dir>
  <cachedir>$CACHE/fontcache</cachedir>
</fontconfig>
EOF

export LD_LIBRARY_PATH="$LIBROOT/usr/lib/x86_64-linux-gnu:$LIBROOT/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export FONTCONFIG_FILE="$FONT_CONF"
export CHROME_BIN

if ! "$CHROME_BIN" --version >/dev/null 2>&1; then
  die "Chrome will not start. Run with bash -x to see why."
fi
log "Running Trust5 Linux E2E against fake n8n, Postiz and model servers"
cd "$ROOT"
exec node scripts/e2e-linux.mjs "$@"
