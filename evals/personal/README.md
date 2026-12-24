# Assistant delivery benchmarks

For Chinese style adherence and multi-turn conversational style profiles, see
[Personal dialogue style evaluation](style/README.md). It integrates FollowBench's
Chinese style subset and a pinned EQ-Bench 4 runner with existing eval storage,
artifacts and realtime input. These scores are separate from delivery invariants.

## Deterministic delivery suites

| Command | Coverage |
| --- | --- |
| `pnpm run eval:personal:p0` | Delivery, follow-up visibility and report attachments |
| `pnpm run eval:personal:p1` | P0 plus task submission, dispatch, result access and revision selection |
| `pnpm run eval:personal:p2` | P1 plus delegation, follow-ups, budget limits and routing |

`evals/delivery/assistant-delivery-benchmark.mts` writes version 5 reports under
`.xopc-evals/personal/`. Override the path and label with `--output <path> --label <name>`.
Reports contain the executed cases, durations, source commit and selected source fingerprints.
Missing files, skipped tests, failures and source changes during execution fail the run.
These suites use local fixtures without model calls.

## Result read latency

`pnpm run eval:task:read` measures eight concurrent reads of synthetic 1 MiB and 10 MiB files.
It reports cold and cached latency and the maximum event loop delay in milliseconds.
