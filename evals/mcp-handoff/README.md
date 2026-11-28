# MCP Session Tools & Handoff Evals (`evals/mcp-handoff`)

Lightweight evaluation suite covering xopc's MCP session tools (`xopc.sessions.list`, `xopc.sessions.search`, `xopc.sessions.read`) and cross-agent handoff prompt framing (`src/session/handoff-context.ts`, `src/agent/external/mcp-bridge.ts`, `src/agent/external/context-brief.ts`, and embedded `session_search`).

## Architecture & Source-Import Policy

- **Zero copy-paste:** `source-context.ts` imports live tool descriptors, Zod schemas, `MCP_SERVER_INSTRUCTIONS`, `parseToolArguments`, `buildPortableSessionHandoff`, `renderPortableHandoffPrompt`, `buildExternalWarmContextBrief`, and `createSessionSearchTool` directly from `src/`.
- **Real SQLite world:** `world.ts` seeds an ephemeral temporary SQLite DB (`openXopcDatabase`) with fabricated Acme fixtures so tool calls execute real product handlers (`isDirectHandoffAncestor`, `isSessionSafeForExternalMcp`, `entryId` + `textOffset` + `maxChars` pagination, `CapabilityError('NOT_FOUND')`, and `parseToolArguments` read-only `idempotencyKey` rejection).
- **Zero user data:** All cases under `cases/*.ndjson` use synthetic Acme fixtures (`privacy: "commit-safe"`).

## Commands

### Offline Deterministic CI Gate ($0, no API keys)

```bash
pnpm run eval:mcp-handoff:check
```

Runs `tsc -p evals/mcp-handoff/tsconfig.json` and the offline `vitest` suite (`grader.test.ts`), verifying:
- Live source contract sync
- Real SQLite `CapabilityDispatcher` world behavior
- Every NDJSON case schema & zero-user-data check
- `--dry-run` payload construction for all cases
- Deterministic grader & `>= 50%` sample failure threshold (`passRate <= 0.5`)

### Source Context & Dry-Run Inspection ($0, no API keys)

```bash
pnpm run eval:mcp-handoff -- --context
pnpm run eval:mcp-handoff -- --dry-run
pnpm run eval:mcp-handoff -- --dry-run --case handoff-entry-pagination-follows-next-offset
```

### Live Model Evaluation (Paid)

Requires `ANTHROPIC_API_KEY` and `--out <dir>`:

```bash
ANTHROPIC_API_KEY=... pnpm run eval:mcp-handoff -- --out .xopc-evals/mcp-handoff/run-1
```

Flags:
- `--out <dir>`: Output directory for `results.jsonl` and `summary.md` (required for live runs)
- `--case <ids>`: Comma-separated or repeatable case IDs
- `--cases <file.ndjson>`: Repeatable NDJSON case file path(s)
- `--samples <n>`: Fixed samples per case (omitted = 2 samples, adaptive 3rd on disagreement; samples within a case run sequentially)
- `--concurrency <n>`: Case worker pool size (default `1` for deterministic ordering and `--stop-on-regression`; `world.ts` serializes SQLite / `XOPC_STATE_DIR` ownership via `acquireWorldLock`)
- `--model <id>`: Model ID (defaults to `XOPC_EVAL_MODEL` or `claude-sonnet-4-5`)
- `--baseline <results.jsonl>`: Compare pass rates against an earlier run
- `--stop-on-regression`: Run baseline-passing cases first and halt if regressions exceed budget
- `--regression-budget <n>`: Maximum tolerated baseline regressions before failing early (default `0`)
- `--dry-run`: Build every case world/prompt/tool payload and emit pure JSONL on stdout (Pino console logging suppressed) without calling any LLM
- `--context`: Print sizes and hashes of source-imported prompts and tool schemas
