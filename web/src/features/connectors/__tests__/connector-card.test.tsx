// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { zh } from '@/i18n/locales/zh-bundle';

import type { ConnectorDefinition } from '../connectors-api';
import { ConnectorCard } from '../components/connector-card';

const t = zh.connectorsSettings;

function makeConnector(overrides: Partial<ConnectorDefinition> = {}): ConnectorDefinition {
  return {
    id: 'tencent-docs',
    version: '1.0.0',
    displayName: '腾讯文档',
    description: '通过腾讯文档官方 MCP 搜索和读取文档。',
    category: 'docs',
    kind: 'mcp',
    source: 'store',
    capabilities: ['tools', 'runtime.mcp.streamableHttp', 'auth.oauth'],
    auth: { mode: 'oauth' },
    setup: {},
    runtime: { type: 'mcp', serverId: 'tencent-docs' },
    sourceMeta: { provider: 'official_mcp', official: true },
    ...overrides,
  };
}

describe('ConnectorCard', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('renders a clean borderless card without redundant status or capability chips', async () => {
    const connector = makeConnector();
    const onInstall = vi.fn();
    const onOpenDetails = vi.fn();

    await act(async () => root.render(
      <ConnectorCard
        connector={connector}
        installed={false}
        onInstall={onInstall}
        onOpenDetails={onOpenDetails}
        t={t}
      />,
    ));

    const article = container.querySelector('article');
    expect(article).not.toBeNull();
    expect(article?.className).not.toContain('border-edge');
    expect(container.querySelector('h3')?.textContent).toBe('腾讯文档');
    expect(container.textContent).toContain('官方 MCP');
    expect(container.textContent).toContain('通过腾讯文档官方 MCP 搜索和读取文档。');
    expect(container.textContent).not.toContain('未安装');
    expect(container.textContent).not.toContain('工具');

    const detailButton = container.querySelector<HTMLButtonElement>('button[aria-label="腾讯文档"]');
    const connectButton = container.querySelector<HTMLButtonElement>('button[aria-label="连接 腾讯文档"]');
    expect(detailButton).not.toBeNull();
    expect(connectButton?.textContent).toBe('连接');

    await act(async () => detailButton?.click());
    expect(onOpenDetails).toHaveBeenCalledWith(connector);
    expect(onInstall).not.toHaveBeenCalled();

    await act(async () => connectButton?.click());
    expect(onInstall).toHaveBeenCalledWith(connector);
    expect(onOpenDetails).toHaveBeenCalledTimes(1);
  });

  it('triggers onManage independently when installed', async () => {
    const connector = makeConnector({ id: 'dida365', displayName: '滴答清单' });
    const onInstall = vi.fn();
    const onManage = vi.fn();
    const onOpenDetails = vi.fn();

    await act(async () => root.render(
      <ConnectorCard
        connector={connector}
        installed
        onInstall={onInstall}
        onManage={onManage}
        onOpenDetails={onOpenDetails}
        t={t}
      />,
    ));

    const manageButton = container.querySelector<HTMLButtonElement>('button[aria-label="管理 滴答清单"]');
    expect(manageButton?.textContent).toContain('管理');

    await act(async () => manageButton?.click());
    expect(onManage).toHaveBeenCalledWith(connector);
    expect(onInstall).not.toHaveBeenCalled();
    expect(onOpenDetails).not.toHaveBeenCalled();
  });

  it('hides source subtitle when showSource is false', async () => {
    const connector = makeConnector({
      description: '搜索和读取文档。',
      sourceMeta: undefined,
    });

    await act(async () => root.render(
      <ConnectorCard
        connector={connector}
        installed={false}
        showSource={false}
        onInstall={vi.fn()}
        t={t}
      />,
    ));

    expect(container.textContent).not.toContain('官方 MCP');
    expect(container.querySelectorAll('p')).toHaveLength(1);
  });
});
