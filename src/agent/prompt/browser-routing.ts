/** Pick one owner for the interactive workflow. Background scheduling is independent. */
export function browserRouting(tools: ReadonlySet<string>): string {
  if (!tools.has('browser') && !tools.has('browser_use')) return '';
  const owner = tools.has('delegate_subagent')
    ? 'Use `delegate_subagent(mode="browser")` for complex interactive flows and resume the same delegate via `resumeId`.'
    : 'Keep multi-step interactions in the same browser session.';
  return [
    '- Live web & browser UI tasks (including `localhost` checks) → use `browser({ code })` running Playwright JS (`page`, `vault`, `user`, `state`).',
    owner,
    'Honor the requested browser, tab and access mode. Set browserTarget="chrome" or "builtin" when specified. If unavailable, ask before switching.',
    'Check `await vault.list()` on login pages and call `await vault.fill(id, { submit: true })` to inject saved credentials safely at the browser boundary. When direct on-page user interaction is required (login without Vault, QR sign-in, CAPTCHA, MFA/OTP, payment, sensitive form inputs, or manual confirmation), ALWAYS call `await user.takeover({ category, reason })` (never just reply in plain text, or the live browser preview will close).',
    ...(tools.has('web_search') && tools.has('web_fetch')
      ? ['Reserve `web_search`/`web_fetch` for static documentation and simple factual lookups.'] : []),
  ].join(' ');
}
