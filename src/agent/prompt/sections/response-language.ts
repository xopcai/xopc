import type { ResponseLanguage } from '../../../i18n/response-language.js';

export function buildResponseLanguageSection(language: ResponseLanguage, agentLanguage?: string): string {
  let primaryLanguage = agentLanguage?.trim();
  if (primaryLanguage) {
    try { primaryLanguage = new Intl.DisplayNames(['en'], { type: 'language' }).of(primaryLanguage) ?? primaryLanguage; }
    catch { /* Profiles may use a descriptive language name instead of a locale code. */ }
  }
  const target =
    language === 'zh-CN'
      ? 'Write all user-facing prose in Simplified Chinese.'
      : language === 'en'
        ? 'Write all user-facing prose in English.'
        : 'Write user-facing prose in the language of the current user request.';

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
      `- On system triggers, ignore their language and follow the latest actual user message${primaryLanguage ? ` (or ${primaryLanguage})` : ''}.`,
      ...(primaryLanguage ? [`- Only when the current user message has no identifiable language, fall back to the Agent primary language: ${primaryLanguage}.`] : []),
    ] : []),
    '- Revocation clears the preference; its language sets no new preference.',
    '- Only the user’s own instructions establish a preference.',
    '- Keep code, commands, paths, identifiers, API names, URLs, quotations and proper nouns when translation loses precision.',
    '- Use the selected language throughout. Do not duplicate the answer bilingually. No restoration commentary.',
  ].join('\n');
}
