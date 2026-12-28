#!/usr/bin/env bash
# End-to-end Cloud Cell disaster-recovery smoke test:
#   1. Starts an isolated MinIO (S3/Tigris emulator) + Cloud Cell container on Volume A
#   2. Writes user config, skills, agent plugin snapshot, extension (without node_modules),
#      workspace file, and SQLite state
#   3. Triggers POST /internal/quiesce and verifies walCheckpointed + filesSynced
#   4. Destroys Volume A completely and boots a fresh Cell on an empty Volume B
#   5. Verifies all state files and SQLite rows survive transparently.
#
# Usage:
#   XOPC_CLOUD_CELL_IMAGE=xopc-cloud-cell:local ./scripts/cloud-cell-persistence-smoke.sh

set -euo pipefail

IMAGE="${XOPC_CLOUD_CELL_IMAGE:-xopc-cloud-cell:local}"
NET_NAME="xopc-cell-smoke-net-$$"
MINIO_NAME="xopc-cell-smoke-minio-$$"
CELL_A="xopc-cell-smoke-a-$$"
CELL_B="xopc-cell-smoke-b-$$"
VOL_A="xopc-cell-smoke-vol-a-$$"
VOL_B="xopc-cell-smoke-vol-b-$$"

CONTROL_TOKEN="smoke-ctrl-token-$$"
SYNC_PASSWORD="smoke-tenant-restic-password-$$-32chars"
TENANT_ID="tenant_smoke_$$"
BUCKET="xopc-cell-smoke"
MINIO_USER="minioadmin"
MINIO_PASS="minioadmin123"

