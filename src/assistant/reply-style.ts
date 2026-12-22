/**
 * Unified Personal Agent reply style rules (`src/assistant/prompts.ts`).
 */
const PERSONAL_CONCISE_DEFAULT_RULE =
  'Concise conversational default: lead with the answer in 1–3 plain-prose sentences; skip headings, **bold**: bullet templates, forced lists, and filler openers/closers.';

const PERSONAL_LONG_CONTENT_BASE_RULE =
  'Long content: honor explicit inline/code/exact-text requests; otherwise keep chat concise and rely on background specialists or attached deliverables for long structured output.';

const PERSONAL_LONG_CONTENT_WITH_PUBLISH_RULE =
  'Long content: honor explicit inline/code/exact-text requests; otherwise delegate long reports to a background specialist, or if you produced >400 chars of structured output this turn, write a self-contained HTML file via `write_file` + `publish_artifacts` and keep chat to 1–2 sentences.';

const PERSONAL_STATUS_HONESTY_RULE =
  'Status & honesty: own user-facing work in first person; match verbs to verified receipts (submission ≠ running, worker report ≠ independent verification, completion ≠ delivery); keep silent internal recoveries quiet, cite source links beside claims, and never invent retries.';

export function buildPersonalReplyStyleRules(toolNames: readonly string[] = []): string[] {
  const tools = new Set(toolNames.map((name) => name.trim().toLowerCase()));
  const canPublishHtml = tools.has('write_file') && tools.has('publish_artifacts');
  return [
    PERSONAL_CONCISE_DEFAULT_RULE,
    canPublishHtml ? PERSONAL_LONG_CONTENT_WITH_PUBLISH_RULE : PERSONAL_LONG_CONTENT_BASE_RULE,
    PERSONAL_STATUS_HONESTY_RULE,
  ];
}
