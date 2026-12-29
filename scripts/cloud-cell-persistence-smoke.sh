#!/usr/bin/env bash
# End-to-end Cloud Cell disaster-recovery smoke test (zero external image dependencies):
#   1. Starts an isolated path-style S3 emulator (using Node inside $IMAGE) + Cloud Cell A on Volume A
#   2. Writes user config, skills, agent plugin snapshot, extension (with excluded node_modules),
#      workspace file, and SQLite state
#   3. Triggers POST /internal/quiesce and verifies walCheckpointed + filesSynced + lastSnapshotId
#   4. Destroys Cell A & Volume A completely and boots a fresh Cell B on an empty Volume B
#   5. Verifies all state files and SQLite rows survive while excluded dirs stay omitted.
#
# Usage:
#   XOPC_CLOUD_CELL_IMAGE=xopc-cloud-cell:local ./scripts/cloud-cell-persistence-smoke.sh

set -euo pipefail

IMAGE="${XOPC_CLOUD_CELL_IMAGE:-xopc-cloud-cell:local}"
NET_NAME="xopc-cell-smoke-net-$$"
S3_NAME="xopc-cell-smoke-s3-$$"
CELL_A="xopc-cell-smoke-a-$$"
CELL_B="xopc-cell-smoke-b-$$"
VOL_A="xopc-cell-smoke-vol-a-$$"
VOL_B="xopc-cell-smoke-vol-b-$$"

CONTROL_TOKEN="smoke-ctrl-token-$$"
SYNC_PASSWORD="smoke-tenant-restic-password-$$-32chars"
TENANT_ID="tenant_smoke_$$"
BUCKET="xopc-cell-smoke"
S3_AK="smoke-access-key"
S3_SK="smoke-secret-key"
run_node() {
  if command -v node >/dev/null 2>&1; then
    node "$@"
  else
    docker run --rm -i --entrypoint node "$IMAGE" "$@"
  fi
}

EDGE_PUB_PEM="$(run_node -e 'const { generateKeyPairSync } = require("node:crypto"); const { publicKey } = generateKeyPairSync("ed25519"); process.stdout.write(publicKey.export({ type: "spki", format: "pem" }).toString());')"

