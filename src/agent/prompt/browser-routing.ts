/** Pick one owner for the interactive workflow. Background scheduling is independent. */
export function browserRouting(tools: ReadonlySet<string>): string {
  if (!tools.has('browser')) return '';
  const owner = tools.has('delegate_subagent')
    ? 'Use `delegate_subagent(mode="browser")` for multi-step flows (resume via `resumeId`).'
    : 'Keep multi-step flows in one browser session.';
  return [
    '- Live web & browser UI tasks (including `localhost`) → use `browser({ code })`.',
    owner,
    'Honor requested `browserTarget` (`chrome`|`builtin`), tab, and access mode; use `vault` for saved logins and `await user.takeover(...)` for CAPTCHA/MFA/payment/manual login.',
    ...(tools.has('web_search') && tools.has('web_fetch')
      ? ['Reserve `web_search`/`web_fetch` for static documentation and simple lookups.'] : []),
  ].join(' ');
}
