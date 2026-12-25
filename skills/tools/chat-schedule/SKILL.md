---
name: chat-schedule
description: Guide the user to choose and configure either an in-chat sidecar Watch / follow-up (`chat_schedule`) or a standalone recurring Automation (`automation`), plus refine, pause, or stop watches. Supports `/watch` (alias `/schedule`).
metadata:
  i18n:
    en:
      name: "Watch & Scheduled Automation"
      description: "Route natural-language monitoring, reminders, and recurring tasks cleanly to a chat Watch (`chat_schedule`) or standalone Automation (`automation`)."
    zh-CN:
      name: "持续跟进与定时自动化"
      description: "将自然语言的盯梢、提醒与周期任务统一引导为对话跟进（`chat_schedule`）或独立定时自动化（`automation`）。"
  xopc:
    emoji: "⏱"
    requires_tools:
      - chat_schedule
---

# Watch & Scheduled Automation

Use this skill whenever the user asks to **watch/monitor something**, **set a reminder/follow-up**, or **run a recurring/scheduled job** — whether in a regular chat or with Personal Assistant.

## Choose the Right Primitive (Only 2 Primitives Exist)

Never ask the user to learn internal engine names. Pick the right tool directly from their intent:

1. **Continuous Watch / Chat Follow-up → `chat_schedule`** (default `mode: "watch"`):
   - Use when the work is **monitoring changes**, **waiting for a condition**, or **following up inside this conversation** with a natural end condition (e.g., watching PR comments + CI + conditional merge, tracking a webpage/release/deployment/issue, checking on an active task/project until resolved, or a short-lived reminder in this thread).
   - Runs a read-only sidecar Watcher with persisted JSON cursor (`watcherState`), stays silent when unchanged (`noop`), messages this chat only on actionable changes (`dispatch`), and stops itself once verified complete (`stop`).
2. **Standalone Scheduled Automation → `automation`**:
   - Use when the job is **independent of this conversation** and runs on a durable wall-clock schedule, one-off future time, or webhook/event trigger with its own run history and delivery policy (e.g., daily 8:30 morning briefing, weekly Friday review, monthly reflection, project health check, or channel/webhook-triggered automation).
   - For `automation`: clarify only genuinely missing details (what to produce, exact cadence/wall-clock time + explicit IANA timezone, and target project/assistant if relevant). Confirm timing and action before creating unless already explicit; never silently convert a daily wall-clock schedule into a fixed interval, and never execute the job just because the user configured it.

## Sidecar Watch Workflow (`chat_schedule`)

Default to **`mode: "watch"`** unless the user explicitly asks to send a fixed reminder directly into the chat on every tick regardless of external changes (`mode: "direct"`).

## Reliable 3-Step Workflow: Probe → Clarify → Propose

Follow these three steps whenever the user asks in natural language to watch something (for example: *"帮我盯着看下这个 PR 下是否有新的 comment 需要修复，如果有则修复并 comment push，如果没有问题把 PR 合并到 dev"*):

### Step 1: Silent Read-Only Probe First
Before asking the user anything, quietly inspect the workspace / conversation context with read-only commands so you never ask avoidable questions:
- For PR workflows, run read-only checks such as `gh pr view --json number,url,state,baseRefName,headRefName,headRefOid,reviewDecision,mergeable` and `gh api user --jq .login` (plus existing unresolved comment/thread IDs).
- Capture the factual baseline into a compact JSON string for `initialWatcherState` (for example: `{"target":"PR #418","state":"OPEN","headSha":"abc123","selfLogin":"alice","seenCommentIds":["101","102"],"reviewDecision":"REVIEW_REQUIRED","ciStatus":"PENDING"}`).
- Never perform write actions (commits, pushes, comments, merges) during setup.

### Step 2: One Concise `clarify` Call (Only for Real Ambiguity or High-Risk Gates)
Use the `clarify` tool (`schemaVersion: 2`, 1–3 concise choices) ONLY when:
1. **Target could not be probed** (e.g. no PR found for the current branch and none mentioned in chat).
2. **High-risk conditional write action has a vague gate** — e.g. *"如果没有问题就把 PR 合并到 dev"*:
   - **Never** treat "0 comments" as "no issues / ready to merge" (reviewers may simply not have looked yet!).
   - Clarify the merge gate with clear choices:
     - **至少 1 个 Approve + CI 全绿 + 无未解决评论（推荐）**
     - **仅 CI 全绿且无未解决评论**
     - **满足条件时先发消息提醒我确认，不自动合并**
3. **Cadence is unspecified and non-obvious** (optional quick choice: `每 15 分钟（推荐）` / `每 5 分钟` / `每 30 分钟`).

Keep clarification to **at most one round**. If the user prefers filling details themselves or details remain open, proceed to Step 3 and include `missingDetails` so the proposal card highlights the **Edit / 完善配置** button to open the prefilled form.

### Step 3: Propose a Clean, User-Readable Watch Draft
Call `chat_schedule(action: "propose")` with four engineering guardrails built in.
**Important UI rule**: `watchPrompt`, `prompt`, and `stopCondition` are displayed directly in the user's editable form and confirmation card — write them in **short, natural, scannable prose** matching the user's language, and **never** leak internal protocol terms (`noop`, `dispatch`, `[BRANCH: ...]`, `nextState`, `chat_schedule action=stop`) into those user-facing fields (the runtime injects those rules automatically).

1. **Clear `watchPrompt` (Target + What Counts as Change + Anti-Echo)**:
   - Name the exact target (repo / PR number / file / target branch `dev`).
   - State clearly to ignore self-authored replies and already-resolved items.
   - If there are multiple outcomes, write them in plain bullet-like sentences (e.g. *"检查 PR #418：1）有他人新增未解决评论时通知；2）当获得 Approve、CI 全绿且无未解决评论时通知可合并到 dev。"*). Never trigger merge just because comment count is 0.
2. **Matching `prompt` (Main-Chat Action + Optional Skill)**:
   - Place any `/skill:<name>` reference at the **very beginning** of `prompt` so it expands natively.
   - Keep the action crisp and natural (e.g. *"如有新评论，按评论修复代码、跑测试、push 并回复同事；如已满足合并条件，确认状态无误后将 PR 合并到 dev 并结束跟进。"*).
3. **Short, Verifiable `stopCondition`**:
   - Keep it to 1 short sentence (e.g. *"PR #418 已合并或关闭"*).
4. **Baseline Cursor (`initialWatcherState`) & Guardrails**:
   - Pass the compact JSON baseline from Step 1 into `initialWatcherState` so round #1 does not re-trigger on historical items.
   - Keep sensible defaults: `intervalMinutes` (10–15m for PRs, 3–5m for CI), `maxRuns: 50`, `expiresInHours: 24`.

## Always Propose First (Confirmation Card)

- Never activate a schedule silently; always call `chat_schedule(action: "propose")` so the user gets an inline confirmation card to click **开启定时** or **修改配置** (prefilled modal form with model/agent/skill selection).
- Mention that the user can also adjust or inspect check history anytime via `/watch` (alias `/schedule`) or the `[⏱]` clock button.
- If the user asks to tweak the draft in chat, call `chat_schedule(action: "propose")` again to replace the draft.
