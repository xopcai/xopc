/** Pick one owner for the interactive workflow. Background scheduling is independent. */
export function browserRouting(tools: ReadonlySet<string>): string {
  if (!tools.has('browser')) return '';
  const owner = tools.has('delegate_subagent')
    ? 'Use `delegate_subagent(mode="browser")` for complex interactive flows and resume via `resumeId`.'
    : 'Keep multi-step interactions in the same browser session.';
  return [
    '- Live web & browser UI tasks (including `localhost` checks) → use `browser({ code })` (Playwright JS: `page`, `vault`, `user`, `state`).',
    owner,
    'Honor requested browser (`browserTarget="chrome"|"builtin"`), tab, and access mode; ask before switching if unavailable.',
    'On login pages check `await vault.list()` and use `await vault.fill(id, { submit: true })`; when on-page user interaction is required (login without Vault, QR, CAPTCHA, MFA/OTP, payment, sensitive input, manual confirmation), ALWAYS call `await user.takeover({ category, reason })` rather than replying in plain text.',
    ...(tools.has('web_search') && tools.has('web_fetch')
      ? ['Reserve `web_search`/`web_fetch` for static documentation and simple factual lookups.'] : []),
  ].join(' ');
}
