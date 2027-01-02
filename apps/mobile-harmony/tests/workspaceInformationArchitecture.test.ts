import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workspace = readFileSync(new URL('../entry/src/main/ets/view/WorkspaceView.ets', import.meta.url), 'utf8');
const automationsTab = readFileSync(new URL('../entry/src/main/ets/view/AutomationsTabView.ets', import.meta.url), 'utf8');
const automationThread = readFileSync(new URL('../entry/src/main/ets/view/AutomationThreadView.ets', import.meta.url), 'utf8');
const automationIdeas = readFileSync(new URL('../entry/src/main/ets/view/AutomationIdeas.ets', import.meta.url), 'utf8');
const home = readFileSync(new URL('../entry/src/main/ets/view/HomeView.ets', import.meta.url), 'utf8');

describe('workspace mobile information architecture', () => {
  it('offers section-aware header dropdown filters for tasks and projects in WorkspaceView', () => {
    expect(workspace).toContain("titleMenuId: this.section + '-filter-menu'");
    expect(workspace).toContain('titleOptions: this.headerFilterOptions()');
    expect(workspace).not.toContain('XopcSegmentedTabs({ options: this.filterOptions()');
    expect(workspace).toMatch(/key: 'all', (?:testId: [^,]+, )?label:/);
    expect(workspace).toMatch(/key: 'primary', (?:testId: [^,]+, )?label:/);
    expect(workspace).toMatch(/key: 'secondary', (?:testId: [^,]+, )?label:/);
  });

  it('uses dedicated redesigned Scheduled Tasks views and removes all legacy automation UI', () => {
    expect(existsSync(new URL('../entry/src/main/ets/view/AutomationRunView.ets', import.meta.url))).toBe(false);
    expect(workspace).not.toContain('XopcAutomationActionMenu');
    expect(workspace).not.toContain('automationDetail(');
    expect(workspace).not.toContain('automationCard(');
    expect(workspace).not.toContain('XopcAutomationExamplesSheet');
    expect(automationIdeas).toContain('export struct XopcAutomationStarters');
    expect(automationIdeas).not.toContain('XopcAutomationExamplesSheet');
    expect(automationIdeas).not.toContain('export struct XopcAutomationIdeas');

    expect(automationsTab).toContain(".id('automation-filter-button')");
    expect(automationsTab).toContain(".id('automation-create')");
    expect(automationsTab).not.toContain(".id('automation-header-pill')");
    expect(automationsTab).toContain('sanitizeAutomationPreview(');
    expect(automationsTab).toContain('automationFrequencyCategory(');
    expect(automationsTab).toContain('XopcAutomationStarters({');
    expect(automationsTab).toContain('XopcBottomActionSearchBar({');
    expect(automationsTab).toContain('XopcDockCreateButton({');
    expect(automationsTab).toContain('XopcActiveSearchChip({');

    expect(automationThread).toContain("openAutomationConfiguration('', targetId, this.initialRunId.trim())");
    expect(automationThread).toContain('XopcChatViewModel');
    expect(automationThread).toContain('Repeat<XopcAutomationTimelineEntry>(this.timelineItems)');
    expect(automationThread).toContain('buildAutomationTimeline(');
    expect(automationThread).toContain('isAutomationConfigForbiddenError(');
    expect(automationThread).toContain('isValidAutomationCron(');
    expect(automationThread).toContain('copyChatMessage(');
    expect(automationThread).toContain('this.chat.deactivate()');
    expect(automationThread).toContain('this.chat.dispose()');
    expect(automationThread).toContain('XopcChatMessageContent({');
    expect(automationThread).toContain('XopcMarkdownView({');
    expect(automationThread).toContain(".bindSheet($$this.controlSheetOpen, this.controlSheet, xopcSheetOptions('large'");
    expect(automationThread).toContain('runEvents(');

    expect(home).toContain('XopcAutomationsTabView({');
    expect(home).toContain('XopcAutomationThreadView({');
    expect(home).not.toContain('XopcAutomationRunView');
  });

  it('uses dedicated cards with status, summaries, and type-specific metadata', () => {
    expect(workspace).toContain('workspaceCard(item: XopcWorkspaceItem)');
    expect(workspace).toContain('this.itemSummary(item)');
    expect(workspace).toContain('item.projectId');
    expect(workspace).toContain('item.priority');
  });

  it('keeps detail hierarchy separate from editing', () => {
    expect(workspace).toContain("$r('app.string.workspace_description')");
    expect(workspace).toContain("$r('app.string.workspace_details')");
  });

  it('aligns task filters to the 4 mental groups, removes Closed wording, and simplifies detail actions', () => {
    expect(workspace).toContain("key: 'attention', testId: 'tasks-filter-attention', label: $r('app.string.filter_attention')");
    expect(workspace).toContain("key: 'in_progress', testId: 'tasks-filter-in_progress', label: $r('app.string.filter_in_progress')");
    expect(workspace).toContain("key: 'completed', testId: 'tasks-filter-completed', label: $r('app.string.filter_completed')");
    expect(workspace).toContain("key: 'all', testId: 'tasks-filter-all', label: $r('app.string.filter_all')");
    expect(workspace).not.toContain("$r('app.string.filter_closed')");
    expect(workspace).toContain("id('task-quick-resume-' + item.id)");
    expect(workspace).toContain("id('task-quick-handle-' + item.id)");
    expect(workspace).not.toContain(".id('task-adjust-status')");
    expect(workspace).toContain(".id('task-cancel-direct')");

    const taskHeader = readFileSync(new URL('../entry/src/main/ets/view/TaskChatHeader.ets', import.meta.url), 'utf8');
    expect(taskHeader).toContain("SymbolGlyph($r('sys.symbol.info_circle'))");
    expect(taskHeader).toContain(".id('task-chat-info')");
    expect(taskHeader).toContain(".id('task-chat-menu-cancel')");
    expect(taskHeader).toContain(".id('task-chat-menu-reopen')");

    const collarChips = readFileSync(new URL('../entry/src/main/ets/view/ChatCollarChips.ets', import.meta.url), 'utf8');
    expect(collarChips).toContain(".id('task-chat-action-tray')");
    expect(collarChips).toContain(".id('task-chat-tray-action')");
  });
});
