// @vitest-environment jsdom

import type { SessionContextSummary } from '@xopcai/gateway-contract';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig, type State } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchJson } from '@/lib/fetch';
import { useGatewayStore } from '@/stores/gateway-store';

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
    vi.mocked(fetchJson).mockReset().mockImplementation(async (url) => ({ summary: summary(String(url).includes('/two/') ? 'two' : 'one') }));
  });
  afterEach(async () => {
    act(() => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    container.remove();
    vi.restoreAllMocks();
  });

  it('refetches a new proposal on immediate reopen even within the app cache interval', async () => {
    let created = false;
    const draft = { id: 'sub', revision: 1, state: 'draft', resource: 'T42', purpose: 'Interactive proposal',
      mode: 'collect', notification: 'on_change', selectors: [{ source: 'tasks', type: 'task.changed.v2' }] };
    vi.mocked(fetchJson).mockImplementation(async url => String(url).includes('event-subscriptions')
      ? { subscriptions: created ? [draft] : [], recent: [], sources: [] }
      : { summary: { ...summary('one'), eventSubscriptionsEnabled: true } });
    await render({}, 2000);
    await toggle();
    expect(document.body.textContent).toContain('Ask in chat to follow a task.');
    await toggle();
    created = true;
    await toggle();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Interactive proposal'));
  });

  it('shows the connected account and submits the confirmed plan digest', async () => {
    const draft = { id:'sub',revision:1,state:'draft',resource:'gmail:thread01',purpose:'Follow this thread',
      mode:'collect',notification:'on_change',selectors:[{source:'connected:internal',type:'message.received'}],
      watch:{definition:'gmail.thread',scope:{threadId:'thread01'},label:'mail@example.org',status:'pending'},planDigest:'digest' };
    vi.mocked(fetchJson).mockImplementation(async url => String(url).includes('event-subscriptions')
      ? {subscriptions:[draft],recent:[],sources:[]}
      : {summary:{...summary('one'),eventSubscriptionsEnabled:true}});
    await render();
    await toggle();
    expect(document.body.textContent).toContain('mail@example.org');
    expect(document.body.textContent).toContain('thread01');
    expect(document.body.textContent).not.toContain('connected:internal');
    const activate=Array.from(document.body.querySelectorAll('button')).find(b=>b.textContent==='activate');
    await act(async()=>activate!.click());
    expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/one/event-subscriptions'),
      expect.objectContaining({method:'POST',body:JSON.stringify({id:'sub',revision:1,action:'activate',planDigest:'digest'})}));
  });

  it('shows when each scope started and confirms detaching a revoked secondary account', async () => {
    const selector = { source: 'connected:private', type: 'message.received' };
    const sub = {
      id: 'sub',
      revision: 3,
      state: 'paused',
      unavailable: true,
      resource: 'PR',
      purpose: 'Review',
      mode: 'collect',
      notification: 'on_change',
      selectors: [selector],
      watches: [
        { definition: 'github.pull', scope: { url: 'PR' }, label: 'Reviewer', startedAt: 12345, status: 'pending' },
        {
          definition: 'gmail.thread',
          scope: { threadId: 'mail' },
          label: 'Inbox',
          status: 'needs_auth',
          removable: true,
          selector,
        },
      ],
    };
    vi.mocked(fetchJson).mockImplementation(async (url) =>
      String(url).includes('event-subscriptions')
        ? { subscriptions: [sub], recent: [], sources: [] }
        : { summary: { ...summary('one'), eventSubscriptionsEnabled: true } },
    );
    await render();
    await toggle();
    expect(document.body.textContent).toContain('Listening since');
    expect(document.body.textContent).toContain('Check access for this account');
    expect(document.body.textContent).not.toContain(selector.source);
    const remove = Array.from(document.body.querySelectorAll('button')).filter(
      (b) => b.textContent === 'Remove this source',
    );
    expect(remove).toHaveLength(1);
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await act(async () => remove[0].click());
    expect(vi.mocked(fetchJson).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    await act(async () => remove[0].click());
    expect(fetchJson).toHaveBeenCalledWith(
      expect.stringContaining('/one/event-subscriptions'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ id: 'sub', revision: 3, action: 'remove', selector }),
      }),
    );
  });

  it('displays all watch scopes and creates a migration preview without activating it', async () => {
    const base={purpose:'Follow',mode:'collect',notification:'on_change',selectors:[],state:'active',revision:2};
    const old={...base,id:'old',resource:'legacy',canMigrate:true,migrationAccounts:[{toolkit:'gmail',definition:'gmail.thread'}]};
    const watches=[{definition:'slack.channel',scope:{channelId:'C123'},label:'Team',transport:'live',gap:true},
      {definition:'github.pull',scope:{url:'https://github.com/test/repo/pull/418'},label:'Reviewer',verificationOnly:true}];
    const rule={...base,id:'new',resource:'review',migration:'preview',state:'draft',watch:watches[0],watches};
    vi.mocked(fetchJson).mockImplementation(async url=>String(url).includes('event-subscriptions')
      ? {subscriptions:[old,rule],recent:[],sources:[{source:'gmail.thread',accounts:[{label:'Mail',accountRef:'account'}]}]}
      : {summary:{...summary('one'),eventSubscriptionsEnabled:true}});
    await render();
    await toggle();
    const text=document.body.textContent;
    for(const part of ['Managed channel trigger','Signal gap','C123','Reviewer','No PR updates','Updates may be missed'])expect(text).toContain(part);
    const migrate=Array.from(document.body.querySelectorAll('button')).find(b=>b.textContent==='Preview switch to connected accounts');
    await act(async()=>migrate!.click());
    expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/one/event-subscriptions'),
      expect.objectContaining({method:'POST',body:JSON.stringify({action:'migrate',id:'old',revision:2,accounts:{}})}));
  });

  it('lists a confirmed event selector and cancels only its revision', async () => {
    const sub = { id:'sub1',revision:2,state:'active',resource:'T42',purpose:'Follow task',
      mode:'immediate', notification:'always',selectors:[{source:'tasks',type:'task.changed.v2'}] };
    const confirm = vi.spyOn(window,'confirm').mockReturnValue(true);
    vi.mocked(fetchJson).mockImplementation(async (url,init) => String(url).includes('event-subscriptions')
      ? {subscriptions:init?.method==='POST'?[]:[sub],recent:[],sources:[]}
      : {summary:{...summary('one'),eventSubscriptionsEnabled:true}});
    await render();
    await toggle();
    expect(document.body.textContent).toContain('task.changed.v2');
    const cancel = Array.from(document.body.querySelectorAll('button')).find(b=>b.textContent==='cancel');
    await act(async()=>cancel!.click());
    expect(confirm).toHaveBeenCalledOnce();
    expect(fetchJson).toHaveBeenCalledWith(expect.stringContaining('/one/event-subscriptions'),
      expect.objectContaining({method:'POST',body:JSON.stringify({id:'sub1',revision:2,action:'cancel'})}));
    expect(document.body.textContent).not.toContain('task.changed.v2');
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

  it('renders external PR/Slack context items with agent summaries and supports pinning to project', async () => {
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
    expect(document.body.textContent).toContain('Fix auth refresh race condition');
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
  });
});
