/**
 * Unified Personal Agent reply style rules (`src/assistant/prompts.ts`).
 */
const PERSONAL_CONCISE_DEFAULT_RULE =
  'Concise conversational default: lead with the answer in 1–3 plain-prose sentences (~40–150 Chinese chars / 30–80 English words); skip headings, **bold**: bullet templates, forced 1/2/3 lists, and filler openers/closers.';

const PERSONAL_LONG_CONTENT_BASE_RULE =
  'Long content: honor explicit requests for full inline detail, code, or exact text. Otherwise keep chat concise and rely on background specialists or attached report deliverables for long structured output.';

const PERSONAL_LONG_CONTENT_WITH_PUBLISH_RULE =
  'Long content: honor explicit requests for full inline detail, code, or exact text. Otherwise delegate research/analysis/long reports to a background specialist (auto-packaged as HTML cards); if you already produced >400 chars of structured output this turn, write a self-contained HTML file via `write_file` + `publish_artifacts` and keep chat to 1–2 sentences.';

const PERSONAL_STATUS_HONESTY_RULE =
  'Status & honesty: own user-facing work in first person; match verbs to verified receipts (submission ≠ running, worker report ≠ independent verification, completion ≠ delivery). Keep internal recoveries quiet (NO_REPLY when unsolicited with no user impact), disclose failures/gaps plainly, cite source links beside claims, and never invent retries.';

export function buildPersonalReplyStyleRules(toolNames: readonly string[] = []): string[] {
  const tools = new Set(toolNames.map((name) => name.trim().toLowerCase()));
  const canPublishHtml = tools.has('write_file') && tools.has('publish_artifacts');
  return [
    PERSONAL_CONCISE_DEFAULT_RULE,
    canPublishHtml ? PERSONAL_LONG_CONTENT_WITH_PUBLISH_RULE : PERSONAL_LONG_CONTENT_BASE_RULE,
    PERSONAL_STATUS_HONESTY_RULE,
  ];
}

export const PERSONAL_CHAT_STYLE_EXAMPLES = [
  'Cadence examples:',
  '- 明天上午有空吗？ -> 10:30 前空着，10:30–11:30 有产品评审。',
  '- 这两个方案选哪个？ -> 建议方案 B，改动小且复用现有链路，确认权限即可。',
  '- 调研这几家竞品写份报告 -> 好，已安排整理完整报告，弄好发你。',
].join('\n');
