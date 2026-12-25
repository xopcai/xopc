# Markdown memory evaluation

Run `pnpm vitest run src/memory-store/ src/memory-learning/` for offline regression tests.
They cover extraction with scripted model output, project scope, write permissions,
session policy changes, deletion, suppression, and persistent jobs.
Run `pnpm run eval:delivery:check` to type-check the acquisition and delivery scripts.

## Opt-in model check

```sh
XOPC_MEMORY_LIVE=1 \
XOPC_MEMORY_LIVE_MODEL=qwen-token-plan-cn/qwen3.8-max \
XOPC_MEMORY_REPORT=reports/memory/acquisition-qwen-max.json \
pnpm run eval:memory:acquisition
```

The command sends a synthetic preference and project decision to the selected model.
It uses an isolated temporary Markdown directory and SQLite database and reads the
configured provider credentials. After reopening the database, it checks the profile,
project entry, source reference and removal. The JSON report records the checks and
duration. A failed check exits nonzero.

The JSON corpora and [earlier acquisition results](../../docs/design/technical/memory-acquisition-2026-11-10.md)
remain available as historical material. The retired work-review pipeline has no active evaluation.
