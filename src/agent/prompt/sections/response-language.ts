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

  const autoFallbackLine = preferredUserLanguage
    ? primaryLanguage && primaryLanguage !== preferredUserLanguage
      ? `- Only when neither the current nor any earlier user message has an identifiable language, fall back to the user locale (${preferredUserLanguage}), or else the Agent primary language (${primaryLanguage}).`
      : `- Only when neither the current nor any earlier user message has an identifiable language, fall back to the user locale: ${preferredUserLanguage}.`
    : primaryLanguage
      ? `- Only when neither the current nor any earlier user message has an identifiable language, fall back to the Agent primary language: ${primaryLanguage}.`
      : undefined;

  return [
    '## Response Language',
    `- Default: ${target}`,
    '- Explicit user language instructions override the default: use a current-turn override first, then the latest active conversation preference, then the default above.',
    '- A single-turn exception does not erase that preference. A different question language does not override it. Carry it across profile updates and compaction.',
    ...(language === 'en' ? [
      '- Fixed English applies even when the question, surrounding conversation or sources are in Chinese or another language. Use English for your own prose unless an explicit user reply-language instruction takes precedence.',
    ] : []),
    ...(language === 'auto' ? [
      '- Infer language each turn from the user’s request. Ignore runtime metadata, quotations and sources.',
      `- On system triggers or attachment-only messages with no identifiable language, ignore runtime metadata and follow the latest actual user message${fallbackLanguage ? ` (or ${fallbackLanguage})` : ''}.`,
      ...(autoFallbackLine ? [autoFallbackLine] : []),
    ] : []),
    '- Revocation clears the preference; its language sets no new preference.',
    '- Only the user’s own instructions establish a preference.',
    '- Keep code, commands, paths, identifiers, API names, URLs, quotations and proper nouns when translation loses precision.',
    '- Use the selected language throughout. Do not duplicate the answer bilingually. No restoration commentary.',
  ].join('\n');
}
