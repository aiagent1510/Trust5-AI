#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf /tmp/t5import
mkdir -p /tmp/t5import
cat tmpfiles/t5-170.p00 tmpfiles/t5-170.p01 tmpfiles/t5-170.p02 tmpfiles/t5-170.p03 tmpfiles/t5-170.p04 tmpfiles/t5-170.p05 tmpfiles/t5-170.p06 tmpfiles/t5-170.p07 tmpfiles/t5-170.p08 tmpfiles/t5-170.p09 tmpfiles/t5-170.p10 tmpfiles/t5-170.p11 tmpfiles/t5-170.p12 tmpfiles/t5-170.p13 tmpfiles/t5-170.p14 tmpfiles/t5-170.p15 tmpfiles/t5-170.p16 tmpfiles/t5-170.p17 tmpfiles/t5-170.p18 tmpfiles/t5-170.p19 > /tmp/t5import/patch.br
node tmpfiles/t5-unpack-170.mjs
rm -f apps/extension/manifest.json tests/remote.test.js tools/github-builder/README.md tools/github-builder/agent.mjs tools/github-builder/policy.mjs tools/github-builder/policy.test.mjs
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
git switch -c trust5/import-170
git add -- src tests tools/github-builder manifest.json apps/extension/manifest.json package.json package-lock.json versions.lock.json START-HERE.txt
if git diff --cached --quiet; then echo "no staged changes"; exit 1; fi
git commit -m "Release v1.7.0: Developer mode, self-dev tests and Telegram test buttons"
git push origin "HEAD:refs/heads/trust5/import-170"
