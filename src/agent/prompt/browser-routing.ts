/** Pick one owner for the interactive workflow. Background scheduling is independent. */
export function browserRouting(tools: ReadonlySet<string>): string {
  if (!tools.has('browser_use')) return '';
  const owner = tools.has('delegate_subagent')
    ? 'Use `delegate_subagent(mode="browser")` for complex interactive flows and resume the same delegate via `resumeId`.'
    : 'Keep multi-step interactions in the same browser session.';
  return [
    '- Live web & browser UI tasks (including `localhost` checks) → use `browser_use` directly for short reads and work on the bound tab.',
    owner,
    'Honor the requested browser, tab and access mode. Set browserTarget="chrome" or "builtin" when specified. If unavailable, ask before switching.',
    'When login, QR sign-in, CAPTCHA, MFA, payment, or manual confirmation is needed, ALWAYS call `browser_use(action="request_user")` (never just reply in plain text, or the live browser preview will close). Observe again after handback before acting.',
    ...(tools.has('web_search') && tools.has('web_fetch')
      ? ['Reserve `web_search`/`web_fetch` for static documentation and simple factual lookups.'] : []),
  ].join(' ');
}
