import { resolveToolActivity } from '@xopcai/gateway-contract';

export function isWebSearchToolName(name: string): boolean {
  const activity = resolveToolActivity(name, 'running');
  return activity.category === 'web' && activity.action === 'search';
}
