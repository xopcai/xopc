#!/usr/bin/env bash
# Run from the repository root. Only use the official disposable Reddit fixture account.
# bash scripts/browser-benchmark/webarena-regression.sh MODEL OUTPUT_DIR [ROUNDS] [core|extended|holdout]
set -euo pipefail
umask 077

model=${1:?Pass a model ref}
output=${2:?Pass a new output directory}
rounds=${3:-3}
: "${WEBARENA_REDDIT_AUTO_LOGIN:?Set the fixture account before running}"
[[ "$rounds" =~ ^[1-9][0-9]?$ ]] || { echo 'Expected 1 to 99 rounds' >&2; exit 2; }
[[ -f scripts/browser-benchmark/webarena-verified.mts ]] || { echo 'Run from the repository root' >&2; exit 2; }
mkdir -p "$(dirname "$output")"
mkdir "$output"
digest=sha256:0594908059a03e5f610005689440a95c05e776e734006197c7b1eba12734cb46
# Use separate fixtures so writes in the expansion cannot affect the historical suite.
case "${4:-core}" in
  core) tasks=(27 399 405 582 596 67) ;;
  extended) tasks=(29 69 409 600 630 714) ;;
  holdout) tasks=(68 410 625 640) ;;
  *) echo 'Expected core, extended or holdout' >&2; exit 2 ;;
esac
args=()
for id in "${tasks[@]}"; do args+=(--task "$id"); done

run_round() (
  local round=$1 guest origin
  guest=$(docker run --rm -d --init --platform linux/amd64 -p 127.0.0.1::80 "am1n3e/webarena-verified-reddit@$digest") || exit 2
  trap 'docker stop -t 2 "$guest" >/dev/null' EXIT
  origin="http://$(docker port "$guest" 80/tcp)" || exit 2
  for ((attempt=0; attempt<45; attempt++)); do
    if curl -fsS --max-time 2 "$origin/" >/dev/null 2>&1; then break; fi
    sleep 1
  done
  ((attempt < 45)) || { echo 'Reddit fixture failed to start' >&2; exit 2; }
  node --import tsx scripts/browser-benchmark/webarena-verified.mts \
    --origin "$origin" --image-digest "$digest" --surface xopc --model "$model" \
    --output "$output/round-$round" "${args[@]}"
)

failed=0
for ((round=1; round<=rounds; round++)); do
  echo "Round $round/$rounds"
  run_round "$round" || {
    # A scored failure must not prevent the remaining rounds from running.
    node -e 'const r=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8")); if (r.rows.length !== r.taskIds.length) process.exit(2)' \
      "$output/round-$round/report.json" || exit 2
    failed=1
  }
done
exit "$failed"
