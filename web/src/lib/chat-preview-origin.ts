/** Conversation pages that should stay mounted while viewing related products. */
export function isChatPreviewPath(pathname: string): boolean {
  return pathname === '/assistant' || pathname === '/automations' || pathname === '/chat' || pathname.startsWith('/chat/');
}
