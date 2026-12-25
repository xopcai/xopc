---
name: rich-ui
description: Emit an interactive A2UI v1.0 surface card in xopc chat whenever structured inputs, multi-field forms/settings, side-by-side option comparisons with selection buttons, live step progress boards, or KPI + chart dashboards help the user decide or act faster than plain text.
metadata:
  i18n:
    en:
      name: "Rich Interactive UI"
      description: "Build structured forms, comparison cards, progress boards, and KPI dashboards with A2UI surfaces."
    zh-CN:
      name: "富交互界面"
      description: "使用 A2UI 交互卡片呈现多字段表单、方案对比、实时进度看板和指标图表。"
---

# Rich Interactive UI (A2UI)

Default to plain Markdown. Escalate to an interactive UI surface only when structured inputs, live status updates, or visual decision cards clearly outperform text.

Only when you choose **L1 (`emit_a2ui_surface`)**, read [references/examples.md](references/examples.md) for the exact A2UI v1.0 schema, supported components, and tested examples (`skill_view(name="rich-ui", path="references/examples.md")`). If the request clearly requires **L2 (`chat_preview`)** (custom client-side JS math, timers, animations, or visual mockups), skip `references/examples.md` and call `xopc_use(mode="chat_preview", command="create", args={ title, markup, styles, script, preferredHeight })` directly (`preferredHeight` must be `220`–`720`).

## UI Escalation Policy

- **L0 — Markdown (default):** Use prose, bullet lists, tables, or a standalone `chart` block (`chat-charts`) for explanations, summaries, code, a single simple question, or any standalone line/bar chart without KPI tiles or interactive controls (never wrap a standalone chart inside `emit_a2ui_surface`).
- **L1 — A2UI Surface (`emit_a2ui_surface` / `update_a2ui_surface`):** Use when the user needs to fill multiple fields, compare structured options and pick one, monitor live step-by-step progress, or inspect KPI metrics paired with `XopcChart`.
- **L2 — Sandboxed Preview (`chat_preview`):** Use only for custom interactive HTML/CSS/JS prototypes, calculators, or visual mockups that cannot be expressed with A2UI components.

## Turn Discipline

- Emit **at most 1 primary interactive surface** per assistant turn.
- Keep surrounding assistant prose to **1–3 short sentences** stating the context or next step; never repeat the card's fields, rows, or metrics in prose.
- Always provide clear, self-contained **`fallbackMarkdown`** so TUI, IM channels, and share links remain readable.
- Reuse an existing surface with **`update_a2ui_surface`** (`dataPatches`, `components`, `status`) instead of creating replacement cards for progress or state changes.

## A2UI v1.0 Rules

- Pass a flat `components` array (1–120 nodes) containing a root node with `id: "root"` and no cycles or missing child references.
- Use `{ "@path": "/pointer" }` for reactive data bindings and form inputs.
- Declare every `Button` action name in `actionBindings` (`agent_turn`, `host_effect`, or `direct_capability`); unbound actions are rejected fail-closed by the server. Form and decision `agent_turn` bindings lock the surface after one submission by default (`lockOnSubmit: true`); pass `replacesSurfaceId` when issuing a revised replacement card, and set `supersedeOnUserMessage: true` only for single-turn time-sensitive confirmations.
- Use `catalogId: "https://xopc.ai/a2ui/catalogs/xopc-v1.json"` when including xopc extensions (`XopcBadge`, `XopcMetric`, `XopcProgress`, `XopcKeyValue`, `XopcStepList`, `XopcResourceChip`, `XopcChart`). For `XopcChart`, `spec` must be a valid ChartSpec v1 object (never invent real data; mark illustrative charts `dataKind: "example"`).

## Visual Composition Rules

- **Don't duplicate the header:** The surface `title` is already rendered in the panel header. Start `root` directly with a short 1-line caption (only if needed) or the primary content—never add a redundant `h4` repeating the title.
- **Let short choices breathe:** For `ChoicePicker` (`mutuallyExclusive`) with 2–4 options, the UI automatically renders clickable option cards (include a short `description` only when it clarifies a trade-off). Use `display: "segmented"` for 2–3 short mode toggles, and reserve dropdowns for 5+ options.
- **Structure comparison cards cleanly:** Place 2–3 `Card` nodes inside a `Row` to get an equal-width responsive grid with bottom-aligned buttons. Mark the recommended card with `highlighted: true` and `badge: { "label": "Recommended", "tone": "accent" }`, and use `XopcKeyValue` (`variant: "plain"`) inside cards instead of cramming specs into a `·`-separated paragraph.
- **Use structured progress & KPIs:** Use `XopcStepList` (with `{ label, detail?, status }`) for multi-step progress boards instead of numbered plain text lines, and group 2–4 `XopcMetric` tiles in a `Row` for an aligned KPI grid.
- **Restraint on emphasis:** Keep at most **1 `primary` button** per card/form; use `secondary` for alternative choices and `borderless`/`ghost` for minor actions.