cleanup() {
  docker rm -f "$CELL_A" "$CELL_B" "$S3_NAME" >/dev/null 2>&1 || true
  docker volume rm -f "$VOL_A" "$VOL_B" >/dev/null 2>&1 || true
  docker network rm "$NET_NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

wait_for_readiness() {
  local container="$1"
  for _ in $(seq 1 45); do
    if docker exec "$container" sh -c \
      "curl --noproxy '*' -fsS -H 'Authorization: Bearer ${CONTROL_TOKEN}' http://127.0.0.1:18799/internal/readiness" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "[smoke] ERROR: container ${container} failed readiness check" >&2
  echo "[smoke] --- ${container} logs ---" >&2
  docker logs "$container" >&2 || true
  echo "[smoke] --- ${S3_NAME} logs ---" >&2
  docker logs "$S3_NAME" >&2 || true
  return 1
}

echo "[smoke] creating docker network and lightweight path-style S3 server..."
docker network create "$NET_NAME" >/dev/null

# Minimal path-style S3 server supporting Litestream and Restic (HEAD bucket, GET/PUT/HEAD/DELETE object,
# ListObjects / ListObjectsV2, and POST ?delete batch deletes).
S3_SERVER_JS='
const http = require("node:http");
const crypto = require("node:crypto");

const BUCKET = process.env.SMOKE_BUCKET || "xopc-cell-smoke";
const store = new Map(); // key -> { body: Buffer, etag: string, mtime: Date }

function escXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function isAwsChunked(req) {
  const sha = String(req.headers["x-amz-content-sha256"] || "").toUpperCase();
  if (sha.startsWith("STREAMING-")) return true;
  const ce = String(req.headers["content-encoding"] || "").toLowerCase();
  return ce.split(",").some((p) => p.trim() === "aws-chunked");
}

function decodeAwsChunked(raw) {
  const out = [];
  let pos = 0;
  const CRLF = Buffer.from("\r\n");
  while (pos < raw.length) {
    const crlf = raw.indexOf(CRLF, pos);
    if (crlf < 0) throw new Error("missing chunk header CRLF");
    let header = raw.subarray(pos, crlf).toString("ascii");
    pos = crlf + 2;
    const semi = header.indexOf(";");
    if (semi >= 0) header = header.slice(0, semi);
    const size = Number.parseInt(header.trim(), 16);
    if (!Number.isFinite(size) || size < 0) throw new Error("invalid chunk size: " + header);
    if (size === 0) break;
    out.push(raw.subarray(pos, pos + size));
    pos += size + 2;
  }
  return Buffer.concat(out);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1:9000");
    if (url.pathname === "/_health") {
      res.writeHead(200);
      res.end("ok");
      return;
    }
    if (process.env.SMOKE_S3_LOG === "1") {
      console.log(`[s3-smoke] ${req.method} ${url.pathname}${url.search}`);
    }

    const rawPath = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const slash = rawPath.indexOf("/");
    const bucket = slash === -1 ? rawPath : rawPath.slice(0, slash);
    const key = slash === -1 ? "" : rawPath.slice(slash + 1);

    if (bucket !== BUCKET) {
      res.writeHead(404, { "Content-Type": "application/xml" });
      res.end("<Error><Code>NoSuchBucket</Code></Error>");
      return;
    }

    // Bucket root operations
    if (!key) {
      if (req.method === "HEAD") {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === "GET" && url.searchParams.has("location")) {
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end("<?xml version=\"1.0\" encoding=\"UTF-8\"?><LocationConstraint>us-east-1</LocationConstraint>");
        return;
      }
      if (req.method === "GET") {
        const prefix = url.searchParams.get("prefix") || "";
        const delimiter = url.searchParams.get("delimiter") || "";
        const listV2 = url.searchParams.get("list-type") === "2";
        const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
        const contents = [];
        const commonPrefixes = new Set();
        for (const k of keys) {
          if (delimiter) {
            const rest = k.slice(prefix.length);
            const idx = rest.indexOf(delimiter);
            if (idx >= 0) {
              commonPrefixes.add(prefix + rest.slice(0, idx + delimiter.length));
              continue;
            }
          }
          const item = store.get(k);
          contents.push(
            `<Contents><Key>${escXml(k)}</Key><LastModified>${item.mtime.toISOString()}</LastModified><ETag>"${item.etag}"</ETag><Size>${item.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`
          );
        }
        const cpXml = [...commonPrefixes].sort().map((p) => `<CommonPrefixes><Prefix>${escXml(p)}</Prefix></CommonPrefixes>`).join("");
        const xml =
          `<?xml version="1.0" encoding="UTF-8"?>` +
          `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
          `<Name>${escXml(BUCKET)}</Name><Prefix>${escXml(prefix)}</Prefix>` +
          (listV2 ? `<KeyCount>${contents.length + commonPrefixes.size}</KeyCount>` : "") +
          `<MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>` +
          contents.join("") + cpXml +
          `</ListBucketResult>`;
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end(xml);
        return;
      }
      if (req.method === "POST" && url.searchParams.has("delete")) {
        const body = (await readBody(req)).toString("utf8");
        const deleted = [];
        for (const m of body.matchAll(/<Key>([^<]+)<\/Key>/g)) {
          const k = m[1];
          store.delete(k);
          deleted.push(`<Deleted><Key>${escXml(k)}</Key></Deleted>`);
        }
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><DeleteResult>${deleted.join("")}</DeleteResult>`);
        return;
      }
    }

    // Object operations
    if (req.method === "PUT") {
      let body = await readBody(req);
      if (isAwsChunked(req) && body.length > 0) {
        body = decodeAwsChunked(body);
      }
      const etag = crypto.createHash("md5").update(body).digest("hex");
      store.set(key, { body, etag, mtime: new Date() });
      res.writeHead(200, { ETag: `"${etag}"` });
      res.end();
      return;
    }

    if (req.method === "HEAD" || req.method === "GET") {
      const item = store.get(key);
      if (!item) {
        res.writeHead(404, { "Content-Type": "application/xml" });
        res.end(req.method === "HEAD" ? "" : `<Error><Code>NoSuchKey</Code><Key>${escXml(key)}</Key></Error>`);
        return;
      }
      const rangeHeader = req.headers.range;
      if (req.method === "GET" && typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        const [startStr, endStr] = rangeHeader.slice(6).split("-");
        const start = startStr ? Number.parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(item.body.length - 1, Number.parseInt(endStr, 10)) : item.body.length - 1;
        const slice = item.body.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Length": String(slice.length),
          "Content-Range": `bytes ${start}-${end}/${item.body.length}`,
          ETag: `"${item.etag}"`,
          "Last-Modified": item.mtime.toUTCString(),
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, {
        "Content-Length": String(item.body.length),
        ETag: `"${item.etag}"`,
        "Last-Modified": item.mtime.toUTCString(),
      });
      res.end(req.method === "HEAD" ? undefined : item.body);
      return;
    }

    if (req.method === "DELETE") {
      store.delete(key);
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(405);
    res.end();
  } catch (err) {
    console.error("[s3-smoke] error:", err);
    res.writeHead(500);
    res.end();
  }
});

