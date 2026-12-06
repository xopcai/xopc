import type { A2uiSurfacePresentation, McpAppPresentation } from '@xopcai/gateway-contract';

export interface ChannelUiFallbackAction {
  id: string;
  label: string;
  actionName: string;
}

export interface ChannelUiFallback {
  text: string;
  actions: ChannelUiFallbackAction[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveButtonLabel(
  buttonNode: Record<string, unknown>,
  componentsById: Map<string, Record<string, unknown>>,
): string | null {
  if (typeof buttonNode.label === 'string' && buttonNode.label.trim()) {
    return buttonNode.label.trim().slice(0, 48);
  }
  if (typeof buttonNode.child === 'string') {
    const child = componentsById.get(buttonNode.child);
    if (child && typeof child.text === 'string' && child.text.trim()) {
      return child.text.trim().slice(0, 48);
    }
  }
  return null;
}

function extractA2uiQuickActions(presentation: A2uiSurfacePresentation): ChannelUiFallbackAction[] {
  const componentsById = new Map<string, Record<string, unknown>>();
  for (const msg of presentation.messagesV1) {
    const list = 'createSurface' in msg
      ? msg.createSurface.components
      : 'updateComponents' in msg
        ? msg.updateComponents.components
        : undefined;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (isRecord(item) && typeof item.id === 'string') {
        componentsById.set(item.id, item);
      }
    }
  }

  const actions: ChannelUiFallbackAction[] = [];
  for (const [id, node] of componentsById.entries()) {
    if (node.component !== 'Button') continue;
    const actionObj = isRecord(node.action) ? node.action : null;
    const eventObj = actionObj && isRecord(actionObj.event) ? actionObj.event : null;
    const actionName = eventObj && typeof eventObj.name === 'string' ? eventObj.name.trim() : '';
    const label = resolveButtonLabel(node, componentsById);
    if (!actionName || !label) continue;
    actions.push({ id, label, actionName });
    if (actions.length >= 4) break;
  }
  return actions;
}

/**
 * Formats an L1 A2UI surface or L2 MCP App into a safe, concise textual fallback
 * (plus bounded quick actions for channels like Telegram/Weixin/TUI that cannot render rich UI).
 */
export function formatUiSurfaceForChannel(
  presentation: A2uiSurfacePresentation | McpAppPresentation,
  options: { supportsButtons?: boolean } = {},
): ChannelUiFallback {
  if (presentation.kind === 'mcp_app') {
    const header = `[${presentation.title} · MCP ${presentation.serverName}]`;
    return {
      text: `${header}\n${presentation.fallbackMarkdown}`.trim(),
      actions: [],
    };
  }

  const actions = options.supportsButtons ? extractA2uiQuickActions(presentation) : [];
  const statusSuffix = presentation.status === 'submitted'
    ? ' (Submitted)'
    : presentation.status === 'closed'
      ? ' (Closed)'
      : '';
  const text = `${presentation.title}${statusSuffix}\n${presentation.fallbackMarkdown}`.trim();
  return { text, actions };
}
