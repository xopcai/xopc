import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workspace = readFileSync(new URL('../entry/src/main/ets/view/WorkspaceView.ets', import.meta.url), 'utf8');
const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');
const files = readFileSync(new URL('../entry/src/main/ets/view/FilesView.ets', import.meta.url), 'utf8');
const notes = readFileSync(new URL('../entry/src/main/ets/view/NotesView.ets', import.meta.url), 'utf8');

describe('workspace list loading layout', () => {
  it('keeps bottom-docked collapsible search controls alongside the initial loading skeleton', () => {
    const searchIndex = workspace.indexOf('XopcBottomActionSearchBar({');
    expect(searchIndex).toBeGreaterThan(-1);
    expect(workspace).not.toContain('XopcPageSearchField({');
    expect(workspace).not.toContain("if (this.section === 'tasks') {\n        Row({ space: 8 })");
    expect(home).toContain('XopcDockSearchBar({');
  });

  it('docks file search at the bottom below navigable rows without adding a loading row', () => {
    const listStart = files.indexOf('List({ space: 0 })');
    const bottomSearch = files.indexOf('XopcPageBottomSearchBar({');
    const bottomActionSearch = files.indexOf('XopcBottomActionSearchBar({');
    expect(listStart).toBeGreaterThan(-1);
    expect(bottomSearch).toBeGreaterThan(listStart);
    expect(bottomActionSearch).toBeGreaterThan(listStart);
    expect(files).toContain("searchLabel: $r('app.string.search')");
    expect(files.slice(listStart)).not.toContain('XopcListSkeleton');
  });

  it('uses list loading placeholders instead of a text refresh control', () => {
    const workspaceList = workspace.slice(workspace.indexOf('  list() {'), workspace.indexOf('  private taskHasDeliverables('));
    expect(workspaceList).not.toContain("Button($r('app.string.refresh'))");
    expect(workspaceList).toContain('ListItem() { XopcListSkeleton() }');
  });

  it('renders file spaces as navigable rows instead of emphasized pill buttons', () => {
    expect(files).not.toContain('Button(space.title)');
    expect(files).toContain("XopcHubRow({ heading: space.title, symbol: $r('sys.symbol.folder')");
    expect(files).toContain('compact: true,');
  });

  it('keeps note content primary and moves secondary actions into a sheet', () => {
    expect(notes).toContain('List({ space: 0, scroller: this.detailScroller })');
    expect(notes).toContain(".id('note-more')");
    expect(notes).toContain('.bindSheet($$this.sheetOpen, this.activeSheetContent');
    expect(notes).not.toContain("Button($r('app.string.note_manage_tags')).width('100%')");
  });
});
