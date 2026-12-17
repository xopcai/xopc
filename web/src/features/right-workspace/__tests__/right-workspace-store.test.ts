// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { useGatewayStore } from '@/stores/gateway-store';
import { useRightWorkspaceStore as workspace } from '@/stores/right-workspace-store';

beforeEach(() => { workspace.getState().reset(); workspace.getState().setScope('parent'); });

describe('right workspace transitions', () => {
  it('opens and closes Personal details independently from the active file', () => {
    const s = workspace.getState();
    const file = s.openFile({ path: 'report.html' });
    s.openAssistantTasks('parent');
    expect(workspace.getState().panes.parent).toMatchObject({ open: true, activeId: file, assistantDetailsOpen: true });
    s.closeAssistantTasks('parent');
    expect(workspace.getState().panes.parent).toMatchObject({ open: true, activeId: file });
    expect(workspace.getState().panes.parent.assistantDetailsOpen).toBeUndefined();
    s.remove(file);
    expect(workspace.getState().panes.parent.open).toBe(false);
  });

  it('keeps Personal details open when previewing a file from the task panel', () => {
    const s = workspace.getState();
    s.openAssistantTasks('parent');
    const file = s.openFile({ path: 'report.html' });
    expect(workspace.getState().panes.parent).toMatchObject({ activeId: file, assistantDetailsOpen: true });
    s.remove(file);
    expect(workspace.getState().panes.parent).toMatchObject({ open: true, activeId: 'personal-tasks' });
    expect(workspace.getState().panes.parent.assistantDetailsOpen).toBeUndefined();
  });

  it.each(['home', 'files', 'file', 'browser', 'sidechat', 'terminal'] as const)('closes the workspace when its last %s tab is removed', (kind) => {
    const s = workspace.getState();
    if (kind === 'home') s.openTools();
    else if (kind === 'files') s.openFiles();
    else if (kind === 'file') s.openFile({ path: 'report.md' });
    else if (kind === 'browser') s.openBrowser();
    else if (kind === 'terminal') s.openTerminal();
    else s.addSideChat('last', 'Side chat', 'parent');
    s.remove(workspace.getState().panes.parent.activeId!);
    expect(workspace.getState().panes.parent).toEqual({ open: false, tabs: [], activeId: null });
    expect(JSON.parse(sessionStorage.getItem('xopc:right-workspace:v1')!).panes.parent.open).toBe(false);
    s.setOpen(true);
    expect(workspace.getState().panes.parent).toMatchObject({ open: true, tabs: [{ kind: 'home' }] });
  });

  it('returns to an existing tab when the files tab closes', () => {
    const s = workspace.getState();
    const home = s.openTools();
    s.openTools();
    s.openFiles();
    s.remove(workspace.getState().panes.parent.activeId!);
    expect(workspace.getState().panes.parent).toMatchObject({ open: true, activeId: home, tabs: [{ id: home }] });
  });

  it('replaces an unedited preview in place and preserves its return destination', () => {
    const s = workspace.getState();
    s.addSideChat('source', 'Source', 'parent');
    const first = s.openFile({ path: 'a.md' });
    const next = s.openFile({ path: 'b.md' });
    expect(next).not.toBe(first);
    expect(workspace.getState().panes.parent.tabs.map((t) => t.id)).toEqual(['side:source', next]);
    expect(workspace.getState().panes.parent.tabs[1]).toMatchObject({ preview: true, returnTo: 'side:source' });
    s.remove(next);
    expect(workspace.getState().panes.parent.activeId).toBe('side:source');
  });

  it('keeps edited files after saving and replaces only the remaining preview', () => {
    const s = workspace.getState();
    const edited = s.openFile({ path: 'edited.md' });
    s.setFileStatus(edited, 'dirty');
    s.setFileStatus(edited, null);
    const preview = s.openFile({ path: 'preview.md' });
    expect(s.openFile({ path: 'edited.md' })).toBe(edited);
    const next = s.openFile({ path: 'next.md' });
    const pane = workspace.getState().panes.parent;
    expect(pane.tabs.map((t) => t.id)).toEqual([edited, next]);
    expect(pane.tabs[0]).toMatchObject({ preview: false });
    expect(pane.tabs.some((t) => t.id === preview)).toBe(false);
    expect(pane.activeId).toBe(next);
  });

  it('retains a manually kept file and isolates previews between workspaces', () => {
    const s = workspace.getState();
    const kept = s.openFile({ path: 'kept.md' });
    s.keepFileOpen(kept);
    const parentPreview = s.openFile({ path: 'parent.md' });
    s.openFile({ path: 'other.md' }, 'other');
    s.openFile({ path: 'replacement.md' }, 'other');
    expect(workspace.getState().panes.parent.tabs.map((t) => t.id)).toEqual([kept, parentPreview]);
    expect(workspace.getState().panes.other.tabs).toHaveLength(1);
  });

  it('reuses the preview for attachments without retaining the previous payload', () => {
    const s = workspace.getState();
    s.openFile({ attachment: { name: 'first.txt', content: 'first' } });
    const next = s.openFile({ attachment: { name: 'second.txt', content: 'second' } });
    expect(workspace.getState().panes.parent.tabs).toHaveLength(1);
    expect(workspace.getState().panes.parent.tabs[0]).toMatchObject({ id: next, title: 'second.txt', preview: true });
  });

  it('mixes files and side chats, deduplicates files, and returns to the source on close', () => {
    const s = workspace.getState();
    s.addSideChat('s1', 'Analysis', 'parent');
    const id = s.openFile({ path: 'report.md', conversationId: 'parent' });
    const second = s.openFile({ path: './report.md', conversationId: 'parent', line: 8 });
    expect(id).toBe(second);
    expect(workspace.getState().panes.parent.tabs.map((t) => t.kind)).toEqual(['sidechat', 'file']);
    expect(workspace.getState().panes.parent.tabs[1]).toMatchObject({ line: 8, returnTo: 'side:s1' });
    s.remove(id);
    expect(workspace.getState().panes.parent.activeId).toBe('side:s1');
    s.remove('side:s1');
    expect(workspace.getState().panes.parent).toEqual({ open: false, tabs: [], activeId: null });
  });

  it('isolates same-named files by root and each parent conversation', () => {
    const s = workspace.getState();
    const a = s.openFile({ path: 'report.md', projectId: 'a' });
    s.keepFileOpen(a);
    const b = s.openFile({ path: 'report.md', projectId: 'b' });
    s.setScope('other');
    s.openFile({ path: 'report.md', projectId: 'a' });
    expect(a).not.toBe(b);
    expect(workspace.getState().panes.parent.tabs).toHaveLength(2);
    expect(workspace.getState().panes.other.tabs).toHaveLength(1);
  });

  it('merges resolved aliases without losing the active file or opening it again', () => {
    const s = workspace.getState();
    const a = s.openFile({ path: 'report.md', conversationId: 'parent' });
    s.resolveFileIdentity(a, 'resource');
    s.keepFileOpen(a);
    const b = s.openFile({ path: '/project/report.md', conversationId: 'parent', line: 9 });
    s.resolveFileIdentity(b, 'resource');
    expect(workspace.getState().panes.parent.tabs).toHaveLength(1);
    expect(workspace.getState().panes.parent.activeId).toBe(a);
    expect(s.openFile({ path: '/project/report.md', conversationId: 'parent' })).toBe(a);
  });

  it('never merges away an edited file', () => {
    const s = workspace.getState();
    const a = s.openFile({ path: 'report.md' });
    s.resolveFileIdentity(a, 'resource');
    s.keepFileOpen(a);
    const b = s.openFile({ path: '/project/report.md' });
    s.setFileStatus(b, 'dirty');
    s.resolveFileIdentity(b, 'resource');
    expect(workspace.getState().panes.parent.tabs).toHaveLength(2);
  });

  it('collapses without removing tabs and never selects a late background side chat', () => {
    const s = workspace.getState();
    const file = s.openFile({ path: 'report.md' });
    s.setOpen(false);
    s.addSideChat('background', 'Analysis', 'parent', false);
    expect(workspace.getState().panes.parent).toMatchObject({ open: false, activeId: file });
    s.setOpen(true);
    expect(workspace.getState().panes.parent.tabs).toHaveLength(2);
  });

  it('closing a background tab preserves the active tab and replaces a recreated side chat in place', () => {
    const s = workspace.getState();
    s.addSideChat('old', 'Analysis', 'parent');
    const file = s.openFile({ path: 'report.md' });
    s.replaceSideChat('old', 'new', 'parent');
    expect(workspace.getState().panes.parent.tabs[0]).toMatchObject({ id: 'side:new', sideChatId: 'new' });
    s.remove('side:new');
    expect(workspace.getState().panes.parent.activeId).toBe(file);
  });

  it('keeps anonymous local attachments distinct and excludes their payloads from storage', () => {
    const s = workspace.getState();
    const attachment = { name: 'same.txt', content: 'private payload' };
    const a = s.openFile({ attachment });
    expect(s.openFile({ attachment })).toBe(a);
    expect(s.openFile({ attachment: { ...attachment } })).not.toBe(a);
    const saved = sessionStorage.getItem('xopc:right-workspace:v1');
    expect(saved).not.toContain('private payload');
  });

  it('clears files and unsaved metadata when switching gateways', () => {
    const s = workspace.getState();
    const file = s.openFile({ path: 'report.md' });
    s.setFileStatus(file, 'dirty');
    useGatewayStore.setState({ baseUrl: 'http://workspace-test.invalid' });
    expect(workspace.getState().panes).toEqual({});
    expect(workspace.getState().fileStatus).toEqual({});
  });
  it('turns a tool start tab into files or a new side chat without adding nested tabs', () => {
    const s = workspace.getState();
    const home = s.openTools();
    s.openFiles();
    expect(workspace.getState().panes.parent.tabs).toHaveLength(1);
    expect(workspace.getState().panes.parent.tabs[0]).toMatchObject({ id: home, kind: 'files' });
    s.openTools();
    s.addSideChat('new', 'Side chat', 'parent');
    expect(workspace.getState().panes.parent.tabs.map((t) => t.kind)).toEqual(['files', 'sidechat']);
  });

  it('moves a new-chat workspace only through the explicit conversation handoff', () => {
    const s = workspace.getState();
    s.setScope('new');
    const file = s.openFile({ attachment: { name: 'draft.txt', content: 'unsent' } });
    s.migrateScope('new', 'created');
    expect(workspace.getState().panes.new).toBeUndefined();
    expect(workspace.getState().panes.created.activeId).toBe(file);
    expect(workspace.getState().scope).toBe('created');
  });

});

