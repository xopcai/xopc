import type { BrowserActionInput, BrowserNode, BrowserRiskLevel, BrowserWebMcpTool } from '@xopcai/browser-control-contract';

export const DESTRUCTIVE_PATTERN = /\b(delete|remove|erase|destroy|cancel subscription|close account|terminate|revoke|purge)\b|(?:关闭账户|注销|删除|移除|清空|撤销|解绑)/i;
export const EXTERNAL_EFFECT_PATTERN = /\b(send|submit|publish|post|pay|buy|purchase|checkout|place order|order|transfer|approve|merge|confirm|apply|save|reply)\b|(?:发送|提交|发布|支付|购买|下单|结算|转账|同意|审批|通过|合并|确认|确定|保存|回复)/i;
export const LINK_EXTERNAL_EFFECT_PATTERN = /\b(pay|buy|purchase|checkout|place order|transfer|approve|merge|publish|submit|send|confirm|apply|save|reply)\b|(?:支付|购买|下单|结算|转账|审批|提交|发布|发送|确认|保存|回复)/i;
export const READ_QUERY_BUTTON_PATTERN = /^\s*(?:search|filter|find|query|refresh|reload|sort|搜索|筛选|查找|查询|刷新|排序)\s*$/i;

const RISK_RANK: Record<BrowserRiskLevel, number> = {
  read: 0,
  draft: 1,
  external_effect: 2,
  destructive: 3,
  sensitive: 4,
};

export function maxBrowserRisk(a: BrowserRiskLevel, b: BrowserRiskLevel): BrowserRiskLevel {
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b;
}

export function classifyVisualTargetRisk(targetDescription: string): BrowserRiskLevel {
  if (DESTRUCTIVE_PATTERN.test(targetDescription)) return 'destructive';
  if (EXTERNAL_EFFECT_PATTERN.test(targetDescription)) return 'external_effect';
  return 'draft';
}

export function classifyWebMcpToolRisk(toolName: string, tool?: BrowserWebMcpTool): BrowserRiskLevel {
  const label = `${toolName} ${tool?.description ?? ''}`;
  if (tool?.annotations?.destructiveHint || DESTRUCTIVE_PATTERN.test(label)) return 'destructive';
  if (tool?.annotations?.consequentialHint || EXTERNAL_EFFECT_PATTERN.test(label)) return 'external_effect';
  // Default-safe: only explicitly readOnlyHint=true tools classify as read-only!
  if (tool?.annotations?.readOnlyHint === true) return 'read';
  return 'external_effect';
}

export function classifyBrowserRisk(
  input: BrowserActionInput,
  target?: BrowserNode,
  webMcpTool?: BrowserWebMcpTool,
): BrowserRiskLevel {
  if (input.action === 'webmcp_call') {
    return classifyWebMcpToolRisk(input.toolName, webMcpTool);
  }
  if (input.action === 'upload') return 'sensitive';
  if (input.action === 'click_at') return 'external_effect';
  if (input.action === 'fill') {
    if (target?.states.includes('sensitive')) return 'sensitive';
    if (input.submit) return 'external_effect';
    return 'draft';
  }
  if (input.action === 'press') {
    if (input.key === 'Enter' && target?.states.includes('submit')) return 'external_effect';
    return 'draft';
  }
  if (input.action === 'select' || input.action === 'scroll' || input.action === 'drag') {
    return 'draft';
  }
  if (input.action === 'hover' || input.action === 'hover_at') return 'read';
  if (input.action !== 'click') return 'read';
  const label = `${target?.role ?? ''} ${target?.name ?? ''} ${target?.description ?? ''}`;
  if (DESTRUCTIVE_PATTERN.test(label)) return 'destructive';
  if (target?.role === 'link') {
    return LINK_EXTERNAL_EFFECT_PATTERN.test(label) ? 'external_effect' : 'read';
  }
  if (target?.states.includes('submit')) {
    if (target.states.includes('get-form') && target.name && READ_QUERY_BUTTON_PATTERN.test(target.name)) return 'draft';
    return 'external_effect';
  }
  if (EXTERNAL_EFFECT_PATTERN.test(label)) return 'external_effect';
  return 'draft';
}
