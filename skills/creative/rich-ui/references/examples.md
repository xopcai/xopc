# Rich UI A2UI v1.0 Examples

## Supported Component Reference

- **Layout:** `Column`, `Row`, `Card`, `Tabs` (`tabItems: [{ title, child }]`), `List`, `Divider` (`axis: "horizontal" | "vertical"`)
- **Display:** `Text` (`variant: "body" | "caption" | "code" | "h1".."h5"`), `Image` (HTTPS or relative URL only), `Icon`
- **Inputs (two-way `{ "@path": "/..." }` bindings):** `TextField` (`variant: "shortText" | "longText" | "number"`), `CheckBox`, `ChoicePicker` (`variant: "mutuallyExclusive" | "multipleSelection"`, `options: [{ value, label }]`, `value` bound to a string array), `Slider` (`min`, `max`, `step`), `DateTimeInput` (`enableDate`, `enableTime`).
- **Actions:** `Button` (`variant: "primary" | "default" | "borderless"`, `child` points to a `Text` label, `action: { event: { name, context } }`). The client applies its current theme to cards and controls.
- **xopc Catalog Extensions** (`catalogId: "https://xopc.ai/a2ui/catalogs/xopc-v1.json"`):
  - `XopcBadge` (`label`, `tone: "neutral" | "info" | "accent" | "success" | "warning" | "danger"`)
  - `XopcMetric` (`label`, `value`, `unit`, `delta`, `trend: "up" | "down"`, `caption`)
  - `XopcProgress` (`label`, `value`, `max`, `tone`, `caption`)
  - `XopcResourceChip` (`label`, `locator: { kind, id }`)
  - `XopcChart` (`spec`: ChartSpec v1 object or `{ "@path": "/..." }` binding)

---

## 1. Multi-Field Preference Form (`agent_turn` Submit)

Call `emit_a2ui_surface` with:

```json
{
  "title": "Release Preferences",
  "preferredDisplayMode": "inline",
  "components": [
    {
      "id": "root",
      "component": "Column",
      "children": ["heading", "env_picker", "rollout_slider", "notify_check", "notes_field", "actions"]
    },
    { "id": "heading", "component": "Text", "variant": "body", "text": "#### Configure deployment rollout" },
    {
      "id": "env_picker",
      "component": "ChoicePicker",
      "label": "Target Environment",
      "variant": "mutuallyExclusive",
      "value": { "@path": "/form/environment" },
      "options": [
        { "value": "staging", "label": "Staging" },
        { "value": "production", "label": "Production" }
      ]
    },
    {
      "id": "rollout_slider",
      "component": "Slider",
      "label": "Canary Traffic",
      "min": 5,
      "max": 100,
      "step": 5,
      "unit": "%",
      "value": { "@path": "/form/canaryPercent" }
    },
    {
      "id": "notify_check",
      "component": "CheckBox",
      "label": "Notify team channel on completion",
      "value": { "@path": "/form/notifyChannel" }
    },
    {
      "id": "notes_field",
      "component": "TextField",
      "label": "Release Notes",
      "placeholder": "Optional summary for reviewers",
      "value": { "@path": "/form/notes" }
    },
    { "id": "actions", "component": "Row", "justify": "end", "children": ["submit_btn"] },
    {
      "id": "submit_btn",
      "component": "Button",
      "variant": "primary",
      "child": "submit_label",
      "action": {
        "event": {
          "name": "submitReleasePrefs",
          "context": {
            "environment": { "@path": "/form/environment" },
            "canaryPercent": { "@path": "/form/canaryPercent" },
            "notifyChannel": { "@path": "/form/notifyChannel" },
            "notes": { "@path": "/form/notes" }
          }
        }
      }
    },
    { "id": "submit_label", "component": "Text", "text": "Confirm Rollout" }
  ],
  "dataModel": {
    "form": {
      "environment": ["staging"],
      "canaryPercent": 20,
      "notifyChannel": true,
      "notes": ""
    }
  },
  "actionBindings": {
    "submitReleasePrefs": {
      "kind": "agent_turn",
      "intent": "confirm_release_preferences",
      "lockOnSubmit": true,
      "summaryTemplate": "User confirmed {{environment}} rollout at {{canaryPercent}}% canary (notify={{notifyChannel}})."
    }
  },
  "fallbackMarkdown": "### Release Preferences\nReply with target environment (`staging` or `production`), canary percentage (default `20%`), whether to notify the channel, and optional release notes."
}
```

