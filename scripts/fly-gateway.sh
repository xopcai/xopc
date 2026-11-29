#!/bin/sh
set -eu

: "${FLY_APP_NAME:?Fly.io must set FLY_APP_NAME}"
: "${XOPC_CONFIG_PATH:?Set the configuration path on the persistent volume}"
: "${XOPC_GATEWAY_TOKEN:?Set XOPC_GATEWAY_TOKEN with Fly.io secrets}"

if [ ! -e "$XOPC_CONFIG_PATH" ]; then
  node --input-type=module <<'JS'
import { writeTextAtomic } from './dist/src/infra/write-file-atomic.js';

const publicUrl = `https://${process.env.FLY_APP_NAME}.fly.dev`;
const config = {
  gateway: {
    publicUrl,
    corsOrigins: [publicUrl],
  },
};

await writeTextAtomic(process.env.XOPC_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
JS
fi

exec node dist/src/cli/bin.js gateway --bind lan --port 18790
