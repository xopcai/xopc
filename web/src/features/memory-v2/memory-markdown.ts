/**
 * Helpers for editing Memory 2.0 Markdown documents across visual (`BlockEditor`),
 * source (`MarkdownEditor`), and preview (`MarkdownView`) modes without corrupting
 * YAML frontmatter or structured memory entry markers.
 */

/** Split leading YAML frontmatter (`--- ... ---`) from the editable Markdown body. */
export function splitMemoryMarkdownFrontMatter(content: string): {
  frontMatter: string;
  body: string;
} {
  const match = content.match(/^(---\r?\n[\s\S]*?\r?\n---(?:\r?\n)*)/);
  if (!match) return { frontMatter: '', body: content };
  return { frontMatter: match[1], body: content.slice(match[1].length) };
}

/**
 * Unescape bracketed memory entry markers that `prosemirror-markdown` / `tiptap-markdown`
 * may backslash-escape during visual-editor serialization:
 * - Date prefixes: `[2026-12-10]`, `[2026-12-10 -> 2026-12-14]`
 * - Entry badges: `[置顶]`, `[pinned]`, `[硬规则]`, `[rule]`
 */
export function normalizeMemoryMarkdownBody(body: string): string {
  return body
    .split('\n')
    .map((line) => {
      if (!/^\s*[-*]\s+/.test(line)) return line;
      return line
        .replace(
          /^(\s*[-*]\s+(?:\[[ xX]\]\s+)?)\\\[(\d{4}-\d{2}-\d{2}(?:\s*(?:→|->|~)\s*\d{4}-\d{2}-\d{2})?)\\\]/,
          '$1[$2]',
        )
        .replace(
          /\\\[(置顶|pinned|硬规则|rule)\\\]/gi,
          '[$1]',
        );
    })
    .join('\n');
}

/** Replace only the body of a Memory 2.0 Markdown document while preserving YAML frontmatter verbatim. */
export function replaceMemoryMarkdownBody(content: string, body: string): string {
  const { frontMatter } = splitMemoryMarkdownFrontMatter(content);
  const normalizedBody = normalizeMemoryMarkdownBody(body);
  if (!frontMatter) return normalizedBody;
  const separator = frontMatter.endsWith('\n') ? '' : '\n';
  return `${frontMatter}${separator}${normalizedBody}`;
}
