import type { ResponseLanguage } from '../../../i18n/response-language.js';

function formatLanguageDisplayName(value?: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (/^zh(?:[-_]cn|[-_]hans)?$/i.test(trimmed)) return 'Simplified Chinese';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(trimmed) ?? trimmed;
  } catch {
    /* Profiles may use a descriptive language name instead of a locale code. */
    return trimmed;
  }
}

export function buildResponseLanguageSection(
  language: ResponseLanguage,
  agentLanguage?: string,
  userLocale?: string,
  options?: { compact?: boolean },
): string {
  const primaryLanguage = formatLanguageDisplayName(agentLanguage);
  const preferredUserLanguage = formatLanguageDisplayName(userLocale);
  const fallbackLanguage = preferredUserLanguage ?? primaryLanguage;
  const target =
    language === 'zh-CN'
      ? 'Write all user-facing prose in Simplified Chinese.'
      : language === 'en'
        ? 'Write all user-facing prose in English.'
        : 'Write user-facing prose in the language of the current user request.';

  if (options?.compact) {
    return [
      '## Response Language',
      `- ${target}`,
      '- Keep code, commands, paths, identifiers, URLs, and quotes intact; do not duplicate bilingually.',
    ].join('\n');
  }

  const autoFallbackClause = preferredUserLanguage && primaryLanguage && primaryLanguage !== preferredUserLanguage
    ? ` (fall back to user locale ${preferredUserLanguage}, or else Agent primary language ${primaryLanguage})`
    : fallbackLanguage
      ? ` (fall back to ${fallbackLanguage})`
      : '';

  return [
    '## Response Language',
    `- Default: ${target}`,
    '- Explicit user language instructions override the default: current-turn override first (one-turn exceptions do not erase a standing preference), then active conversation preference (persists across unrelated profile updates and compaction until changed or revoked; revocation clears without setting a new preference), then the default. Only the user’s own instructions set a preference.',
    ...(language === 'en'
      ? ['- Fixed English applies even when the question, conversation, or sources use another language unless overridden by the user.']
      : []),
    ...(language === 'auto'
      ? [`- Infer language from the user’s request, ignoring runtime metadata, quotes, and sources. On system triggers or attachment-only messages with no identifiable language, follow the latest actual user message${autoFallbackClause}.`]
      : []),
    '- Keep code, commands, paths, identifiers, API names, URLs, quotes, and proper nouns intact; do not duplicate answers bilingually.',
  ].join('\n');
}
