#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf /tmp/t5import
mkdir -p /tmp/t5import
cat tmpfiles/t5-190.p00 tmpfiles/t5-190.p01 tmpfiles/t5-190.p02 tmpfiles/t5-190.p03 tmpfiles/t5-190.p04 tmpfiles/t5-190.p05 tmpfiles/t5-190.p06 tmpfiles/t5-190.p07 tmpfiles/t5-190.p08 tmpfiles/t5-190.p09 tmpfiles/t5-190.p10 tmpfiles/t5-190.p11 tmpfiles/t5-190.p12 tmpfiles/t5-190.p13 tmpfiles/t5-190.p14 tmpfiles/t5-190.p15 > /tmp/t5import/patch.br
node tmpfiles/t5-unpack-190.mjs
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
git switch -C trust5/import-190
git rm -q tmpfiles/t5-190.p00 tmpfiles/t5-190.p01 tmpfiles/t5-190.p02 tmpfiles/t5-190.p03 tmpfiles/t5-190.p04 tmpfiles/t5-190.p05 tmpfiles/t5-190.p06 tmpfiles/t5-190.p07 tmpfiles/t5-190.p08 tmpfiles/t5-190.p09 tmpfiles/t5-190.p10 tmpfiles/t5-190.p11 tmpfiles/t5-190.p12 tmpfiles/t5-190.p13 tmpfiles/t5-190.p14 tmpfiles/t5-190.p15 tmpfiles/t5-apply-190.sh tmpfiles/t5-unpack-190.mjs .github/workflows/t5-import-1-9-0.yml
git add -- START-HERE.txt apps/extension/manifest.json manifest.json package.json package-lock.json versions.lock.json src tests
if git diff --cached --quiet; then echo "no staged changes"; exit 1; fi
git commit -m "Release v1.9.0: tidy Settings rail and groups, Colab and Kaggle Find server"
git push origin "HEAD:refs/heads/trust5/import-190"