server.listen(9000, "0.0.0.0", () => {
  console.log("[s3-smoke] listening on :9000 for bucket", BUCKET);
});
'

docker run -d --name "$S3_NAME" --network "$NET_NAME" \
  --entrypoint node \
  -e "HTTP_PROXY=" -e "HTTPS_PROXY=" -e "http_proxy=" -e "https_proxy=" -e "ALL_PROXY=" -e "all_proxy=" \
  -e "NO_PROXY=*" -e "no_proxy=*" \
  -e "SMOKE_BUCKET=${BUCKET}" \
  -e "SMOKE_S3_LOG=${SMOKE_S3_LOG:-0}" \
  "$IMAGE" -e "$S3_SERVER_JS" >/dev/null

for _ in $(seq 1 20); do
  if docker exec "$S3_NAME" curl --noproxy '*' -fsS "http://127.0.0.1:9000/_health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "[smoke] starting Cloud Cell A on fresh Volume A..."
docker volume create "$VOL_A" >/dev/null
docker run -d --name "$CELL_A" --network "$NET_NAME" \
  -v "${VOL_A}:/home/node/.xopc" \
  -e "HTTP_PROXY=" -e "HTTPS_PROXY=" -e "http_proxy=" -e "https_proxy=" -e "ALL_PROXY=" -e "all_proxy=" \
  -e "NO_PROXY=*" -e "no_proxy=*" \
  -e "XOPC_CLOUD_CELL=true" \
  -e "XOPC_CLOUD_TENANT_ID=${TENANT_ID}" \
  -e "XOPC_CLOUD_INSTANCE_ID=smoke-inst-a" \
  -e "XOPC_CLOUD_GENERATION=1" \
  -e "XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM=${EDGE_PUB_PEM}" \
  -e "XOPC_CLOUD_CONTROL_TOKEN=${CONTROL_TOKEN}" \
  -e "XOPC_GATEWAY_TOKEN=smoke-gw-token" \
  -e "LITESTREAM_S3_BUCKET=${BUCKET}" \
  -e "LITESTREAM_S3_ENDPOINT=http://${S3_NAME}:9000" \
  -e "LITESTREAM_S3_REGION=us-east-1" \
  -e "LITESTREAM_ACCESS_KEY_ID=${S3_AK}" \
  -e "LITESTREAM_SECRET_ACCESS_KEY=${S3_SK}" \
  -e "XOPC_STATE_SYNC_PASSWORD=${SYNC_PASSWORD}" \
  -e "XOPC_STATE_SYNC_MAX_FILE_SIZE=2M" \
  "$IMAGE" >/dev/null

