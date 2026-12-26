#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf /tmp/t5import
mkdir -p /tmp/t5import
cat tmpfiles/t5-180.p00 tmpfiles/t5-180.p01 tmpfiles/t5-180.p02 tmpfiles/t5-180.p03 tmpfiles/t5-180.p04 tmpfiles/t5-180.p05 > /tmp/t5import/patch.br
node tmpfiles/t5-unpack-180.mjs
git apply --check /tmp/t5import/patch
git apply /tmp/t5import/patch
git status --short
(cd tools/trust5-companion && npm ci --omit=dev --no-audit --no-fund)
npm test
node --test tools/trust5-companion/src/*.test.cjs
node --test tools/github-builder/*.test.mjs
node scripts/verify-pins.mjs
git config user.name "Trust5 release bot"
git config user.email "actions@users.noreply.github.com"
git switch -c trust5/import-180
git add -- README.md START-HERE.txt apps/extension/manifest.json manifest.json package.json package-lock.json versions.lock.json src tests
if git diff --cached --quiet; then echo "no staged changes"; exit 1; fi
git commit -m "Release v1.8.0: visible version badge, faster update checks and GitHub feed fix"
git push origin "HEAD:refs/heads/trust5/import-180"