---

## 2. Side-by-Side Option Comparison Card

Call `emit_a2ui_surface` with:

```json
{
  "title": "Database Hosting Comparison",
  "catalogId": "https://xopc.ai/a2ui/catalogs/xopc-v1.json",
  "preferredDisplayMode": "inline",
  "components": [
    { "id": "root", "component": "Column", "children": ["intro", "options_row"] },
    { "id": "intro", "component": "Text", "variant": "caption", "text": "Compare monthly cost, scaling model, and operational effort." },
    { "id": "options_row", "component": "Row", "alignment": "stretch", "children": ["opt_a_card", "opt_b_card"] },
    {
      "id": "opt_a_card",
      "component": "Card",
      "title": "Managed Postgres",
      "subtitle": "Predictable latency & automated backups",
      "children": ["opt_a_badge", "opt_a_details", "opt_a_btn"]
    },
    { "id": "opt_a_badge", "component": "XopcBadge", "label": "Recommended", "tone": "accent" },
    { "id": "opt_a_details", "component": "Text", "variant": "body", "text": "Est. $45/mo · Zero-downtime minor upgrades · Dedicated compute" },
    {
      "id": "opt_a_btn",
      "component": "Button",
      "variant": "primary",
      "child": "opt_a_btn_txt",
      "action": { "event": { "name": "chooseOption", "context": { "option": "managed_postgres" } } }
    },
    { "id": "opt_a_btn_txt", "component": "Text", "text": "Select Managed Postgres" },
    {
      "id": "opt_b_card",
      "component": "Card",
      "title": "Serverless SQLite",
      "subtitle": "Lowest idle cost for bursty workloads",
      "children": ["opt_b_badge", "opt_b_details", "opt_b_btn"]
    },
    { "id": "opt_b_badge", "component": "XopcBadge", "label": "Budget", "tone": "neutral" },
    { "id": "opt_b_details", "component": "Text", "variant": "body", "text": "Est. $12/mo · Scales to zero · Single-writer concurrency" },
    {
      "id": "opt_b_btn",
      "component": "Button",
      "variant": "secondary",
      "child": "opt_b_btn_txt",
      "action": { "event": { "name": "chooseOption", "context": { "option": "serverless_sqlite" } } }
    },
    { "id": "opt_b_btn_txt", "component": "Text", "text": "Select Serverless SQLite" }
  ],
  "actionBindings": {
    "chooseOption": {
      "kind": "agent_turn",
      "intent": "select_hosting_option",
      "lockOnSubmit": true,
      "summaryTemplate": "User selected hosting option: {{option}}."
    }
  },
  "fallbackMarkdown": "### Database Hosting Comparison\n- **Managed Postgres (Recommended):** ~$45/mo, automated backups, dedicated compute.\n- **Serverless SQLite (Budget):** ~$12/mo, scales to zero, single-writer concurrency."
}
```

---

## 3. Live Task Progress Board (`update_a2ui_surface`)

First, create the board with `emit_a2ui_surface`:

```json
{
  "surfaceId": "migration_progress_board",
  "title": "Workspace Migration Progress",
  "catalogId": "https://xopc.ai/a2ui/catalogs/xopc-v1.json",
  "preferredDisplayMode": "inline",
  "components": [
    { "id": "root", "component": "Column", "children": ["header_row", "overall_progress", "divider", "step_1", "step_2", "step_3"] },
    { "id": "header_row", "component": "Row", "justify": "space-between", "children": ["phase_text", "status_badge"] },
    { "id": "phase_text", "component": "Text", "variant": "body", "text": { "@path": "/currentPhase" } },
    { "id": "status_badge", "component": "XopcBadge", "label": { "@path": "/statusLabel" }, "tone": { "@path": "/statusTone" } },
    { "id": "overall_progress", "component": "XopcProgress", "label": "Overall Completion", "value": { "@path": "/percent" }, "max": 100 },
    { "id": "divider", "component": "Divider", "axis": "horizontal" },
    { "id": "step_1", "component": "Text", "variant": "caption", "text": { "@path": "/steps/0" } },
    { "id": "step_2", "component": "Text", "variant": "caption", "text": { "@path": "/steps/1" } },
    { "id": "step_3", "component": "Text", "variant": "caption", "text": { "@path": "/steps/2" } }
  ],
  "dataModel": {
    "currentPhase": "Backing up existing schema...",
    "statusLabel": "Running",
    "statusTone": "info",
    "percent": 20,
    "steps": [
      "1. Snapshot SQLite database — in progress",
      "2. Apply migration scripts — pending",
      "3. Verify integrity checks — pending"
    ]
  },
  "fallbackMarkdown": "Workspace Migration Progress: 20% (Backing up existing schema)."
}
```

Then patch progress in-place with `update_a2ui_surface`:

```json
{
  "surfaceId": "migration_progress_board",
  "dataPatches": [
    { "path": "/currentPhase", "value": "All migration checks passed." },
    { "path": "/statusLabel", "value": "Complete" },
    { "path": "/statusTone", "value": "success" },
    { "path": "/percent", "value": 100 },
    {
      "path": "/steps",
      "value": [
        "1. Snapshot SQLite database — done",
        "2. Apply migration scripts — done",
        "3. Verify integrity checks — done"
      ]
    }
  ],
  "status": "closed",
  "fallbackMarkdown": "Workspace Migration Progress: 100% — snapshot, migrations, and integrity checks completed."
}
```

---

## 4. KPI & `XopcChart` Metrics Dashboard

Call `emit_a2ui_surface` with:

```json
{
  "title": "Q4 API Reliability Overview",
  "catalogId": "https://xopc.ai/a2ui/catalogs/xopc-v1.json",
  "preferredDisplayMode": "sidepane",
  "components": [
    { "id": "root", "component": "Column", "children": ["kpi_row", "latency_chart", "footer_row"] },
    { "id": "kpi_row", "component": "Row", "alignment": "stretch", "children": ["kpi_uptime", "kpi_p95", "kpi_errors"] },
    { "id": "kpi_uptime", "component": "XopcMetric", "label": "Availability", "value": "99.94", "unit": "%", "delta": "+0.03%", "trend": "up" },
    { "id": "kpi_p95", "component": "XopcMetric", "label": "Median p95", "value": "142", "unit": "ms", "delta": "-18 ms", "trend": "down" },
    { "id": "kpi_errors", "component": "XopcMetric", "label": "5xx Rate", "value": "0.08", "unit": "%", "delta": "-0.02%", "trend": "down" },
    { "id": "latency_chart", "component": "XopcChart", "spec": { "@path": "/charts/p95Trend" } },
    { "id": "footer_row", "component": "Row", "justify": "space-between", "children": ["footer_note", "open_note_chip"] },
    { "id": "footer_note", "component": "Text", "variant": "caption", "text": "Illustrative weekly rollup for review." },
    {
      "id": "open_note_chip",
      "component": "XopcResourceChip",
      "label": "Open Runbook",
      "locator": { "kind": "note", "id": "note-api-slo" }
    }
  ],
  "dataModel": {
    "charts": {
      "p95Trend": {
        "version": 1,
        "type": "line",
        "title": "Weekly p95 API Latency (example)",
        "summary": "Illustrative p95 latency improved from 178 ms in W1 to 142 ms in W4.",
        "dataKind": "example",
        "xAxis": { "label": "Week", "values": ["W1", "W2", "W3", "W4"] },
        "yAxis": { "label": "p95 Latency", "unit": "ms" },
        "series": [
          { "name": "Gateway p95", "values": [178, 165, 151, 142] }
        ]
      }
    }
  },
  "fallbackMarkdown": "### Q4 API Reliability Overview (Example)\n- **Availability:** 99.94% (+0.03%)\n- **Median p95:** 142 ms (-18 ms; down from 178 ms in W1)\n- **5xx Rate:** 0.08% (-0.02%)"
}
```