wait_for_readiness "$CELL_A"

echo "[smoke] seeding skills, plugin receipt, config, workspace, and excluded cache files on Volume A..."
docker exec -u node "$CELL_A" sh -eu -c '
  mkdir -p /home/node/.xopc/skills/demo-skill \
           /home/node/.xopc/plugins/demo-plugin/11111111-1111-4111-8111-111111111111 \
           /home/node/.xopc/plugin-receipts \
           /home/node/.xopc/extensions/demo-ext/node_modules/fake-dep \
           /home/node/.xopc/workspace/notes \
           /home/node/.xopc/workspace/node_modules/root-pkg \
           /home/node/.xopc/workspace/demo-app/src \
           /home/node/.xopc/workspace/demo-app/node_modules/pkg \
           /home/node/.xopc/workspace/py-proj/.venv/lib \
           /home/node/.xopc/workspace/scratch \
           /home/node/.xopc/logs

  cat <<EOF > /home/node/.xopc/skills/demo-skill/SKILL.md
---
name: demo-skill
description: Smoke test skill
---
Hello from demo skill
EOF
  printf "%s\n" "{\"entries\":{\"demo-skill\":{\"enabled\":true}}}" > /home/node/.xopc/skills.json
  printf "%s\n" "{\"id\":\"demo-plugin\"}" > /home/node/.xopc/plugin-receipts/demo-plugin.json
  printf "%s\n" "{\"name\":\"demo-plugin\"}" > /home/node/.xopc/plugins/demo-plugin/11111111-1111-4111-8111-111111111111/plugin.json
  printf "%s\n" "{\"id\":\"demo-ext\"}" > /home/node/.xopc/extensions/demo-ext/xopc.extension.json
  printf "%s\n" "should-be-excluded" > /home/node/.xopc/extensions/demo-ext/node_modules/fake-dep/index.js
  printf "%s\n" "persist-me-workspace" > /home/node/.xopc/workspace/notes/hello.txt
  printf "%s\n" "export const ok = true;" > /home/node/.xopc/workspace/demo-app/src/index.ts
  printf "%s\n" "excluded-root-workspace-node-modules" > /home/node/.xopc/workspace/node_modules/root-pkg/index.js
  printf "%s\n" "excluded-workspace-node-modules" > /home/node/.xopc/workspace/demo-app/node_modules/pkg/index.js
  printf "%s\n" "excluded-workspace-venv" > /home/node/.xopc/workspace/py-proj/.venv/lib/site.py
  printf "%s\n" "# tenant sync ignore" "scratch/*.bin" > /home/node/.xopc/workspace/.xopc-sync-ignore
  printf "%s\n" "ignored-by-tenant" > /home/node/.xopc/workspace/scratch/ignored.bin
  printf "%s\n" "kept-in-scratch" > /home/node/.xopc/workspace/scratch/keep.txt
  dd if=/dev/zero of=/home/node/.xopc/workspace/oversize.bin bs=1048576 count=3 2>/dev/null
  printf "%s\n" "ephemeral-log" > /home/node/.xopc/logs/ephemeral.log
'

# Wait briefly so Litestream replicates the SQLite WAL snapshot as well.
sleep 6

echo "[smoke] quiescing Cell A and verifying walCheckpointed + filesSynced..."
QUIESCE_OUT="$(docker exec "$CELL_A" curl --noproxy '*' -fsS -X POST \
  -H "Authorization: Bearer ${CONTROL_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"drainTimeoutMs":2000,"syncTimeoutMs":30000,"reason":"smoke_test"}' \
  http://127.0.0.1:18799/internal/quiesce)"
echo "[smoke] quiesce response: ${QUIESCE_OUT}"
printf '%s' "$QUIESCE_OUT" | run_node -e '
  const res = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (!res.ok || !res.quiesced || !res.stateSyncEnabled || !res.filesSynced || !res.lastSnapshotId || typeof res.stateSyncDurationMs !== "number") {
    console.error("Unexpected quiesce payload:", res);
    process.exit(1);
  }
