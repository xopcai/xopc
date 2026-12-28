// @vitest-environment jsdom

import type { SessionContextSummary } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig, type State } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import * as workspaceApi from '@/features/workspace/workspace-api';
import { useGatewayStore } from '@/stores/gateway-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import {
  parseContextFileTarget,
  resolveContextItemAction,
  resolveContextItemVisual,
  typeBadgeLabel,
} from '../context-item-actions';
import { sessionContextCopy } from '../session-context-copy';
import { mergeContextSources } from '../merge-context-sources';
import { formatDisplayPath, SessionContextPanel, type SessionContextPanelProps } from '../session-context-panel';

vi.mock('@/lib/fetch', () => ({ fetchJson: vi.fn() }));
vi.mock('../../session/local-session-drafts', () => ({ readLocalSessionDraft: vi.fn(async () => undefined) }));

describe('session context panel', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let cache: Map<string, State<SessionContextSummary>>;
  const summary = (conversationId: string): SessionContextSummary => ({
    conversationId, observedAt: new Date().toISOString(), work: { project: { id: conversationId, title: `Project ${conversationId}` } },
    sources: [{ kind: 'note', id: 'note-a', title: 'Source note', origins: [{ kind: 'session' }] }],
    sourcesHasMore: false, unavailableSections: [],
    environment: { kind: 'managed_worktree', rootPath: '/tmp/worktree', available: true, detached: true, headSha: '1234567890' },
  });
  const render = async (props: Partial<SessionContextPanelProps> = {}, dedupingInterval = 0) => {
    const merged = { conversationId: 'one', ...props };
    await act(async () => root.render(<SWRConfig value={{ provider: () => cache, dedupingInterval }}><MemoryRouter initialEntries={['/chat/one?view=full']}>
      <SessionContextPanel key={merged.conversationId ?? 'new'} {...merged} />
    </MemoryRouter></SWRConfig>));
  };
  const toggle = async () => { await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Chat info"]')!.click()); };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    cache = new Map();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useGatewayStore.setState({ conversationId: undefined });
    useRightWorkspaceStore.getState().reset();
    useRightWorkspaceStore.getState().setScope('one');
    vi.mocked(fetchJson).mockReset().mockImplementation(async (url) => ({ summary: summary(String(url).includes('/two/') ? 'two' : 'one') }));
  });
  afterEach(async () => {
    act(() => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    container.remove();
    vi.restoreAllMocks();
  });

  it('merges the same Note while keeping its durable relation and pending state', () => {
    expect(mergeContextSources(summary('one').sources, [{ kind: 'note', sourceId: 'note-a', title: 'Draft', expectedVersion: 'v2' }])).toEqual([
      { ...summary('one').sources[0], pending: true },
    ]);
  });

  it('keeps different source kinds with the same id distinct', () => {
    expect(mergeContextSources(summary('one').sources, [
      { kind: 'file', sourceId: 'note-a', title: 'note-a.ts', expectedVersion: 'v1' },
    ]).map(({ kind, id, pending }) => [kind, id, pending])).toEqual([
      ['note', 'note-a', false], ['file', 'note-a', true],
    ]);
  });

  it('shows files, chats, MCP resources, and unsent attachments without implying a lasting link', async () => {
    vi.mocked(fetchJson).mockResolvedValue({ summary: { ...summary('one'), sources: [
      { kind: 'file', id: 'file-1', title: 'src/example.ts', fileKind: 'file', origins: [{ kind: 'recent' }] },
      { kind: 'session', id: 'other-chat', title: 'Other chat', origins: [{ kind: 'recent' }] },
      { kind: 'mcp_resource', id: 'issue-42', title: 'Issue #42', origins: [{ kind: 'recent' }] },
    ] } });
    await render({ draftAttachments: [{ id: 'draft-image', title: 'screenshot.png' }] });
    await toggle();
    expect(document.body.textContent).toContain('Recently used');
    expect(document.body.textContent).toContain('src/example.ts');
    expect(document.querySelector('a[href="/chat/other-chat"]')).not.toBeNull();
    expect(document.querySelector('a[href*="issue-42"]')).toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click());
    expect(document.body.textContent).toContain('screenshot.png');
    expect(document.body.textContent).toContain('Pending send');
  });

  it('shows draft context before session creation without requesting a missing session', async () => {
    await render({ conversationId: null, project: { id: 'draft', name: 'Draft project' }, draftRefs: [{ kind: 'note', sourceId: 'draft-note', title: 'Draft source', expectedVersion: 'v2' }] });
    await toggle();
    expect(fetchJson).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Draft project');
    expect(document.body.textContent).toContain('Pending send');
    expect(document.querySelector('a[href*="draft-note"]')).not.toBeNull();
  });

  it('shows provenance, actual detached HEAD and existing navigation', async () => {
    await render({ draftRefs: [{ kind: 'note', sourceId: 'note-a', title: 'Draft source', expectedVersion: 'v2' }] });
    await toggle();
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.getAttribute('href'))).toContain('/chat/one?view=full&note=note-a');
    expect(document.body.textContent).toContain('Linked to chat · Pending send');
    expect(document.body.textContent).toContain('Detached HEAD · 12345678');
    expect(document.body.textContent).not.toContain('Linked sources do not mean');
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.getAttribute('href'))).toContain('/chat/one?view=full&preview=%2Fprojects%2Fone');
    expect(document.querySelector('[aria-label="Copy environment path"]')).not.toBeNull();
  });

  it('closes on session switch and never shows the previous session while loading', async () => {
    await render(); await toggle();
    vi.mocked(fetchJson).mockImplementation(() => new Promise(() => {}));
    await render({ conversationId: 'two' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Project one');
    await toggle();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain('Project one');
  });

  it('does not reuse a summary after gateway credentials change', async () => {
    await render(); await toggle();
    vi.mocked(fetchJson).mockImplementation(() => new Promise(() => {}));
    await act(async () => useGatewayStore.setState({ conversationId: 'another-device' }));
    expect(document.body.textContent).not.toContain('Project one');
  });

  it('does not refresh on completion events while closed; refreshes when opened', async () => {
    await render();
    const calls = vi.mocked(fetchJson).mock.calls.length;
    await act(async () => window.dispatchEvent(new CustomEvent('run-completed')));
    expect(fetchJson).toHaveBeenCalledTimes(calls);
    await toggle();
    expect(vi.mocked(fetchJson).mock.calls.length).toBeGreaterThan(calls);
    await act(async () => {
      window.dispatchEvent(new CustomEvent('run-completed'));
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    expect(vi.mocked(fetchJson).mock.calls.length).toBeGreaterThan(calls + 1);
  });

  it('renders unavailable notes without leaking a stale draft title or a link', async () => {
    vi.mocked(fetchJson).mockResolvedValue({ summary: { ...summary('one'), sources: [{ kind: 'note', id: 'note-a', unavailable: true, origins: [{ kind: 'session' }] }] } });
    await render({ draftRefs: [{ kind: 'note', sourceId: 'note-a', title: 'Stale draft', expectedVersion: 'v1' }] });
    await toggle();
    expect(document.body.textContent).not.toContain('Stale draft');
    expect(document.body.textContent).toContain('Temporarily unavailable');
    expect(Array.from(document.querySelectorAll('a')).map((a) => a.getAttribute('href'))).not.toContain('/chat/one?view=full&note=note-a');
  });

  it('hides cached object titles after a failed refresh', async () => {
    await render(); await toggle();
    expect(document.body.textContent).toContain('Project one');
    vi.mocked(fetchJson).mockRejectedValue(new Error('Forbidden'));
    await act(async () => {
      window.dispatchEvent(new CustomEvent('run-completed'));
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    expect(document.body.textContent).not.toContain('Project one');
    expect(document.body.textContent).not.toContain('Source note');
    expect(document.body.textContent).toContain('Temporarily unavailable');
  });

  it('keeps new-project context closed and never displays an environment picker in the header', async () => {
    await render({ conversationId: null, project: { id: 'code', name: 'Code', workspaceRoot: '/repo' } });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await toggle();
    expect(document.body.textContent).toContain('Code');
    expect(document.querySelector('[aria-label="New session environment"]')).toBeNull();
    expect(document.body.textContent).not.toContain('Create session');
    expect(fetchJson).not.toHaveBeenCalled();
  });

  it('offers a new-session link for an existing environment, never an in-place switch', async () => {
    await render({ project: { id: 'one', name: 'Code', workspaceRoot: '/repo' } });
    await toggle();
    expect(document.querySelector('a[href="/chat/new?projectId=one"]')?.textContent).toContain('another environment');
    expect(document.querySelector('[aria-label="New session environment"]')).toBeNull();
  });

  it('shortens home paths for display while preserving full path tooltip and shows agent/independent badges', async () => {
    expect(formatDisplayPath('/Users/alice/.xopc/workspace/main')).toBe('~/.xopc/workspace/main');
    expect(formatDisplayPath('/home/alice/repo')).toBe('~/repo');
    expect(formatDisplayPath('/tmp/worktree')).toBe('/tmp/worktree');

    vi.mocked(fetchJson).mockResolvedValue({
      summary: {
        conversationId: 'one',
        observedAt: new Date().toISOString(),
        work: {},
        sources: [],
        sourcesHasMore: false,
        unavailableSections: [],
        environment: { kind: 'local_checkout', rootPath: '/Users/alice/.xopc/workspace/main', available: true },
      },
    });
    await render({ agentName: 'Assistant', temporary: true, executionDeviceAction: <div data-testid="device-picker">Devices</div> });
    await toggle();
    expect(document.body.textContent).toContain('Independent chat');
    expect(document.body.textContent).toContain('Temporary');
    expect(document.body.textContent).toContain('Assistant');
    expect(document.body.textContent).toContain('~/.xopc/workspace/main');
    expect(document.querySelector('[title="/Users/alice/.xopc/workspace/main"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="device-picker"]')).not.toBeNull();
  });

  it('defers executionDeviceAction while session context is loading', async () => {
    vi.mocked(fetchJson).mockImplementation(() => new Promise(() => {}));
    await render({ executionDeviceAction: <div data-testid="device-picker">Devices</div> });
    await toggle();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="device-picker"]')).toBeNull();
  });

  it('renders single-line context items without inline summaries and supports link/pin/dismiss/curate actions', async () => {
    vi.mocked(fetchJson).mockResolvedValue({
      summary: {
        ...summary('one'),
        environment: {
          kind: 'local_checkout',
          rootPath: '/Users/alice/today-cloud',
          available: true,
          branch: 'dev',
          repoUrl: 'https://github.com/acme/today-cloud',
        },
        contextItems: [
          {
            id: 'ctx-1',
            kind: 'link',
            category: 'pr_review',
            scope: 'project',
            origin: 'agent',
            title: 'PR #418 Review',
            summary: 'Fix auth refresh race condition',
            subtitle: 'acme/today-cloud',
            target: 'https://github.com/acme/today-cloud/pull/418#discussion_r1',
            url: 'https://github.com/acme/today-cloud/pull/418#discussion_r1',
            provider: 'github',
            pinned: false,
            updatedAt: 2000,
          },
          {
            id: 'extracted:slack',
            kind: 'link',
            category: 'discussion',
            scope: 'session',
            origin: 'extracted',
            title: 'Slack thread',
            subtitle: 'acme.slack.com',
            target: 'https://acme.slack.com/archives/C123/p17300',
            url: 'https://acme.slack.com/archives/C123/p17300',
            provider: 'slack',
            updatedAt: 1500,
          },
        ],
      },
    });

    await render();
    await toggle();

    expect(document.body.textContent).toContain('Context & links');
    expect(document.body.textContent).toContain('PR #418 Review');
    expect(document.body.textContent).not.toContain('Fix auth refresh race condition');
    expect(document.body.textContent).not.toContain('acme/today-cloud');
    expect(document.body.textContent).toContain('Slack thread');
    expect(document.querySelector('a[href="https://github.com/acme/today-cloud"]')).not.toBeNull();
    expect(document.querySelector('a[href="https://github.com/acme/today-cloud/pull/418#discussion_r1"]')).not.toBeNull();

    const pinButton = document.querySelector<HTMLButtonElement>('[aria-label="Pin to project"]');
    expect(pinButton).not.toBeNull();
    await act(async () => { pinButton!.click(); });

    const postCall = vi.mocked(fetchJson).mock.calls.find(
      ([url, init]) => String(url).includes('/api/projects/one/context') && init?.method === 'POST',
    );
    expect(postCall).toBeDefined();

    // Extracted items can be dismissed via POST /context-items/dismiss
    const removeButtons = document.querySelectorAll<HTMLButtonElement>('[aria-label="Remove"]');
    expect(removeButtons.length).toBeGreaterThanOrEqual(2);
    await act(async () => { removeButtons[1]?.click(); });
    const dismissCall = vi.mocked(fetchJson).mock.calls.find(
      ([url, init]) => String(url).includes('/api/sessions/one/context-items/dismiss') && init?.method === 'POST',
    );
    expect(dismissCall).toBeDefined();

    // Clicking Curate triggers POST /context-items/curate
    const curateButton = document.querySelector<HTMLButtonElement>('[aria-label="Curate"]');
    expect(curateButton).not.toBeNull();
    await act(async () => { curateButton!.click(); });
    const curateCall = vi.mocked(fetchJson).mock.calls.find(
      ([url, init]) => String(url).includes('/api/sessions/one/context-items/curate') && init?.method === 'POST',
    );
    expect(curateCall).toBeDefined();
  });

  it('opens workspace file preview when clicking a file context item and opens a detail dialog for fact items', async () => {
    const resolveFile = vi.spyOn(workspaceApi, 'resolveWorkspaceFileReference').mockResolvedValue({
      fileId: 'file-ctx-1',
      workspaceRelativePath: 'output/phase1-credits-ledger-antiabuse-design.md',
      absolutePath: '/tmp/worktree/output/phase1-credits-ledger-antiabuse-design.md',
      exists: true,
      mtimeMs: 1234,
      capabilities: ['preview'],
    } as Awaited<ReturnType<typeof workspaceApi.resolveWorkspaceFileReference>>);

    vi.mocked(fetchJson).mockResolvedValue({
      summary: {
        ...summary('one'),
        contextItems: [
          {
            id: 'ctx-file',
            kind: 'file',
            category: 'code',
            scope: 'session',
            origin: 'agent',
            title: 'Phase 1 Credits Design',
            summary: 'Multi-bucket ledger design',
            subtitle: 'output/phase1-credits-ledger-antiabuse-design.md',
            target: 'output/phase1-credits-ledger-antiabuse-design.md:12',
            updatedAt: 2000,
          },
          {
            id: 'ctx-fact',
            kind: 'fact',
            category: 'decision',
            scope: 'session',
            origin: 'agent',
            title: 'Microcredits currency contract',
            summary: '1 Credit = 10,000 microcredits using BIGINT',
            target: 'decision:microcredits',
            updatedAt: 1900,
          },
        ],
      },
    });

    await render();
    await toggle();

    // Summaries and file subtitles are not shown inline in the list
    expect(document.body.textContent).toContain('Phase 1 Credits Design');
    expect(document.body.textContent).not.toContain('Multi-bucket ledger design');
    expect(document.body.textContent).not.toContain('output/phase1-credits-ledger-antiabuse-design.md');
    expect(document.body.textContent).toContain('Microcredits currency contract');
    expect(document.body.textContent).not.toContain('1 Credit = 10,000 microcredits using BIGINT');

    // Clicking the file item opens it in RightWorkspace and closes the popover
    const fileButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((btn) => btn.textContent?.includes('Phase 1 Credits Design'));
    expect(fileButton).toBeDefined();
    await act(async () => { fileButton!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(resolveFile).toHaveBeenCalledWith('output/phase1-credits-ledger-antiabuse-design.md', {
      projectId: 'one',
      conversationId: 'one',
    });
    expect(useRightWorkspaceStore.getState().panes.one.open).toBe(true);
    expect(useRightWorkspaceStore.getState().panes.one.tabs).toMatchObject([
      {
        kind: 'file',
        path: '/tmp/worktree/output/phase1-credits-ledger-antiabuse-design.md',
        line: 12,
      },
    ]);

    // Re-open popover and click the fact item -> closes popover and opens preview dialog with summary
    await toggle();
    const factButton = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((btn) => btn.textContent?.includes('Microcredits currency contract'));
    expect(factButton).toBeDefined();
    await act(async () => { factButton!.click(); });

    expect(document.body.textContent).toContain('1 Credit = 10,000 microcredits using BIGINT');
  });

  it('resolves context item click actions accurately across link, file, note, xopc deep link, and fact kinds', () => {
    expect(parseContextFileTarget('src/app.ts:42:10')).toEqual({
      path: 'src/app.ts',
      line: 42,
      kind: 'workspace-relative',
    });
    expect(parseContextFileTarget('Dockerfile')).toEqual({
      path: 'Dockerfile',
      kind: 'workspace-relative',
    });

    expect(resolveContextItemAction({
      id: '1', kind: 'file', category: 'code', scope: 'session', origin: 'agent',
      title: 'Design doc', target: 'output/design.md', updatedAt: 1,
    }, '/chat/one')).toEqual({
      kind: 'file',
      target: { path: 'output/design.md', kind: 'workspace-relative' },
    });

    expect(resolveContextItemAction({
      id: '2', kind: 'link', category: 'pr', scope: 'session', origin: 'extracted',
      title: 'PR', target: 'https://github.com/acme/repo/pull/1', url: 'https://github.com/acme/repo/pull/1', updatedAt: 1,
    }, '/chat/one')).toEqual({
      kind: 'external',
      url: 'https://github.com/acme/repo/pull/1',
    });

    expect(resolveContextItemAction({
      id: '3', kind: 'note', category: 'doc', scope: 'session', origin: 'pinned',
      title: 'Architecture note', target: 'note-123', updatedAt: 1,
    }, '/chat/one')).toEqual({
      kind: 'note',
      to: '/chat/one?note=note-123',
    });

    expect(resolveContextItemAction({
      id: '4', kind: 'file', category: 'other', scope: 'session', origin: 'pinned',
      title: 'Project link', target: 'xopc://open?kind=project&id=proj-1', updatedAt: 1,
    }, '/chat/one')).toEqual({
      kind: 'internal-route',
      to: '/chat/one?preview=%2Fprojects%2Fproj-1',
    });

    expect(resolveContextItemAction({
      id: '5', kind: 'fact', category: 'decision', scope: 'session', origin: 'agent',
      title: 'Key decision', summary: 'Details', target: 'decision:key', updatedAt: 1,
    }, '/chat/one')).toEqual({
      kind: 'preview',
    });
  });

  it('resolves context item icon badges, tones, and short type labels by kind, extension, and category without highlighting agent origin', () => {
    const zh = sessionContextCopy('zh');
    const en = sessionContextCopy('en');

    const htmlDesign = {
      id: '1', kind: 'file' as const, category: 'design' as const, scope: 'session' as const, origin: 'agent' as const,
      title: 'Tool Approval 浅色交互架构图', target: 'output/tool-approval.html', updatedAt: 1,
    };
    const htmlCode = {
      id: '2', kind: 'file' as const, category: 'code' as const, scope: 'session' as const, origin: 'agent' as const,
      title: 'PR #15584 工具权限说明 HTML', target: 'docs/permissions.htm:10', updatedAt: 1,
    };
    const blockerFact = {
      id: '3', kind: 'fact' as const, category: 'alert' as const, scope: 'session' as const, origin: 'agent' as const,
      title: 'PR #15584 仍有安全审查阻塞项', target: 'blocker:security', updatedAt: 1,
    };
    const decisionFact = {
      id: '4', kind: 'fact' as const, category: 'decision' as const, scope: 'session' as const, origin: 'agent' as const,
      title: '改用统一图标语义规则', target: 'decision:icons', updatedAt: 1,
    };
    const prLink = {
      id: '5', kind: 'link' as const, category: 'pr' as const, scope: 'session' as const, origin: 'extracted' as const,
      title: 'PR #15584', target: 'https://github.com/acme/repo/pull/15584', url: 'https://github.com/acme/repo/pull/15584', updatedAt: 1,
    };
    const prReviewLink = {
      id: '6', kind: 'link' as const, category: 'pr_review' as const, scope: 'session' as const, origin: 'agent' as const,
      title: 'PR #15584 Review', target: 'https://github.com/acme/repo/pull/15584/files', url: 'https://github.com/acme/repo/pull/15584/files', updatedAt: 1,
    };
    const tsFile = {
      id: '7', kind: 'file' as const, category: 'code' as const, scope: 'session' as const, origin: 'agent' as const,
      title: 'actions', target: 'web/src/context-item-actions.ts', updatedAt: 1,
    };
    const noteItem = {
      id: '8', kind: 'note' as const, category: 'doc' as const, scope: 'session' as const, origin: 'pinned' as const,
      title: 'Spec note', target: 'note-1', updatedAt: 1,
    };
    const commitLink = {
      id: '9', kind: 'link' as const, category: 'code' as const, scope: 'session' as const, origin: 'extracted' as const,
      title: 'Commit abc1234', target: 'https://github.com/acme/repo/commit/abc1234', url: 'https://github.com/acme/repo/commit/abc1234', updatedAt: 1,
    };

    expect(resolveContextItemVisual(htmlDesign)).toMatchObject({ tone: 'neutral', badgeKey: 'typeHtml' });
    expect(resolveContextItemVisual(htmlCode).icon).toBe(resolveContextItemVisual(htmlDesign).icon);
    expect(resolveContextItemVisual(htmlCode)).toMatchObject({ tone: 'neutral', badgeKey: 'typeHtml' });
    expect(resolveContextItemVisual(blockerFact)).toMatchObject({ tone: 'warning', badgeKey: 'typeBlocker' });
    expect(resolveContextItemVisual(decisionFact)).toMatchObject({ tone: 'neutral', badgeKey: 'typeDecision' });
    expect(resolveContextItemVisual(prLink)).toMatchObject({ tone: 'accent', badgeKey: 'typePr' });
    expect(resolveContextItemVisual(prReviewLink)).toMatchObject({ tone: 'accent', badgeKey: 'typePrReview' });
    expect(resolveContextItemVisual(prReviewLink).icon).not.toBe(resolveContextItemVisual(prLink).icon);
    expect(resolveContextItemVisual(tsFile)).toMatchObject({ tone: 'neutral', badgeKey: 'typeCode' });
    expect(resolveContextItemVisual(noteItem)).toMatchObject({ tone: 'neutral', badgeKey: 'typeNote' });
    expect(resolveContextItemVisual(commitLink)).toMatchObject({ tone: 'neutral', badgeKey: 'typeCommit' });

    expect(typeBadgeLabel(htmlDesign, zh)).toBe('HTML');
    expect(typeBadgeLabel(blockerFact, zh)).toBe('阻塞');
    expect(typeBadgeLabel(decisionFact, zh)).toBe('结论');
    expect(typeBadgeLabel(prReviewLink, zh)).toBe('评审');
    expect(typeBadgeLabel(noteItem, zh)).toBe('笔记');
    expect(typeBadgeLabel(blockerFact, en)).toBe('Blocker');
    expect(typeBadgeLabel(decisionFact, en)).toBe('Decision');
  });

  it('renders 24x24 rounded icon badges with restrained tones and type short labels in the context list', async () => {
    vi.mocked(fetchJson).mockResolvedValue({
      summary: {
        ...summary('one'),
        contextItems: [
          {
            id: 'ctx-html',
            kind: 'file',
            category: 'design',
            scope: 'session',
            origin: 'agent',
            title: 'Architecture Diagram',
            target: 'docs/arch.html',
            updatedAt: 3000,
          },
          {
            id: 'ctx-blocker',
            kind: 'fact',
            category: 'alert',
            scope: 'session',
            origin: 'agent',
            title: 'Security review blocker',
            summary: 'Needs auth check fix',
            target: 'blocker:security',
            updatedAt: 2500,
          },
          {
            id: 'ctx-pr',
            kind: 'link',
            category: 'pr',
            scope: 'project',
            origin: 'agent',
            pinned: true,
            title: 'PR #15584',
            target: 'https://github.com/acme/repo/pull/15584',
            url: 'https://github.com/acme/repo/pull/15584',
            updatedAt: 2000,
          },
        ],
      },
    });

    await render();
    await toggle();

    expect(document.body.textContent).toContain('HTML');
    expect(document.body.textContent).toContain('Blocker');
    expect(document.body.textContent).toContain('PR');
    // Neutral agent item must not receive accent styling; PR gets accent-soft, blocker gets warning-soft
    expect(document.querySelector('.size-6.rounded-md.bg-surface-inset.text-fg-muted')).not.toBeNull();
    expect(document.querySelector('.size-6.rounded-md.bg-warning-soft.text-warning-fg')).not.toBeNull();
    expect(document.querySelector('.size-6.rounded-md.bg-accent-soft.text-accent-fg')).not.toBeNull();
  });
});
