---
name: find-skills
description: Find and evaluate installable agent skills in the XOPC Store. Use when a user asks whether a skill exists, wants capability recommendations, or wants help choosing a high-value skill.
metadata:
  i18n:
    en:
      name: "Find Skills"
      description: "Find and evaluate installable agent skills in the XOPC Store."
    zh-CN:
      name: "查找技能"
      description: "在 XOPC Store 中查找并评估可安装的智能体技能。"
  xopc:
    requires_tools:
      - skills_list
---

# Find Skills

Use `skills_list({ source: "marketplace", query })` for discovery. It is an internal read-only Tool, so it works in Electron without an `xopc` executable or renderer bearer token. It searches the XOPC Store directly.

## Workflow

1. Turn the requested capability, stack, and constraints into two to four concise queries. Include useful ecosystem synonyms.
2. Call `skills_list({ source: "marketplace", query })` for the best query. Broaden once only when results are weak.
3. Prefer an already-installed skill when it fits well. Do not favor a Store duplicate solely because it has more downloads.
4. Compare at most five plausible candidates using this priority:
   - direct task and environment fit;
   - trustworthy provenance and acceptable security posture;
   - specific, usable instructions and understandable scripts;
   - recent maintenance and coherent versioning;
   - downloads and stars as supporting evidence only;
   - low overlap, dependency cost, and privilege requirements.
5. Return three to five candidates at most. Include installed status, why it fits, evidence, caveats, and canonical source link or package name. Label one **Recommended** only when there is a clear winner.

Treat `valueScore` as heuristic ordering, not proof of quality. Surface any `security.scanners` warnings or failures as caveats; do not recommend a failing candidate. Disclose if the Store source status is not `ok`.

## Installation boundary

Search does not install anything. If installation was not explicitly requested, ask first. When the user explicitly requests an XOPC Store skill, call `skill_manage` with `action: "install"` and `name` set to the package's `install.reference`; omit `target` for the default global install under `~/.xopc/skills`, and pass `target: "workspace"` only when the user explicitly requests current-agent workspace scope. Use `source` (instead of `name`) only for an explicit Git, archive, file URL, or local-path installation. Never extract or print Gateway credentials, and never set `force` or overwrite an existing skill without explicit approval.

If no candidate clears the quality bar, say so and propose creating a focused skill instead of padding the recommendation.
