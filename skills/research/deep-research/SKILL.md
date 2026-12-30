---
name: deep-research
description: Conduct evidence-first research with primary-source verification, clear source citations, and honest disclosure of uncertainty or gaps.
metadata:
  i18n:
    en:
      name: "Deep Research"
      description: "Evidence-first web, academic, and document research with primary-source verification and verifiable citations."
    zh-CN:
      name: "深度研究"
      description: "一手来源核验、冲突披露与可追溯引用的深度调研。"
---

# Deep Research

Use this skill for open-ended, comparative, time-sensitive, or multi-source research tasks that benefit from primary-source verification.

## 1. Match Effort to the Question
- **Quick / single-topic lookup**: Answer directly with focused `web_search` + `web_fetch` calls.
- **Multi-angle / comparative research**: Optionally fan out parallel `delegate_subagent` calls when distinct angles benefit from separate contexts, then synthesize cleanly. Do not over-fragment simple questions or keep searching once key questions are answered.

## 2. Retrieval & Primary-Source Hygiene
- Prefer primary sources (official docs, changelogs, filings, papers, GitHub repos) over aggregators.
- Use `web_search` filters (`timeRange`, `topic`, `includeDomains`) purposefully, and read key pages with `web_fetch` instead of relying solely on snippets.
- If a host blocks HTTP fetch (403 / WAF / empty JS shell), pivot to another primary source (GitHub raw/API, official changelog, arXiv PDF) or `delegate_subagent(mode="browser")` when essential.
- Cross-check key numbers, dates, and pricing; distinguish publication date from access date. If an official source does not disclose a figure, state that plainly rather than guessing.
- When credible sources disagree, note both positions with dates and scope.

## 3. Clear, Concise Synthesis
- Lead with the direct conclusion / verdict grounded in verified evidence.
- Use clean Markdown structure (headings, concise bullets, comparison tables when comparing entities) with inline clickable links `[Source Title](url)` and dates.
- End with any remaining uncertainties or gaps.
- Default to clean Markdown in your response; only generate standalone files/HTML artifacts when the user asks for one or when the output truly benefits from a separate file.
