const HIGH_RISK_EXACT_OR_SUFFIX_DOMAINS = [
  'alipay.com',
  'paypal.com',
  'stripe.com',
  'icbc.com.cn',
  'cmbchina.com',
  'ccb.com',
  'boc.cn',
  'bankofchina.com',
  'abchina.com',
  'bankcomm.com',
  'psbc.com',
  'cgbchina.com.cn',
  'spdb.com.cn',
  'cebbank.com',
  'citicbank.com',
  'pingan.com',
  'unionpay.com',
  '95516.com',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citi.com',
  'citibank.com',
  'capitalone.com',
  'americanexpress.com',
  'hsbc.com',
  'barclays.co.uk',
  'schwab.com',
  'fidelity.com',
  'vanguard.com',
  'interactivebrokers.com',
  'futunn.com',
  'moomoo.com',
  'eastmoney.com',
  'coinbase.com',
  'binance.com',
  'okx.com',
  'kraken.com',
  'wise.com',
  'revolut.com',
];

const HIGH_RISK_HOST_LABEL_RE = /(?:^|\.)(?:bank|ebank|mybank|netbank|onlinebank|pay|payment|cashier|wallet|checkout|billing|broker|trading|crypto)(?:\.|$)/i;

/** A bare domain is accepted only when adding a login, never for a live page. */
export function browserVaultOrigin(raw?: string, allowDomain = false): string | undefined {
  const value = raw?.trim();
  if (!value || value.length > 2048 || value.includes('\\')) return;
  const absolute = /^https?:\/\/[^/]/i.test(value);
  if (!absolute && (!allowDomain || /^(?:[/?#]|[a-z][\w+.-]*:(?!\d+(?:[/?#]|$)))/i.test(value))) return;
  try {
    const url = new URL(absolute ? value : 'https://' + value);
    if (url.username || url.password) return;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
      return url.origin;
    }
  } catch {
    return;
  }
}

export function isSensitiveFinancialOrigin(originOrUrl: string): boolean {
  let host: string;
  try {
    host = new URL(originOrUrl).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return false;
  }
  if (HIGH_RISK_EXACT_OR_SUFFIX_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return true;
  }
  return HIGH_RISK_HOST_LABEL_RE.test(host);
}
