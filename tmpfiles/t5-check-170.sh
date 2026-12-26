#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p /tmp/t5import
cat tmpfiles/t5-170.p00 tmpfiles/t5-170.p01 tmpfiles/t5-170.p02 tmpfiles/t5-170.p03 tmpfiles/t5-170.p04 tmpfiles/t5-170.p05 tmpfiles/t5-170.p06 tmpfiles/t5-170.p07 tmpfiles/t5-170.p08 tmpfiles/t5-170.p09 tmpfiles/t5-170.p10 tmpfiles/t5-170.p11 tmpfiles/t5-170.p12 tmpfiles/t5-170.p13 tmpfiles/t5-170.p14 tmpfiles/t5-170.p15 tmpfiles/t5-170.p16 tmpfiles/t5-170.p17 tmpfiles/t5-170.p18 tmpfiles/t5-170.p19 > /tmp/t5import/patch.br
echo assembled
