---
name: deep-research
description: Conduct evidence-first deep research with parallel subagent fan-out, primary-source verification, source tiering, contradiction disclosure, and citation-backed synthesis.
metadata:
  i18n:
    en:
      name: "Deep Research"
      description: "Multi-angle web, academic, and document research with parallel subagent fan-out and verifiable citations."
    zh-CN:
      name: "深度研究"
      description: "多视角并行扇出检索、一手来源核验、冲突披露与可追溯引用报告合成。"
---

# Deep Research

Use this skill for open-ended, comparative, time-sensitive, or multi-source research tasks that require primary evidence rather than a quick lookup.

## 1. Scope & Depth Alignment

- **Quick lookup**: Handle directly with `web_search` + `web_fetch` / `web_extract`.
- **Deep research (multi-entity, market/technical landscape, literature review, due diligence)**:
  - If the request is interactive and key dimensions (time window, geography, entities, comparison criteria) are genuinely ambiguous, ask 1 concise scoping question via `clarify` before spending a large research budget.
  - Otherwise decompose the topic into **3–6 orthogonal sub-questions** and fan out parallel `delegate_subagent(mode="research", budgetTier="standard" | "deep")` workers so each angle runs in an isolated context without polluting the main synthesis window.

## 2. Retrieval & Primary-Source Strategy

- Use `web_search` filters purposefully:
  - `timeRange` (`day` | `week` | `month` | `year`) for recent developments and pricing/release checks.
  - `topic="academic"` for peer-reviewed / arXiv papers; `topic="news"` or `topic="finance"` when applicable.
  - `includeDomains` / `excludeDomains` to target official docs, standards bodies, filings (`sec.gov`, official blogs, GitHub repos) and filter low-signal aggregators.
  - `depth="advanced"` when thorough snippets matter.
- Read full primary sources rather than relying on search snippets:
  - Use `web_fetch` (preserves Markdown tables/headings/links, parses PDFs automatically, supports `offset` pagination for long documents).
  - Use `web_extract(instruction=...)` to extract dense tables/specs from very large pages.
  - Use `read_media` (with `offset`) for local/uploaded PDF, DOCX, PPTX, and XLSX attachments.
  - When `web_fetch` or `web_extract` hits **HTTP 403 / WAF block** or an empty JS shell on a primary source, do **not** retry other paths on the same blocked host with direct HTTP fetch; immediately pivot to an alternative primary source (GitHub repo/API/raw markdown, official blog/changelog, arXiv API/PDF) or use `delegate_subagent(mode="browser")` when browser tools are enabled and the blocked page is essential.
  - Use `delegate_subagent(mode="browser")` only for WAF-blocked essential sources, JS-rendered SPAs, or interactive pages.

## 3. Evidence Hygiene & Source Tiering

Classify every material source by authority and distinguish **publication date** from **access date**:
- **Tier 1 (`primary_official` / `peer_reviewed`)**: Official docs, filings, standards, datasets, code repositories, peer-reviewed / arXiv papers.
- **Tier 2 (`secondary_reputable`)**: Established industry analysts, reputable trade press citing primary data.
- **Tier 3 (`community` / `unverified`)**: Forums, personal blogs, social posts — use as leads only, never sole proof for quantitative claims.

Rules:
- Cross-check key numbers, dates, and pricing across independent sources; never interpolate undisclosed figures (`not_disclosed` is a valid, honest result).
- When credible sources disagree, present both positions with dates and scope rather than inventing a false consensus.
- After parallel workers return, inspect coverage gaps and contradictions; run targeted follow-up checks before synthesizing.

## 4. Outline-First Synthesis & Citations

- Lead with a crisp **Executive Conclusion / Verdict** grounded in verified evidence.
- Organize comparison dimensions cleanly (Markdown tables for multi-entity comparisons) and separate **verified facts**, **inferences**, and **recommendations**.
- Attach inline clickable source links `[Source Title](url)` (with publication/as-of dates) to every material factual claim, and end with explicit **Limitations & Unresolved Gaps**.
- In durable background Tasks, publish long-form artifacts with `publish_artifacts` and bind claims/evidence via `publish_task_result`.
