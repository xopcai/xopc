import type { BrowserActionInput, BrowserNode, BrowserRiskLevel } from '@xopcai/browser-control-contract';

const DESTRUCTIVE_PATTERN = /\b(delete|remove|erase|destroy|cancel subscription|close account|terminate|revoke|purge)\b|(?:关闭账户|注销|删除|移除|清空|撤销|解绑)/i;
const EXTERNAL_EFFECT_PATTERN = /\b(send|submit|publish|post|pay|buy|purchase|checkout|place order|order|transfer|approve|merge|confirm|apply|save|reply)\b|(?:发送|提交|发布|支付|购买|下单|结算|转账|同意|审批|通过|合并|确认|确定|保存|回复)/i;

export function classifyBrowserRisk(input: BrowserActionInput, target?: BrowserNode): BrowserRiskLevel {
  if (input.action === 'upload') return 'sensitive';
  if (input.action === 'fill') {
    if (target?.states.includes('sensitive')) return 'sensitive';
    if (input.submit) return 'external_effect';
    return 'draft';
  }
  if (input.action === 'press') {
    if (input.key === 'Enter' && target?.states.includes('submit')) return 'external_effect';
    return 'draft';
  }
  if (input.action === 'select' || input.action === 'scroll') {
    return 'draft';
  }
  if (input.action === 'hover') return 'read';
  if (input.action !== 'click') return 'read';
  const label = `${target?.role ?? ''} ${target?.name ?? ''} ${target?.description ?? ''}`;
  if (DESTRUCTIVE_PATTERN.test(label)) return 'destructive';
  if (target?.states.includes('submit')) return 'external_effect';
  if (EXTERNAL_EFFECT_PATTERN.test(label)) return 'external_effect';
  return 'draft';
}
