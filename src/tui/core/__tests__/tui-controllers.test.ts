import { describe, expect, it, vi } from 'vitest';
import type { Component } from '@earendil-works/pi-tui';

import { createActivityStatusController, TUI_BUSY_ACTIVITY_STATES } from '../activity-status-controller.js';
import { createComposerDraftController } from '../composer-draft-controller.js';
import { createOverlayFocusController } from '../overlay-focus-controller.js';
import {
  formatTuiResumeCommand,
  isLoopbackGatewayUrl,
  isPathSameOrInside,
  nextThinkLevel,
} from '../tui-helpers.js';
import type { TuiState } from '../../tui-types.js';

function fakeComponent(name: string): Component & { disposed?: boolean; dispose?: () => void } {
  const c: Component & { disposed?: boolean; dispose?: () => void } = {
    render: () => [name],
    invalidate: () => {},
    dispose() {
      c.disposed = true;
    },
  };
  return c;
}

describe('TUI Phase 1 core controllers', () => {
  it('OverlayFocusController defers pending clarification instead of silently denying when opening another selector', () => {
    const editor = fakeComponent('editor');
    const approval = fakeComponent('approval');
    const picker = fakeComponent('picker');
    const children: Component[] = [editor];
    let focused: Component | null = editor;
    let renders = 0;
    let answering = true;

    const ctrl = createOverlayFocusController({
      host: {
        setFocus: (c) => {
          focused = c;
        },
        requestRender: () => {
          renders++;
        },
      },
      editorContainer: {
        clear: () => {
          children.length = 0;
        },
        addChild: (c) => {
          children.push(c);
        },
      },
      getEditor: () => editor,
      isAnsweringClarification: () => answering,
    });

    const cancelApproval = vi.fn();
    ctrl.openEditorSelector(approval);
    ctrl.setPendingDialogCancel(cancelApproval);
    expect(focused).toBe(approval);

    const closePicker = ctrl.openEditorSelector(picker);
    expect(cancelApproval).toHaveBeenCalledTimes(1);
    expect(ctrl.isClarificationDeferred()).toBe(true);
    expect(ctrl.consumeClarificationDeferred()).toBe(true);
    expect(ctrl.isClarificationDeferred()).toBe(false);
    expect(focused).toBe(picker);
    expect(approval.disposed).toBe(true);

    answering = false;
    closePicker();
    expect(picker.disposed).toBe(true);
    expect(focused).toBe(editor);
    expect(children).toEqual([editor]);
    expect(renders).toBeGreaterThanOrEqual(3);
  });

  it('ComposerDraftController preserves draft across session switch without overwriting on editor clear', () => {
    const saved = new Map<string, { text: string; attachments: never[] }>();
    let conversationId = 'conv-1';
    let editorText = 'work in progress';
    let attachments: never[] = [];

    const ctrl = createComposerDraftController({
      getConversationId: () => conversationId,
      getText: () => editorText,
      setText: (t) => {
        editorText = t;
      },
      getAttachments: () => attachments,
      setAttachments: (a) => {
        attachments = a as never[];
      },
      onError: vi.fn(),
      debounceMs: 50,
    });
    ctrl.attachStore({
      save: (id, data) => saved.set(id, data as { text: string; attachments: never[] }),
      read: (id) => saved.get(id),
      remove: (id) => {
        saved.delete(id);
      },
    } as never);

    ctrl.flushAndDispose();
    expect(saved.get('conv-1')?.text).toBe('work in progress');

    // Simulate setSession: clear editor, cancel any debounce triggered by setText(''), switch conversation
    editorText = '';
    ctrl.scheduleSave();
    ctrl.cancelPendingSave();
    conversationId = 'conv-2';
    ctrl.restore();
    expect(editorText).toBe('');
    expect(saved.get('conv-1')?.text).toBe('work in progress');

    // Switch back to conv-1 and restore
    conversationId = 'conv-1';
    ctrl.restore();
    expect(editorText).toBe('work in progress');
  });

  it('ActivityStatusController manages busy states, OSC 9;4 progress, and clean disposal', () => {
    const progressCalls: boolean[] = [];
    const loaderMessages: string[] = [];
    const loaderStop = vi.fn();
    let bottomInvalidations = 0;

    const state = {
      activityStatus: 'idle',
      connectionStatus: 'local ready',
      activeRunId: null,
      progressMessage: null,
      runStatus: {
        phase: 'idle',
        runId: null,
        source: null,
        lastEvent: null,
        startedAt: null,
        lastActivityAt: null,
        stalledAt: null,
        activeToolName: null,
        activeTools: [],
        lastError: null,
      },
    } as unknown as TuiState;

    const ctrl = createActivityStatusController({
      tui: {
        requestRender: vi.fn(),
        terminal: {
          setProgress: (active) => progressCalls.push(active),
        },
      },
      statusContainer: {
        clear: vi.fn(),
        addChild: vi.fn(),
      },
      invalidateBottomBar: () => {
        bottomInvalidations++;
      },
      state,
      showTerminalProgress: () => true,
      getExtensionWorkingOverlay: () => ({ visible: true }),
      createLoader: () =>
        ({
          setMessage: (m: string) => loaderMessages.push(m),
          stop: loaderStop,
        }) as never,
      now: () => 1000,
    });

    expect(TUI_BUSY_ACTIVITY_STATES.has('reviewing')).toBe(true);
    ctrl.setActivityStatus('streaming');
    expect(ctrl.isBusy()).toBe(true);
    expect(progressCalls.at(-1)).toBe(true);
    expect(loaderMessages.at(-1)).toContain('streaming');

    ctrl.setActivityStatus('idle');
    expect(ctrl.isBusy()).toBe(false);
    expect(progressCalls.at(-1)).toBe(false);
    expect(loaderStop).toHaveBeenCalledTimes(1);
    expect(bottomInvalidations).toBeGreaterThanOrEqual(2);

    ctrl.dispose();
  });

  it('tui-helpers handles think levels, resume commands, loopback detection, and path boundaries', () => {
    expect(nextThinkLevel('medium')).toBe('high');
    expect(nextThinkLevel('adaptive')).toBe('off');
    expect(isLoopbackGatewayUrl('http://127.0.0.1:3120')).toBe(true);
    expect(isLoopbackGatewayUrl('https://remote.example.com')).toBe(false);
    expect(isPathSameOrInside('/tmp/work', '/tmp/work/sub/file.ts')).toBe(true);
    expect(isPathSameOrInside('/tmp/work', '/tmp/other')).toBe(false);
    expect(formatTuiResumeCommand({ local: true }, 'abc-123')).toBe('xopc tui --local --session abc-123');
  });
});
