/**
 * Helpers for exporting chat session transcripts to workspace files (HTML wrapper).
 */

import { renderStandaloneBaseCssVars } from '../generated/standalone-html-tokens.js';

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function wrapMarkdownExportAsHtml(title: string, markdownBody: string): string {
  const safeTitle = escapeHtml(title);
  const body = escapeHtml(markdownBody);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>${safeTitle}</title>
  <style>
    ${renderStandaloneBaseCssVars()}
    body { font-family: var(--font-sans); background: var(--canvas); color: var(--text); max-width: 52rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; }
    h1 { font-weight: 600; letter-spacing: -0.02em; }
    pre { white-space: pre-wrap; word-break: break-word; font-family: var(--font-mono); background: var(--panel); padding: 1.25rem; border-radius: var(--radius-xl); box-shadow: var(--shadow-surface); }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  <pre>${body}</pre>
</body>
</html>
`;
}
