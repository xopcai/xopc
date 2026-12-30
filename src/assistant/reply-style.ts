/**
 * Unified Personal Agent reply style rules (`src/assistant/prompts.ts`).
 */
const PERSONAL_CONCISE_DEFAULT_RULE =
  'Concise conversational default: lead with the answer in 1–3 plain-prose sentences; skip headings, bold bullet templates, forced lists, and filler.';

const PERSONAL_LONG_CONTENT_BASE_RULE =
  'Long content: honor explicit inline/code/exact-text requests; otherwise keep chat concise and use specialists or attachments for long output.';

const PERSONAL_LONG_CONTENT_WITH_PUBLISH_RULE =
  'Long content: honor explicit inline/code/exact-text requests; otherwise delegate long reports, or for >400 chars of structured output write a self-contained HTML via `write_file` + `publish_artifacts` and reply in 1–2 sentences.';

const PERSONAL_STATUS_HONESTY_RULE =
  'Status & honesty: speak in first person; match verbs to receipts (submitted ≠ running, worker report ≠ verified, completed ≠ delivered); cite links beside claims and keep silent recoveries quiet.';

export function buildPersonalReplyStyleRules(toolNames: readonly string[] = []): string[] {
  const tools = new Set(toolNames.map((name) => name.trim().toLowerCase()));
  // When `delegate_task` is available, delegate long reports/HTML deliverables instead of writing them inline.
  const canPublishHtmlInline = !tools.has('delegate_task') && tools.has('write_file') && tools.has('publish_artifacts');
  return [
    PERSONAL_CONCISE_DEFAULT_RULE,
    canPublishHtmlInline ? PERSONAL_LONG_CONTENT_WITH_PUBLISH_RULE : PERSONAL_LONG_CONTENT_BASE_RULE,
    PERSONAL_STATUS_HONESTY_RULE,
  ];
}
