# Personal delivery benchmarks

For Chinese style adherence and multi-turn conversational style profiles, see
[Personal dialogue style evaluation](style/README.md). It integrates FollowBench's
Chinese style subset and a pinned EQ-Bench 4 runner with existing eval storage,
artifacts and realtime input. These scores are separate from delivery invariants.

The deterministic delivery suites protect background-task submission, completion,
evidence verification, bounded repair, result delivery and authenticated artifact
isolation invariants. They use temporary SQLite state, scripted worker/reviewer
outcomes and real authenticated HTTP downloads with zero model calls.

## Deterministic suites

```sh
pnpm run eval:personal:p0
pnpm run eval:personal:p1
pnpm run eval:personal:p2
```

Each command runs `scripts/personal-delivery-benchmark.mts` and writes a versioned
JSON report under `.xopc-evals/personal/` (override with `--output <path> --label <name>`)
containing per-case results, durations, source commit and source file SHA-256
fingerprints. A failing case or source drift during execution exits nonzero.

| Suite | Cases | Coverage |
| --- | --- | --- |
| `p0` (v2) | 11 | Core submission defaults/idempotency, explicit contracts, partial/failed outcome preservation, download isolation, long-result fallback and reply composition invariants (`src/tasks/__tests__/personal-delivery-benchmark.test.ts`). |
| `p1` (v3) | 35 | `p0` plus research evidence provenance, fabricated quote/URL rejection, criteria coverage, receipt projection, review deadlines and acceptance-upgrade rejection (`src/tasks/__tests__/task-research-result.test.ts`). |
| `p2` (v4) | 71 | `p1` plus same-run bounded repair, continuation budget, missing publication recovery, review-format correction, model-call accounting and `web_fetch` content/metadata invariants (`task-research-repair.test.ts`, `task-research-review-format.test.ts`, `task-model-call.test.ts`, `web-fetch-content.test.ts`). |

## Hot-read latency benchmark

`scripts/personal-result-read-benchmark.mts` benchmarks local `personal_result`
hot-read latency against the SQLite result reader (`src/personal-agent/result-reader.ts`).
