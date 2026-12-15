/** Only bypass the Markdown pipeline for literal text with no possible markup or links. */
export function longLiteral(markdown: string) {
  if (markdown.length < 16_384) return null;
  if (!/[^\p{L}\p{M}\p{N} ，。！？；：、（）「」《》…]/u.test(markdown) && !markdown.startsWith(' ')) {
    return { kind: 'paragraph' as const, text: markdown };
  }
  // Beyond the syntax-highlighting budget, plain top-level fences are literal.
  // Leave indented, nested, embedded and chart/diagram fences to the full parser.
  if (markdown.length < 102_400 || !markdown.startsWith('```') || markdown.includes('\r')
    || markdown.includes('\0')) return null;
  const open = /^```([a-zA-Z0-9_+-]+)\n/.exec(markdown);
  if (!open || open[1] === 'mermaid' || open[1] === 'chart' || open[1] === 'math') return null;
  const start = open[0].length;
  const close = markdown.indexOf('```', start);
  if (close !== -1 && (markdown[close - 1] !== '\n' || !/^```\n?$/.test(markdown.slice(close)))) return null;
  const end = close === -1 ? markdown.length : close;
  return { kind: 'code' as const, language: open[1], incomplete: close < 0,
    text: markdown.slice(start, end - (end > start && markdown[end - 1] === '\n' ? 1 : 0)) };
}
