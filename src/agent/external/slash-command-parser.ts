const LEADING_SLASH_COMMAND_RE = /^\/([^/\s@]+)(?:@[^/\s]+)?(?:\s+([\s\S]*))?$/;

/**
 * Parse a leading `/command` token from user input, ignoring filesystem paths like `/Users/...`.
 */
export function parseExternalLeadingSlashCommand(
  content: string,
): { name: string; args: string } | null {
  const trimmed = content.trim();
  const match = LEADING_SLASH_COMMAND_RE.exec(trimmed);
  if (!match) return null;
  return {
    name: match[1]!.toLowerCase(),
    args: match[2]?.trim() ?? '',
  };
}

/**
 * True when `content` begins with a slash command token (not a filesystem path).
 * External drivers must preserve leading slash commands at offset 0 so native runtimes parse them.
 */
export function isExternalLeadingSlashCommand(content: string): boolean {
  return parseExternalLeadingSlashCommand(content) !== null;
}
