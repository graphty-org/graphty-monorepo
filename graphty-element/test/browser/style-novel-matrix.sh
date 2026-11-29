#!/usr/bin/env bash
# Run one shard of the novel style sweep (issue #10370), or its self-check with no arguments.
#   test/browser/style-novel-matrix.sh [<shard index> <shard count> [results dir]]
# Holds one of the four machine-wide browser slots while Chromium runs, and copies shard-<i>.json (and the PNGs
# of failing cases) into the results dir. VITE_STYLE_CASES=<id,id>, VITE_STYLE_PILOT=<n> or VITE_STYLE_LIMIT=<n>
# narrow the shard. WebGPU cases need GRAPHTY_BROWSER_GPU set and the repository's GPU lock (tools/README.md).
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
repo=$(cd "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)/.." && pwd)
slots=${STYLE_SLOT_DIR:-$repo/tmp/style-sweep}
mkdir -p "$slots"
cd "$here"
if [ $# -eq 0 ]; then
  run() { FC_FONTATIONS=1 ../tools/low-priority.sh pnpm exec vitest run --project=browser test/browser/style-novel-matrix.test.ts ${VITEST_ARGS:-}; }
else
  index=${1:?shard index}
  count=${2:?shard count}
  results=${3:-$repo/tmp/style-novel/results}
  out="tmp/style-novel/shard-$index"
  mkdir -p "$results"
  rm -rf "$out"
  run() {
    local status=0
    FC_FONTATIONS=1 VITE_STYLE_SHARD="$index" VITE_STYLE_SHARDS="$count" VITE_STYLE_OUT="$out" \
      VITE_STYLE_RESULTS_DIR="$results" ../tools/low-priority.sh pnpm exec vitest run --project=browser \
      test/browser/style-novel-matrix.test.ts || status=$?
    # the results so far are copied even when vitest failed, and its exit status is the shard's
    mkdir -p "$results/png"
    cp "$out/shard-$index.json" "$results/shard-$index.json" || { [ "$status" -ne 0 ] || status=1; }
    if [ -d "$out/png" ]; then cp "$out"/png/*.png "$results/png/" 2>/dev/null || true; fi
    echo "results: $results/shard-$index.json"
    return "$status"
  }
fi
while :; do
  for slot in 1 2 3 4; do
    exec {fd}>"$slots/browser-slot-$slot.lock"
    if flock -n "$fd"; then
      set +e; run; status=$?; set -e
      flock -u "$fd"
      exit "$status"
    fi
    exec {fd}>&-
  done
  # every slot is taken: block on slot 1 until it frees, then try all four again
  flock "$slots/browser-slot-1.lock" true
done
