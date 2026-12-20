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
    ...(tools.has('request_secret')
      ? ['When a live web form needs missing user inputs that include sensitive values (e.g. password, token, ID), collect them in one `request_secret(delivery="tool", url=<page url>, fields=[...])` call (set `secret: false` on ordinary companion fields like name/email/phone and `secret: true` on sensitive fields) and pass the returned `secret-ref` handles into `browser_use` (or via `delegate_subagent(mode="browser", resumeId=...)`) to fill the form directly before stopping.']
      : []),
    'When direct on-page user interaction is required (login without Vault, QR sign-in, CAPTCHA, MFA/OTP, payment, or final manual confirmation/terms review), ALWAYS call `browser_use(action="request_user")` (never just reply in plain text, or the live browser preview will close). Observe again after handback before acting.',
    ...(tools.has('web_search') && tools.has('web_fetch')
      ? ['Reserve `web_search`/`web_fetch` for static documentation and simple factual lookups.'] : []),
  ].join(' ');
}
