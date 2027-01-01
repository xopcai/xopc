export type SetupTransport = 'stdio' | 'streamable-http' | 'sse';

export function transportLabel(transport: SetupTransport | undefined, language: 'en' | 'zh') {
  if (transport === 'stdio') return language === 'zh' ? '本地进程 · stdio' : 'Local process · stdio';
  if (transport === 'streamable-http') return 'Streamable HTTP';
  if (transport === 'sse') return 'SSE';
  return '';
}