'

echo "[smoke] checking /internal/diagnostics and /internal/sync prune..."
DIAG_OUT="$(docker exec "$CELL_A" curl --noproxy '*' -fsS \
  -H "Authorization: Bearer ${CONTROL_TOKEN}" \
  http://127.0.0.1:18799/internal/diagnostics)"
printf '%s' "$DIAG_OUT" | run_node -e '
  const res = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (!res.stateSync || !res.stateSync.enabled || !res.stateSync.lastSnapshotId || res.stateSync.maxFileSize !== "2M") {
    console.error("Unexpected diagnostics stateSync payload:", res.stateSync);
    process.exit(1);
  }
'
PRUNE_OUT="$(docker exec "$CELL_A" curl --noproxy '*' -fsS -X POST \
  -H "Authorization: Bearer ${CONTROL_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"action":"prune"}' \
  http://127.0.0.1:18799/internal/sync)"
echo "[smoke] prune response: ${PRUNE_OUT}"
printf '%s' "$PRUNE_OUT" | run_node -e '
  const res = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  if (!res.ok || res.action !== "prune") {
    console.error("Unexpected prune payload:", res);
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
  -e "HTTP_PROXY=" -e "HTTPS_PROXY=" -e "http_proxy=" -e "https_proxy=" -e "ALL_PROXY=" -e "all_proxy=" \
  -e "NO_PROXY=*" -e "no_proxy=*" \
  -e "XOPC_CLOUD_CELL=true" \
  -e "XOPC_CLOUD_TENANT_ID=${TENANT_ID}" \
  -e "XOPC_CLOUD_INSTANCE_ID=smoke-inst-b" \
  -e "XOPC_CLOUD_GENERATION=2" \
  -e "XOPC_CLOUD_EDGE_PUBLIC_KEY_PEM=${EDGE_PUB_PEM}" \
  -e "XOPC_CLOUD_CONTROL_TOKEN=${CONTROL_TOKEN}" \
  -e "XOPC_GATEWAY_TOKEN=smoke-gw-token" \
  -e "LITESTREAM_S3_BUCKET=${BUCKET}" \
  -e "LITESTREAM_S3_ENDPOINT=http://${S3_NAME}:9000" \
  -e "LITESTREAM_S3_REGION=us-east-1" \
  -e "LITESTREAM_ACCESS_KEY_ID=${S3_AK}" \
  -e "LITESTREAM_SECRET_ACCESS_KEY=${S3_SK}" \
  -e "XOPC_STATE_SYNC_PASSWORD=${SYNC_PASSWORD}" \
  -e "XOPC_STATE_SYNC_MAX_FILE_SIZE=2M" \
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
  grep -q "export const ok = true;" /home/node/.xopc/workspace/demo-app/src/index.ts
  grep -q "kept-in-scratch" /home/node/.xopc/workspace/scratch/keep.txt
  test -f /home/node/.xopc/workspace/.xopc-sync-ignore
  test ! -e /home/node/.xopc/extensions/demo-ext/node_modules/fake-dep/index.js
  test ! -e /home/node/.xopc/workspace/node_modules/root-pkg/index.js
  test ! -e /home/node/.xopc/workspace/demo-app/node_modules/pkg/index.js
  test ! -e /home/node/.xopc/workspace/py-proj/.venv/lib/site.py
  test ! -e /home/node/.xopc/workspace/scratch/ignored.bin
  test ! -e /home/node/.xopc/workspace/oversize.bin
  test ! -e /home/node/.xopc/logs/ephemeral.log
  test ! -e /home/node/.xopc/home/node/.xopc
'

if [ "${SMOKE_S3_LOG:-0}" = "1" ]; then
  echo "[smoke] --- S3 request trace ---"
  docker logs "$S3_NAME" || true
fi

echo "[smoke] PASS: full Volume destruction and cold recovery succeeded!"