it('replaces home with a browser, allows duplicate URLs, and preserves sidechat/file tabs', () => {
  const s = workspace.getState();
  const file = s.openFile({ path: 'report.md' });
  s.addSideChat('s1', 'Side chat', 'parent');
  const home = s.openTools();
  expect(s.openBrowser('https://example.com/?x=1#hash')).toBe(home);
  const second = s.openBrowser('https://example.com/?x=1#hash');
  expect(second).not.toBe(home);
  expect(workspace.getState().panes.parent.tabs.map(t => t.kind)).toEqual(['file', 'sidechat', 'browser', 'browser']);
  s.updateBrowserTitle(home, 'Updated page');
  expect(workspace.getState().panes.parent.activeId).toBe(second);
  s.remove(second);
  expect(workspace.getState().panes.parent.activeId).toBe(home);
  expect(workspace.getState().panes.parent.tabs.some(t => t.id === file)).toBe(true);
});

it('does not persist browser URLs, titles or native identities in session storage', () => {
  const s = workspace.getState();
  s.openBrowser('https://example.com/callback?code=private');
  s.updateBrowserTitle(workspace.getState().panes.parent.activeId!, 'Private document');
  const saved = sessionStorage.getItem('xopc:right-workspace:v1')!;
  expect(saved).not.toContain('private');
  expect(saved).not.toContain('Private document');
  expect(JSON.parse(saved).panes.parent.tabs).toEqual([]);
});

