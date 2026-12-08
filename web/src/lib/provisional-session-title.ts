import {
  formatReadableProvisionalTitle,
  sanitizeSessionTitle,
} from '@xopcai/gateway-contract';

import { extractUserMessagePlainText } from '@/features/chat/messages/user-message-plain-text';

export { sanitizeSessionTitle };

/** Client-side provisional title from composer text (matches server `provisionalTitleFromUserText`). */
export function provisionalTitleFromUserText(raw: string): string | null {
  const plain = extractUserMessagePlainText([{ type: 'text', text: raw }]);
  return formatReadableProvisionalTitle(plain);
}

export function dispatchSessionTitleUpdated(conversationId: string, name: string): void {
  const key = conversationId.trim();
  const title = name.trim();
  if (!key || !title) return;
  window.dispatchEvent(
    new CustomEvent('session-updated', { detail: { key, name: title }, bubbles: true }),
  );
}
