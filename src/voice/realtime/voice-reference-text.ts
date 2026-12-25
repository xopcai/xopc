function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1');
}

/** Strip noisy markdown syntax and long URLs while preserving all factual names, dates, and conclusions. */
export function formatVoiceReferenceText(text: string): string {
  const withoutLinks = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)\s]+(?:\s+"[^"]*")?\)/giu, '$1');
  const lines: string[] = [];
  for (const rawLine of withoutLinks.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/u.test(trimmed)) continue;
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2) {
      const cells = trimmed
        .slice(1, -1)
        .split(/(?<!\\)\|/u)
        .map(cell => stripInlineMarkdown(cell.replace(/\\\|/gu, '|').trim()))
        .filter(Boolean);
      if (cells.length === 2) {
        lines.push(`${cells[0]}: ${cells[1]}`);
        continue;
      }
      if (cells.length > 0) {
        lines.push(cells.join(' — '));
        continue;
      }
    }
    const cleaned = stripInlineMarkdown(rawLine.replace(/^#{1,6}\s+/u, '')).trimEnd();
    lines.push(cleaned);
  }
  return lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim();
}