it('reorders mixed sidechat and file tabs while keeping activeId and persistence intact', () => {
  const s = workspace.getState();
  s.addSideChat('s1', 'Side 1', 'parent');
  s.addSideChat('s2', 'Side 2', 'parent');
  const file = s.openFile({ path: 'report.md' });
  s.keepFileOpen(file);
  s.addSideChat('s3', 'Side 3', 'parent');

  expect(workspace.getState().panes.parent.tabs.map((t) => t.id)).toEqual(['side:s1', 'side:s2', file, 'side:s3']);
  expect(workspace.getState().panes.parent.activeId).toBe('side:s3');

  // Move last tab before first tab.
  s.reorderTabs('side:s3', 'side:s1', 'before', 'parent');
  expect(workspace.getState().panes.parent.tabs.map((t) => t.id)).toEqual(['side:s3', 'side:s1', 'side:s2', file]);
  expect(workspace.getState().panes.parent.activeId).toBe('side:s3');

  // Move first tab after side:s2.
  s.reorderTabs('side:s3', 'side:s2', 'after', 'parent');
  expect(workspace.getState().panes.parent.tabs.map((t) => t.id)).toEqual(['side:s1', 'side:s2', 'side:s3', file]);

  // No-op when inserting right back into original position.
  s.reorderTabs('side:s2', 'side:s1', 'after', 'parent');
  expect(workspace.getState().panes.parent.tabs.map((t) => t.id)).toEqual(['side:s1', 'side:s2', 'side:s3', file]);

  // Persisted order in sessionStorage matches.
  const persistedIds = (JSON.parse(sessionStorage.getItem('xopc:right-workspace:v1')!).panes.parent.tabs as Array<{ id: string }>)
    .map((t) => t.id);
  expect(persistedIds).toEqual(['side:s1', 'side:s2', 'side:s3', file]);
});

