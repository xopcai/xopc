/**
 * Formats a raw subagent transcript (JSON array of messages or plain text) into
 * a clean, readable turn-by-turn view instead of dumping raw JSON to TextViewer.
 */
export function formatSubagentTranscript(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '(empty transcript)';
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
    return raw;
  }
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const messages = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { messages?: unknown[] }).messages)
        ? (parsed as { messages: unknown[] }).messages
        : null;
    if (!messages || messages.length === 0) {
      return '(no messages in subagent transcript)';
    }

    const sections: string[] = [];
    messages.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const rec = entry as Record<string, unknown>;
      const role = typeof rec.role === 'string' ? rec.role.toUpperCase() : 'MESSAGE';
      const toolName = typeof rec.toolName === 'string' ? ` (${rec.toolName})` : '';
      const text = extractMessageText(rec.content);
      const body = text || '(no text content)';
      sections.push(`── ${idx + 1}. ${role}${toolName} ──\n${body}`);
    });
    return sections.length ? sections.join('\n\n') : '(no readable messages)';
  } catch {
    return raw;
  }
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      parts.push(b.text.trim());
    } else if (b.type === 'toolCall' && typeof b.name === 'string') {
      const argPreview = b.arguments ? summarizeCompact(b.arguments) : '';
      parts.push(`[tool_call] ${b.name}${argPreview ? ` ${argPreview}` : ''}`);
    } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
      const snippet = b.thinking.trim().slice(0, 240);
      parts.push(`[thinking] ${snippet}${b.thinking.trim().length > 240 ? '…' : ''}`);
    }
  }
  return parts.join('\n');
}

function summarizeCompact(value: unknown): string {
  try {
    const str = typeof value === 'string' ? value : JSON.stringify(value);
    return str.length > 160 ? `${str.slice(0, 157)}…` : str;
  } catch {
    return '';
  }
}
