/**
 * Replaces `{{key}}` placeholders in localized copy templates in a single pass.
 * Missing keys resolve to an empty string and substituted values are never re-interpolated.
 */
export function interpolateTemplate(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key] ?? ''));
}
