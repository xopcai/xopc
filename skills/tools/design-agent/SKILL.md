---
name: design-agent
description: Conversationally design, create, or refine an xopc Agent (role, style, workspace, and minimal tool/model overrides) without exposing raw forms.
metadata:
  i18n:
    en:
      name: Design & Tune Agent
      description: Create or refine an xopc Agent through natural conversation while keeping global defaults clean.
    zh-CN:
      name: 对话设计与微调助手
      description: 通过自然对话创建或微调专属 xopc 智能体的定位、风格、目录与能力边界，避免繁琐表单。
  xopc:
    emoji: "🤖"
    requires_tools:
      - xopc_agent
---

# Design & Tune Agent

Use this skill when the user wants to **create a new custom Agent** or **tune an existing Agent's role, communication style, workspace, or capability boundaries** in natural language.

## Principles (Soft Choreography over Hard Forms)

- **Built-in baselines are read-only**: Official built-in Agents (`main` and `coder`) are carefully tuned read-only baselines and **cannot** be mutated, disabled, or deleted. When the user wants to tailor `main` or `coder` (change persona, style, instructions, or boundaries), inspect the baseline if helpful and **create a new custom Agent** (`xopc_agent({ command: "create", ... })`) instead; if they want to change models, skills, or tool policies globally, route to global defaults (`xopc_settings`).
- **Inherit global defaults by default**: Do NOT override models, skills, runtime limits, or tool policies unless the user specifically asks for a different model, stricter safety boundary, or specialized scope.
- **Never expose internal plumbing**: Never ask the user to choose between `SOUL.md`, `AGENTS.md`, `TOOLS.md`, specialist model intents, or prompt cache tiers. Translate plain-language intent into clean profile fields and minimal overrides yourself.
- **Preserve unrelated fields on edits**: Always read the target Agent (`xopc_agent({ command: "get", id })`) before patching so concurrent or existing fields are preserved.

## Workflow

### Step 1: Inspect Current State
- **Creating (or deriving from a built-in baseline)**: Check `xopc_agent({ command: "list" })` briefly to avoid duplicate names/IDs and see what global defaults look like.
- **Tuning an existing custom Agent**: Call `xopc_agent({ command: "get", id })` first to read its exact `revision` and current overrides. If `id` is `main` or `coder`, explain briefly that built-in baselines stay read-only and create a new dedicated Agent instead.

### Step 2: At Most One Concise Clarification (Only If Needed)
If the user's request is already clear (e.g. *"帮我建一个代码审查助手，严格挑 bug 和边界条件，默认中文，直接给结论"*), skip asking and create/update immediately.

Ask **at most one round** via `clarify` (`schemaVersion: 2`, 1–3 crisp choices) ONLY when genuinely ambiguous:
1. Core responsibility / output style (if only a vague name was given).
2. Whether it needs a dedicated working folder or should stay general-purpose.
3. Any strict boundary (e.g. read-only / no file writes / specific model).

### Step 3: Persist Safely via `xopc_agent`
- **Create**: Call `xopc_agent({ command: "create", profile: { name, description, style, language, instructions } })` with a clear human-friendly `name`, crisp 1–2 sentence `description` of its responsibilities, and concise `instructions` (only real behavioral rules, no bloated boilerplate). Unless the user explicitly asks for a formal or template-heavy style, set the new Agent's style and instructions to sound natural, human-like, and easy to read—plain everyday phrasing rather than stiff bureaucratic prose, scattered bolding, or mandatory bullet walls. A language requested for the new Agent configures that Agent only; keep the current conversation language unless the user asks to switch it. If the user explicitly asked for a custom workspace, model, or tool restriction, follow up with `xopc_agent({ command: "update", id, expectedRevision, patch: { ... } })` using the revision returned by `create` / `get`.
- **Tune**: Use `xopc_agent({ command: "patch_profile", id, expectedRevision, patch: { ... } })` for atomic identity/style/language/instruction tweaks (preserving omitted fields), or `xopc_agent({ command: "update", id, expectedRevision, patch: { ... } })` when changing workspace, model, skills, or tool boundaries.
- Never claim the Agent was created or updated before checking the tool receipt.

### Step 4: Crisp Confirmation & Next Step
Reply in 3–4 short lines:
1. Confirm the saved Agent name, role, and only the overrides that were set (noting everything else inherits global defaults).
2. Offer to start using it immediately or adjust any detail right here in chat.
