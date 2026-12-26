#!/usr/bin/env bash
# Build the Trust5 local Windows package on Linux or macOS.
#
# Output in OUT_DIR:
#   Trust5-Setup-<version>.exe      per-user Windows installer (NSIS)
#   trust5-ai-local-v<version>.zip  portable local helper package
#   trust5-v<version>-chrome.zip    Chrome Web Store / unpacked extension ZIP
#
# Usage: scripts/build-local-setup.sh <version> [out-dir]
#   MAKENSIS=/path/to/makensis   NSIS compiler (default: makensis)
#   NODE_WIN_VERSION=26.15.1     Node.js runtime bundled in the EXE
#   NODE_WIN_ARCH=x64            Node.js runtime architecture
#   WEBSTORE_URL=https://...     Store page the installer opens (set it to ""
#                                to build the unpacked-only installer)
#
# The Chrome Web Store ZIP is made without the manifest "key" field: the store
# item has its own id (kephadopoalnodjmibogekilhfcoahbg). The local extension
# folder keeps "key" so the unpacked fallback id stays fixed.
# Never copies .env, builtin-key.json or .service-data into any output.
set -euo pipefail

if [ "${1:-}" = "" ]; then
  echo "usage: $0 <version> [out-dir]" >&2
  exit 2
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$1"
OUT_DIR="${2:-dist}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
cd "$ROOT"

VERSION="$VERSION" node -e '
const fs = require("node:fs");
for (const f of ["package.json", "manifest.json"]) {
  const v = JSON.parse(fs.readFileSync(f, "utf8")).version;
  if (v !== process.env.VERSION) {
    console.error(`${f} version ${v} does not match ${process.env.VERSION}`);
    process.exit(1);
  }
}
'

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PAYLOAD="$WORK/payload"
EXT="$WORK/extension"
mkdir -p "$PAYLOAD" "$EXT"

ROOT_FILES=(
  Install-Trust5.ps1 Install-Trust5.cmd Start-Trust5.cmd Scan-Trust5.cmd
  Stop-Trust5.ps1 Trust5-Startup.cmd Trust5-Native-Host.cmd Trust5-Bridge-Host.cmd
  install-bridge.cmd Run-Helper-Hidden.vbs Run-Scan-Hidden.vbs START-HERE.txt
  LICENSE LICENSE-APACHE-2.0 THIRD_PARTY_NOTICES.md manifest.json package.json
  package-lock.json versions.lock.json .env.example
)
cp "${ROOT_FILES[@]}" "$PAYLOAD/"

for d in src icons agent brand docs service platform bench; do
  cp -R "$d" "$PAYLOAD/$d"
done
mkdir -p "$PAYLOAD/tools"
for f in connect-tools.mjs extension-id.mjs rotate-router-key.mjs setup-local-ai.mjs start-local-ai.mjs bench.mjs; do
  cp "tools/$f" "$PAYLOAD/tools/$f"
done
cp -R tools/free-llm-router "$PAYLOAD/tools/free-llm-router"
cp -R tools/trust5-companion "$PAYLOAD/tools/trust5-companion"
cp -R tools/api-anything "$PAYLOAD/tools/api-anything"
# api-anything and its dependencies live in the Companion. They are copied
# after the cleanup loop below so the installed helper has them offline.
COMPANION_MODULES_SRC="$ROOT/tools/trust5-companion/node_modules"
if [ ! -d "$COMPANION_MODULES_SRC/api-anything" ]; then
  echo "tools/trust5-companion/node_modules/api-anything is missing. Run: cd tools/trust5-companion && npm ci" >&2
  exit 1
fi

cp LICENSE README.md THIRD_PARTY_NOTICES.md "$EXT/"
cp -R src icons docs licenses "$EXT/"
node -e '
const fs = require("node:fs");
const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
delete m.key;
fs.writeFileSync(process.argv[1], JSON.stringify(m, null, 2) + "\n");
' "$EXT/manifest.json"
if grep -q '"key"' "$EXT/manifest.json"; then
  echo "The store manifest still has a key. Nothing was built." >&2
  exit 1
fi
cp -R "$EXT" "$PAYLOAD/extension"
# The local folder (Load unpacked fallback) keeps the key for a stable id.
cp manifest.json "$PAYLOAD/extension/manifest.json"