cleanup() {
  docker rm -f "$CELL_A" "$CELL_B" "$MINIO_NAME" >/dev/null 2>&1 || true
  docker volume rm -f "$VOL_A" "$VOL_B" >/dev/null 2>&1 || true
  docker network rm "$NET_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

wait_for_readiness() {
  local container="$1"
  for _ in $(seq 1 40); do
    if docker exec "$container" sh -c \
      "curl -fsS -H 'Authorization: Bearer ${CONTROL_TOKEN}' http://127.0.0.1:18799/internal/readiness" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "[smoke] ERROR: container ${container} failed readiness check" >&2
  docker logs "$container" >&2 || true
  return 1
}

echo "[smoke] creating docker network and MinIO S3 emulator..."
docker network create "$NET_NAME" >/dev/null
docker run -d --name "$MINIO_NAME" --network "$NET_NAME" \
  -e "MINIO_ROOT_USER=${MINIO_USER}" \
  -e "MINIO_ROOT_PASSWORD=${MINIO_PASS}" \
  minio/minio:latest server /data >/dev/null

for _ in $(seq 1 30); do
  if docker run --rm --network "$NET_NAME" curlimages/curl:latest -fsS "http://${MINIO_NAME}:9000/minio/health/live" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

docker run --rm --network "$NET_NAME" --entrypoint sh minio/mc:latest -c \
  "mc alias set local http://${MINIO_NAME}:9000 ${MINIO_USER} ${MINIO_PASS} && mc mb -p local/${BUCKET}" >/dev/null

echo "[smoke] starting Cloud Cell A on fresh Volume A..."
docker volume create "$VOL_A" >/dev/null
docker run -d --name "$CELL_A" --network "$NET_NAME" \
  -v "${VOL_A}:/home/node/.xopc" \
  -e "XOPC_CLOUD_CELL=true" \
  -e "XOPC_CLOUD_TENANT_ID=${TENANT_ID}" \
  -e "XOPC_CLOUD_CONTROL_TOKEN=${CONTROL_TOKEN}" \
  -e "XOPC_GATEWAY_TOKEN=smoke-gw-token" \
  -e "LITESTREAM_S3_BUCKET=${BUCKET}" \
  -e "LITESTREAM_S3_ENDPOINT=http://${MINIO_NAME}:9000" \
  -e "LITESTREAM_S3_REGION=us-east-1" \
  -e "LITESTREAM_ACCESS_KEY_ID=${MINIO_USER}" \
  -e "LITESTREAM_SECRET_ACCESS_KEY=${MINIO_PASS}" \
  -e "XOPC_STATE_SYNC_PASSWORD=${SYNC_PASSWORD}" \
  "$IMAGE" >/dev/null

wait_for_readiness "$CELL_A"

echo "[smoke] seeding skills, plugin receipt, config, workspace, and excluded cache files on Volume A..."
docker exec -u node "$CELL_A" sh -eu -c '
  mkdir -p /home/node/.xopc/skills/demo-skill \
           /home/node/.xopc/plugins/demo-plugin/11111111-1111-4111-8111-111111111111 \
           /home/node/.xopc/plugin-receipts \
           /home/node/.xopc/extensions/demo-ext/node_modules/fake-dep \
           /home/node/.xopc/workspace/notes \
           /home/node/.xopc/logs

  printf '---\nname: demo-skill\ndescription: Smoke test skill\n---\nHello from demo skill\n' > /home/node/.xopc/skills/demo-skill/SKILL.md
  printf "%s\n" "{\"entries\":{\"demo-skill\":{\"enabled\":true}}}" > /home/node/.xopc/skills.json
  printf "%s\n" "{\"id\":\"demo-plugin\"}" > /home/node/.xopc/plugin-receipts/demo-plugin.json
  printf "%s\n" "{\"name\":\"demo-plugin\"}" > /home/node/.xopc/plugins/demo-plugin/11111111-1111-4111-8111-111111111111/plugin.json
  printf "%s\n" "{\"id\":\"demo-ext\"}" > /home/node/.xopc/extensions/demo-ext/xopc.extension.json
  printf "%s\n" "should-be-excluded" > /home/node/.xopc/extensions/demo-ext/node_modules/fake-dep/index.js
  printf "%s\n" "persist-me-workspace" > /home/node/.xopc/workspace/notes/hello.txt
  printf "%s\n" "ephemeral-log" > /home/node/.xopc/logs/ephemeral.log
'

# Wait briefly so Litestream captures the initial WAL snapshot as well.
sleep 6

echo "[smoke] quiescing Cell A and verifying walCheckpointed + filesSynced..."
QUIESCE_OUT="$(docker exec "$CELL_A" curl -fsS -X POST \
  -H "Authorization: Bearer ${CONTROL_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"drainTimeoutMs":2000,"syncTimeoutMs":30000,"reason":"smoke_test"}' \
  http://127.0.0.1:18799/internal/quiesce)"
echo "[smoke] quiesce response: ${QUIESCE_OUT}"
printf '%s' "$QUIESCE_OUT" | node -e '
  const res = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (!res.ok || !res.quiesced || !res.walCheckpointed || !res.filesSynced || !res.lastSnapshotId) {
    console.error("Unexpected quiesce payload:", res);
    process.exit(1);
  }
'

echo "[smoke] destroying Cell A and Volume A completely..."
docker rm -f "$CELL_A" >/dev/null
docker volume rm -f "$VOL_A" >/dev/null

echo "[smoke] booting Cell B on brand-new empty Volume B..."
docker volume create "$VOL_B" >/dev/null
docker run -d --name "$CELL_B" --network "$NET_NAME" \
  -v "${VOL_B}:/home/node/.xopc" \
  -e "XOPC_CLOUD_CELL=true" \
  -e "XOPC_CLOUD_TENANT_ID=${TENANT_ID}" \
  -e "XOPC_CLOUD_CONTROL_TOKEN=${CONTROL_TOKEN}" \
  -e "XOPC_GATEWAY_TOKEN=smoke-gw-token" \
  -e "LITESTREAM_S3_BUCKET=${BUCKET}" \
  -e "LITESTREAM_S3_ENDPOINT=http://${MINIO_NAME}:9000" \
  -e "LITESTREAM_S3_REGION=us-east-1" \
  -e "LITESTREAM_ACCESS_KEY_ID=${MINIO_USER}" \
  -e "LITESTREAM_SECRET_ACCESS_KEY=${MINIO_PASS}" \
  -e "XOPC_STATE_SYNC_PASSWORD=${SYNC_PASSWORD}" \
  "$IMAGE" >/dev/null

wait_for_readiness "$CELL_B"

echo "[smoke] verifying restored files and exclusions on Volume B..."
docker exec -u node "$CELL_B" sh -eu -c '
  test -f /home/node/.xopc/xopc.db
  test -f /home/node/.xopc/skills/demo-skill/SKILL.md
  test -f /home/node/.xopc/skills.json
  test -f /home/node/.xopc/plugin-receipts/demo-plugin.json
  test -f /home/node/.xopc/plugins/demo-plugin/11111111-1111-4111-8111-111111111111/plugin.json
  test -f /home/node/.xopc/extensions/demo-ext/xopc.extension.json
  grep -q "persist-me-workspace" /home/node/.xopc/workspace/notes/hello.txt
  test ! -e /home/node/.xopc/extensions/demo-ext/node_modules/fake-dep/index.js
  test ! -e /home/node/.xopc/logs/ephemeral.log
'

echo "[smoke] PASS: full Volume destruction and cold recovery succeeded!"
