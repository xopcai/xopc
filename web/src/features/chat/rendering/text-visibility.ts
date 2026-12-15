import type { TextContent } from '../messages/messages.types';

// An append cannot turn a non-blank ordinary prefix into a silent reply. Avoid
// flattening a growing string in every shell subscriber while its row is offscreen.
const stableVisibleText = new WeakSet<TextContent>();

export function markAppendedText(previous: TextContent, next: TextContent) {
  if (!stableVisibleText.has(previous)) {
    const prefix = previous.text.trimStart();
    if (!prefix || prefix.startsWith('NO_REPLY') || 'NO_REPLY'.startsWith(prefix)) return;
    stableVisibleText.add(previous);
  }
  stableVisibleText.add(next);
}

export function sameTextVisibility(previous: TextContent, next: TextContent) {
  if (stableVisibleText.has(previous) && stableVisibleText.has(next)) return true;
  if (previous.text === next.text) return true;
  if (Boolean(previous.text.trim()) !== Boolean(next.text.trim())) return false;
  return ![previous.text, next.text].some(text => {
    const value = text.trimStart();
    return value.startsWith('NO_REPLY') || (value.length > 0 && 'NO_REPLY'.startsWith(value));
  });
}