# Remove local secrets, logs and dependencies from every copy, including the
# separate extension staging folder used for the Chrome ZIP.
for dir in "$PAYLOAD" "$EXT"; do
  find "$dir" -name 'node_modules' -prune -exec rm -rf {} +
  find "$dir" -name '.service-data' -prune -exec rm -rf {} +
  find "$dir" -type f \( -name '.env' -o -name 'builtin-key.json' -o -name '*.log' -o -name '.env.*' \) ! -name '.env.example' -delete
  if find "$dir" -type f \( -name '.env' -o -name 'builtin-key.json' \) | grep -q .; then
    echo "A secret file was found in the build files. Nothing was built." >&2
    exit 1
  fi
done

# Companion dependencies for api-anything (production tree, no .bin shims).
rm -rf "$PAYLOAD/tools/trust5-companion/node_modules"
mkdir -p "$PAYLOAD/tools/trust5-companion/node_modules"
cp -R "$COMPANION_MODULES_SRC/." "$PAYLOAD/tools/trust5-companion/node_modules/"
rm -rf "$PAYLOAD/tools/trust5-companion/node_modules/.bin" "$PAYLOAD/tools/trust5-companion/node_modules/.package-lock.json"
if find "$PAYLOAD/tools/trust5-companion/node_modules" -type f \( -name '.env' -o -name 'builtin-key.json' \) | grep -q .; then
  echo "A secret file was found in the Companion dependencies. Nothing was built." >&2
  exit 1
fi

rm -f "$OUT_DIR/trust5-ai-local-v$VERSION.zip" "$OUT_DIR/trust5-v$VERSION-chrome.zip" "$OUT_DIR/Trust5-Setup-$VERSION.exe"
(cd "$PAYLOAD" && zip -q -r -X "$OUT_DIR/trust5-ai-local-v$VERSION.zip" .)
(cd "$EXT" && zip -q -r -X "$OUT_DIR/trust5-v$VERSION-chrome.zip" .)

NODE_WIN_VERSION="${NODE_WIN_VERSION:-26.15.1}"
NODE_WIN_ARCH="${NODE_WIN_ARCH:-x64}"
NODE_ZIP="node-v$NODE_WIN_VERSION-win-$NODE_WIN_ARCH.zip"
NODE_BASE="https://nodejs.org/dist/v$NODE_WIN_VERSION"
curl -fsSL --retry 3 -o "$WORK/SHASUMS256.txt" "$NODE_BASE/SHASUMS256.txt"
NODE_SHA="$(awk -v n="$NODE_ZIP" '$2 == n { print $1; exit }' "$WORK/SHASUMS256.txt")"
if [ -z "$NODE_SHA" ]; then
  echo "nodejs.org has no checksum entry for $NODE_ZIP. Nothing else was built." >&2
  exit 1
fi
curl -fsSL --retry 3 -o "$WORK/$NODE_ZIP" "$NODE_BASE/$NODE_ZIP"
echo "$NODE_SHA  $WORK/$NODE_ZIP" | sha256sum -c - >/dev/null
unzip -q "$WORK/$NODE_ZIP" -d "$WORK/node"
NODE_DIR="$WORK/node/node-v$NODE_WIN_VERSION-win-$NODE_WIN_ARCH"
mkdir -p "$PAYLOAD/runtime/node"
cp "$NODE_DIR/node.exe" "$PAYLOAD/runtime/node/node.exe"
if [ -f "$NODE_DIR/LICENSE" ]; then cp "$NODE_DIR/LICENSE" "$PAYLOAD/runtime/node/LICENSE"; fi

STORE_URL="${WEBSTORE_URL-https://chromewebstore.google.com/detail/kephadopoalnodjmibogekilhfcoahbg}"
MAKENSIS="${MAKENSIS:-makensis}"
if ! command -v "$MAKENSIS" >/dev/null 2>&1; then
  echo "The ZIP packages are in $OUT_DIR." >&2
  echo "makensis was not found. Install NSIS or set MAKENSIS to build the Setup EXE." >&2
  exit 1
fi
MAKENSIS_ARGS=(-V2 -DAppVersion="$VERSION" -DPayloadDir="$PAYLOAD" -DOutputDir="$OUT_DIR")
if [ -n "$STORE_URL" ]; then MAKENSIS_ARGS+=("-DWebStoreUrl=$STORE_URL"); fi
"$MAKENSIS" "${MAKENSIS_ARGS[@]}" "$ROOT/platform/installer/Trust5-Local-Setup.nsi"

echo "Built Trust5 $VERSION:"
(cd "$OUT_DIR" && sha256sum "Trust5-Setup-$VERSION.exe" "trust5-ai-local-v$VERSION.zip" "trust5-v$VERSION-chrome.zip")
