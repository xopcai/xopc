import { stripUserMessageForDisplay } from '@xopcai/gateway-contract';
import { extractExternalLinksFromMessages, parseExternalLink } from '../projects/context-link-parser.js';

export function locator(url: string) {
  const parsed = parseExternalLink(url);
  if (!parsed) return;
  const u = new URL(parsed.normalizedUrl);
  if (u.protocol !== 'https:' || u.username || u.password) return;
  const pr = u.host === 'github.com' && u.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/|$)/i);
  return pr ? `https://github.com/${pr[1].toLowerCase()}/${pr[2].toLowerCase()}/pull/${pr[3]}` : parsed.normalizedUrl;
}
export function unquoted(text: string) {
  return stripUserMessageForDisplay(text).replace(
    /```[\s\S]*?(?:```|$)|`[^`\n]*`|^\s*>.*$|^[- ]*Forwarded message[\s\S]*/gim,
    '',
  );
}
export function links(text: string) {
  const clean = unquoted(text);
  return [
    ...new Set(
      extractExternalLinksFromMessages(
        [{ role: 'user', id: 'link', createdAt: 0, text: clean }],
        Number.MAX_SAFE_INTEGER,
      ).flatMap((x) => locator(x.target) ?? []),
    ),
  ];
}