it('opens terminals inside the unified tab bar, replaces home in place, toggles via toggleTerminal, and skips sessionStorage', () => {
  const s = workspace.getState();
  const file = s.openFile({ path: 'report.md' });
  const home = s.openTools();
  const firstTerm = s.openTerminal();
  expect(firstTerm).not.toBe(home);
  expect(workspace.getState().panes.parent.tabs.map((t) => t.kind)).toEqual(['file', 'terminal']);
  expect(workspace.getState().panes.parent.activeId).toBe(firstTerm);

  // Update CWD updates tab title to basename and preserves full cwd.
  s.updateTerminalCwd(firstTerm, '/Users/alice/develop/github/xopc');
  expect(workspace.getState().panes.parent.tabs[1]).toMatchObject({
    kind: 'terminal',
    title: 'xopc',
    cwd: '/Users/alice/develop/github/xopc',
  });

  // toggleTerminal hides workspace when active tab is already a terminal, then reopens it.
  s.toggleTerminal();
  expect(workspace.getState().panes.parent.open).toBe(false);
  expect(workspace.getState().panes.parent.tabs).toHaveLength(2);

  s.toggleTerminal();
  expect(workspace.getState().panes.parent).toMatchObject({ open: true, activeId: firstTerm });

  // Switching to file then toggleTerminal activates existing terminal instead of spawning a duplicate.
  s.activate(file);
  s.toggleTerminal();
  expect(workspace.getState().panes.parent).toMatchObject({ open: true, activeId: firstTerm });
  expect(workspace.getState().panes.parent.tabs).toHaveLength(2);

  // Opening a second terminal via New tab -> Terminal replaces the New tab in place.
  s.openTools();
  const secondTerm = s.openTerminal();
  expect(workspace.getState().panes.parent.tabs.map((t) => t.kind)).toEqual(['file', 'terminal', 'terminal']);
  expect(workspace.getState().panes.parent.activeId).toBe(secondTerm);

  // Terminal tabs are excluded from sessionStorage persistence.
  const saved = JSON.parse(sessionStorage.getItem('xopc:right-workspace:v1')!).panes.parent.tabs as Array<{ kind: string }>;
  expect(saved.map((t) => t.kind)).toEqual(['file']);

  // Closing the second terminal returns to the first terminal.
  s.remove(secondTerm);
  expect(workspace.getState().panes.parent.activeId).toBe(firstTerm);
});
