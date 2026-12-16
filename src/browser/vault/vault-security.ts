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

/**
 * Identify financial, banking, payment, brokerage, or crypto origins where
 * silent `auto` autofill must never be allowed (enforcing Muse's manual-only guardrail).
 */
export function isSensitiveFinancialOrigin(originOrUrl: string): boolean {
  let host: string;
  try {
    host = new URL(originOrUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (HIGH_RISK_EXACT_OR_SUFFIX_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    return true;
  }
  return HIGH_RISK_HOST_LABEL_RE.test(host);
}
