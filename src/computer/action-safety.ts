import { computerActionInputs, type ComputerAction } from '@xopcai/computer-control-contract';

export interface ComputerActionRisk {
  highRisk: boolean;
  category?: 'destructive' | 'financial' | 'external_send';
  controlLabel?: string;
  reason?: string;
}

interface ObservedElement {
  id?: string;
  ref?: string;
  role?: string;
  label?: string;
  title?: string;
  name?: string;
  frame?: { x: number; y: number; width: number; height: number };
  bounds?: { x: number; y: number; width: number; height: number };
}

const DESTRUCTIVE_CONTROL_PATTERN = /\b(delete|remove|erase|destroy|cancel subscription|close account|terminate|revoke|purge|empty trash|uninstall|format)\b|(?:删除|移除|注销|关闭账户|清空|撤销|解绑|卸载|销毁|清空废纸篓)/i;
const FINANCIAL_CONTROL_PATTERN = /\b(pay|buy|purchase|checkout|place order|transfer|confirm payment|wire)\b|(?:支付|购买|下单|结算|转账|付款|确认支付)/i;
const EXTERNAL_SEND_CONTROL_PATTERN = /\b(send|publish|post|submit|broadcast|tweet|reply all)\b|(?:发送|发布|提交|群发|确认发送)/i;

function parseObservedElements(summary?: string): ObservedElement[] {
  if (!summary) return [];
  try {
    const parsed = JSON.parse(summary) as { elements?: unknown };
    return Array.isArray(parsed?.elements)
      ? parsed.elements.filter((element): element is ObservedElement => Boolean(element && typeof element === 'object'))
      : [];
  } catch {
    return [];
  }
}

function elementText(el: ObservedElement): string {
  return [el.label, el.title, el.name].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(' ').trim();
}

function matchControlRisk(label: string): ComputerActionRisk | undefined {
  if (!label) return undefined;
  if (DESTRUCTIVE_CONTROL_PATTERN.test(label)) {
    return {
      highRisk: true,
      category: 'destructive',
      controlLabel: label,
      reason: `Destructive UI control "${label}" requires explicit confirmation.`,
    };
  }
  if (FINANCIAL_CONTROL_PATTERN.test(label)) {
    return {
      highRisk: true,
      category: 'financial',
      controlLabel: label,
      reason: `Financial UI control "${label}" requires explicit confirmation.`,
    };
  }
  if (EXTERNAL_SEND_CONTROL_PATTERN.test(label)) {
    return {
      highRisk: true,
      category: 'external_send',
      controlLabel: label,
      reason: `External send/publish control "${label}" requires explicit confirmation.`,
    };
  }
  return undefined;
}

function findElementByRef(elements: readonly ObservedElement[], ref: string): ObservedElement | undefined {
  return elements.find((el) => el.ref === ref || el.id === ref);
}

function findElementAtPoint(
  elements: readonly ObservedElement[],
  point: { x: number; y: number },
): ObservedElement | undefined {
  const hits = elements.filter((el) => {
    const rect = el.frame ?? el.bounds;
    if (!rect || typeof rect.x !== 'number' || typeof rect.y !== 'number') return false;
    return point.x >= rect.x
      && point.x <= rect.x + rect.width
      && point.y >= rect.y
      && point.y <= rect.y + rect.height;
  });
  // Prefer the smallest containing control so a button wins over its parent container.
  hits.sort((a, b) => {
    const ra = a.frame ?? a.bounds!;
    const rb = b.frame ?? b.bounds!;
    return (ra.width * ra.height) - (rb.width * rb.height);
  });
  return hits[0];
}

/**
 * Assess whether a native desktop GUI action targets a destructive, financial, or
 * external-send control based on the current accessibility observation.
 */
export function assessComputerActionRisk(
  action: ComputerAction,
  observationSummary?: string,
): ComputerActionRisk {
  const elements = parseObservedElements(observationSummary);
  if (elements.length === 0) return { highRisk: false };

  const inputs = computerActionInputs(action);
  for (const step of inputs) {
    if (step.kind === 'typeText' || step.kind === 'setValue' || step.kind === 'scroll' || step.kind === 'wait') {
      continue;
    }
    if ('ref' in step && typeof step.ref === 'string') {
      const target = findElementByRef(elements, step.ref);
      const hit = target ? matchControlRisk(elementText(target)) : undefined;
      if (hit) return hit;
    }
    if ('point' in step && step.point && typeof step.point.x === 'number' && typeof step.point.y === 'number') {
      const target = findElementAtPoint(elements, step.point);
      const hit = target ? matchControlRisk(elementText(target)) : undefined;
      if (hit) return hit;
    }
  }
  return { highRisk: false };
}
