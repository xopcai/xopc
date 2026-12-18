import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_TOOL_REVISIONS } from '../entry/src/main/ets/common/deviceToolCatalog.ets';
import {
  cancelMobileAppTool,
  invokeMobileAppTool,
  registerMobileAppToolHooks,
} from '../entry/src/main/ets/service/mobileAppToolBridge.ets';

function makeRequest(toolName: string, args: Record<string, unknown>, confirmationRequired: boolean) {
  return {
    invocationId: `inv-${Math.random().toString(36).slice(2)}`,
    toolName,
    arguments: args,
    descriptorRevision: APP_TOOL_REVISIONS[toolName],
    confirmationRequired,
    deadlineAt: Date.now() + 30_000,
  };
}

describe('mobileAppToolBridge', () => {
  afterEach(() => {
    registerMobileAppToolHooks(undefined);
  });

  it('executes get_ui_state, open_ui, set_appearance, clipboard_write, share_content, schedule_reminder, and scan_document', async () => {
    const openedCalls: Array<{ target: string; tab: string; spaceId: string }> = [];
    const copied: string[] = [];
    const shared: Array<{ text: string; title: string }> = [];

    registerMobileAppToolHooks({
      readUIState: () => ({
        activeTab: 'ada',
        visibleTabs: ['ada', 'conversations', 'notes', 'library'],
        appearance: 'system',
        colorPreset: 'default',
        language: 'zh-CN',
      }),
      openUI: (target, tab, spaceId) => {
        openedCalls.push({ target, tab, spaceId });
        return true;
      },
      setAppearance: async (appearance, colorPreset) => ({
        appearance: appearance || 'system',
        colorPreset: colorPreset || 'default',
      }),
      clipboardWrite: async (text) => { copied.push(text); },
      shareContent: async (text, title) => { shared.push({ text, title }); },
      scheduleReminder: async (title, _body, afterSeconds) => ({
        scheduled: true,
        reminderId: `rem-${title}`,
        fireAtMs: Date.now() + afterSeconds * 1000,
      }),
      scanDocument: async (mode) => ({ mode, text: 'https://xopc.ai', pageCount: 1 }),
    });

    const frames: Array<{ kind: string; body: any }> = [];
    const send = (kind: string, body: any) => { frames.push({ kind, body }); };

    invokeMobileAppTool(makeRequest('provider_mobile_app.get_ui_state', {}, false), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(frames.at(-1)?.kind).toBe('tool.result');
    expect(frames.at(-1)?.body.content[0].value.activeTab).toBe('ada');

    invokeMobileAppTool(makeRequest('provider_mobile_app.open_ui', { target: 'bottom_tab_editor' }, true), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(openedCalls).toEqual([{ target: 'bottom_tab_editor', tab: '', spaceId: '' }]);
    expect(frames.at(-1)?.body.content[0].value).toEqual({ opened: true, target: 'bottom_tab_editor' });

    invokeMobileAppTool(makeRequest('provider_mobile_app.open_ui', { target: 'tab', tab: 'workbench' }, true), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(frames.at(-1)?.kind).toBe('tool.error');
    expect(frames.at(-1)?.body.code).toBe('INVALID_ARGUMENTS');

    invokeMobileAppTool(makeRequest('provider_mobile_app.set_appearance', { appearance: 'dark', colorPreset: 'emerald' }, true), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(frames.at(-1)?.body.content[0].value).toEqual({ appearance: 'dark', colorPreset: 'emerald' });

    invokeMobileAppTool(makeRequest('provider_mobile_app.clipboard_write', { text: 'hello world' }, true), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(copied).toEqual(['hello world']);
    expect(frames.at(-1)?.body.content[0].value).toEqual({ copied: true, length: 11 });

    invokeMobileAppTool(makeRequest('provider_mobile_app.share_content', { text: 'summary', title: 'Daily' }, true), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(shared).toEqual([{ text: 'summary', title: 'Daily' }]);

    invokeMobileAppTool(makeRequest('provider_mobile_app.schedule_reminder', { title: 'Drink water', afterSeconds: 60 }, true), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(frames.at(-1)?.body.content[0].value.scheduled).toBe(true);

    invokeMobileAppTool(makeRequest('provider_mobile_app.scan_document', { mode: 'qr' }, false), send, true);
    await new Promise((r) => setTimeout(r, 10));
    expect(frames.at(-1)?.body.content[0].value).toEqual({ mode: 'qr', text: 'https://xopc.ai', pageCount: 1 });
  });

  it('rejects missing confirmation on write tools, bad revisions, and supports scan cancellation', async () => {
    const frames: Array<{ kind: string; body: any }> = [];
    const send = (kind: string, body: any) => { frames.push({ kind, body }); };

    invokeMobileAppTool(makeRequest('provider_mobile_app.clipboard_write', { text: 'hi' }, false), send, true);
    expect(frames.at(-1)?.kind).toBe('tool.error');
    expect(frames.at(-1)?.body.code).toBe('INVALID_ARGUMENTS');

    invokeMobileAppTool(
      { ...makeRequest('provider_mobile_app.get_ui_state', {}, false), descriptorRevision: 'wrong' },
      send,
      true,
    );
    expect(frames.at(-1)?.body.code).toBe('TOOL_REVISION_MISMATCH');

    registerMobileAppToolHooks({
      readUIState: () => ({ activeTab: 'ada', visibleTabs: ['ada'], appearance: 'system', colorPreset: 'default', language: '' }),
      openUI: () => true,
      setAppearance: async () => ({ appearance: 'system', colorPreset: 'default' }),
      clipboardWrite: async () => {},
      shareContent: async () => {},
      scheduleReminder: async () => ({ scheduled: true, reminderId: 'r', fireAtMs: Date.now() }),
      scanDocument: () => new Promise((resolve) => { setTimeout(() => resolve({ mode: 'qr', text: 'late', pageCount: 1 }), 25); }),
    });
    const scanReq = makeRequest('provider_mobile_app.scan_document', { mode: 'qr' }, false);
    invokeMobileAppTool(scanReq, send, true);
    cancelMobileAppTool(scanReq.invocationId);
    await new Promise((r) => setTimeout(r, 40));
    expect(frames.at(-1)?.kind).toBe('tool.cancelled');
  });
});
