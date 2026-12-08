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
  value?: string;
  parent_index?: string | number;
  element_index?: string | number;
  frame?: { x: number; y: number; width: number; height: number };
  bounds?: { x: number; y: number; width: number; height: number };
}

const DESTRUCTIVE_CONTROL_PATTERN = /\b(delete|remove|erase|destroy|cancel subscription|close account|terminate|revoke|purge|empty trash|uninstall|format|permanently)\b|(?:删除|永久删除|移除|注销|关闭账户|清空|撤销|解绑|卸载|销毁|清空废纸篓)/i;
const FINANCIAL_CONTROL_PATTERN = /\b(pay|buy|purchase|checkout|place order|transfer|confirm payment|wire)\b|(?:支付|购买|下单|结算|转账|付款|确认支付)/i;
const EXTERNAL_SEND_CONTROL_PATTERN = /\b(send|publish|post|submit|broadcast|tweet|reply all)\b|(?:发送|发布|提交|群发|确认发送)/i;
const GENERIC_CONFIRM_PATTERN = /^\s*(ok|confirm|continue|yes|allow|proceed|apply|done|确定|确认|继续|是|允许|好的)\s*$/i;

function parseObservedElements(summary?: string): { elements: ObservedElement[]; text: string } {
  if (!summary) return { elements: [], text: '' };
  try {
    const parsed = JSON.parse(summary) as { elements?: unknown; text?: unknown };
    const elements = Array.isArray(parsed?.elements)
      ? parsed.elements.filter((element): element is ObservedElement => Boolean(element && typeof element === 'object'))
      : [];
    return { elements, text: typeof parsed?.text === 'string' ? parsed.text : '' };
  } catch {
    return { elements: [], text: '' };
  }
}

function elementText(el: ObservedElement): string {
  return [el.label, el.title, el.name].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(' ').trim();
}

function matchControlRisk(label: string, contextSource?: string): ComputerActionRisk | undefined {
  if (!label) return undefined;
  const suffix = contextSource ? ` (in context: "${contextSource.slice(0, 80)}")` : '';
  if (DESTRUCTIVE_CONTROL_PATTERN.test(label)) {
    return {
      highRisk: true,
      category: 'destructive',
      controlLabel: contextSource ? `${label} / ${contextSource.slice(0, 40)}` : label,
      reason: `Destructive UI control "${label}"${suffix} requires explicit confirmation.`,
    };
  }
  if (FINANCIAL_CONTROL_PATTERN.test(label)) {
    return {
      highRisk: true,
      category: 'financial',
      controlLabel: contextSource ? `${label} / ${contextSource.slice(0, 40)}` : label,
      reason: `Financial UI control "${label}"${suffix} requires explicit confirmation.`,
    };
  }
  if (EXTERNAL_SEND_CONTROL_PATTERN.test(label)) {
    return {
      highRisk: true,
      category: 'external_send',
      controlLabel: contextSource ? `${label} / ${contextSource.slice(0, 40)}` : label,
      reason: `External send/publish control "${label}"${suffix} requires explicit confirmation.`,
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
  hits.sort((a, b) => {
    const ra = a.frame ?? a.bounds!;
    const rb = b.frame ?? b.bounds!;
    return (ra.width * ra.height) - (rb.width * rb.height);
  });
  return hits[0];
}

/**
 * Inherit dialog/sheet/alert warning text when clicking a generic confirmation button
 * such as "OK" / "确定" / "Continue" inside a destructive/payment/send modal.
 */
function contextualDialogRisk(target: ObservedElement, elements: readonly ObservedElement[], rawText: string): ComputerActionRisk | undefined {
  const label = elementText(target);
  if (!label || !GENERIC_CONFIRM_PATTERN.test(label)) return undefined;

  const dialogContext = elements
    .filter((el) => ['AXSheet', 'AXDialog', 'AXAlert', 'AXWindow', 'AXStaticText'].includes(String(el.role ?? '')))
    .map((el) => [el.label, el.title, el.name, el.value].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(' '))
    .filter(Boolean)
    .join(' | ');

  const combined = dialogContext || rawText;
  if (!combined) return undefined;
  const hit = matchControlRisk(combined);
  if (!hit) return undefined;
  return {
    ...hit,
    controlLabel: label,
    reason: `Confirming "${label}" inside a ${hit.category} prompt requires explicit confirmation.`,
  };
}

function hotkeyRisk(keys: readonly string[]): ComputerActionRisk | undefined {
  const lower = keys.map((k) => k.toLowerCase());
  const main = lower.at(-1);
  const mods = new Set(lower.slice(0, -1));
  if ((mods.has('cmd') || mods.has('ctrl')) && (main === 'return' || main === 'enter')) {
    return {
      highRisk: true,
      category: 'external_send',
      controlLabel: keys.join('+'),
      reason: `Shortcut "${keys.join('+')}" commonly sends or submits content and requires explicit confirmation.`,
    };
  }
  if ((mods.has('cmd') && (main === 'backspace' || main === 'delete'))
    || (mods.has('shift') && main === 'delete')) {
    return {
      highRisk: true,
      category: 'destructive',
      controlLabel: keys.join('+'),
      reason: `Shortcut "${keys.join('+')}" can permanently delete items and requires explicit confirmation.`,
    };
  }
  return undefined;
}

/**
 * Context-aware risk assessment covering target control labels, parent dialog/alert
 * context for generic confirm buttons, and high-risk shortcuts.
 */
export function assessComputerActionRisk(
  action: ComputerAction,
  observationSummary?: string,
): ComputerActionRisk {
  const { elements, text } = parseObservedElements(observationSummary);
  const inputs = computerActionInputs(action);

  for (const step of inputs) {
    if (step.kind === 'pressKeys') {
      const hit = hotkeyRisk(step.keys);
      if (hit) return hit;
      continue;
    }
    if (step.kind === 'setValue' || step.kind === 'scroll' || step.kind === 'wait' || step.kind === 'hover' || step.kind === 'focus') {
      continue;
    }
    if (elements.length === 0) continue;
    let target: ObservedElement | undefined;
    if ('ref' in step && typeof step.ref === 'string') {
      target = findElementByRef(elements, step.ref);
    } else if ('point' in step && step.point && typeof step.point.x === 'number' && typeof step.point.y === 'number') {
      target = findElementAtPoint(elements, step.point);
    }
    if (!target) continue;
    const direct = matchControlRisk(elementText(target)) ??
      (step.kind === 'selectOption' ? matchControlRisk(step.label) : undefined);
    if (direct) return direct;
    const contextual = contextualDialogRisk(target, elements, text);
    if (contextual) return contextual;
  }
  return { highRisk: false };
}
