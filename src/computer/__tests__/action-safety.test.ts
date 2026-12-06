import { describe, expect, it } from 'vitest';

import { assessComputerActionRisk } from '../action-safety.js';

const observationSummary = JSON.stringify({
  platform: 'darwin',
  elements: [
    { ref: 'el-container', role: 'AXGroup', label: 'Window', frame: { x: 0, y: 0, width: 800, height: 600 } },
    { ref: 'el-search', role: 'AXButton', label: 'Search', frame: { x: 20, y: 20, width: 80, height: 30 } },
    { ref: 'el-delete', role: 'AXButton', label: 'Delete Account', frame: { x: 200, y: 100, width: 120, height: 32 } },
    { ref: 'el-pay', role: 'AXButton', label: '确认支付', frame: { x: 200, y: 160, width: 120, height: 32 } },
    { ref: 'el-send', role: 'AXButton', label: 'Send message', frame: { x: 200, y: 220, width: 120, height: 32 } },
  ],
});

describe('assessComputerActionRisk', () => {
  it('allows routine UI controls and text typing without interruption', () => {
    expect(assessComputerActionRisk({ kind: 'activate', ref: 'el-search' }, observationSummary)).toEqual({
      highRisk: false,
    });
    expect(assessComputerActionRisk({ kind: 'click', point: { x: 50, y: 30 }, button: 'left', count: 1 }, observationSummary)).toEqual({
      highRisk: false,
    });
    expect(assessComputerActionRisk({ kind: 'typeText', text: 'hello' }, observationSummary)).toEqual({
      highRisk: false,
    });
  });

  it('flags destructive, financial, and external-send controls by ref and batch/sequence', () => {
    expect(assessComputerActionRisk({ kind: 'activate', ref: 'el-delete' }, observationSummary)).toMatchObject({
      highRisk: true,
      category: 'destructive',
      controlLabel: 'Delete Account',
    });
    expect(assessComputerActionRisk({ kind: 'activateSequence', refs: ['el-search', 'el-pay'] }, observationSummary)).toMatchObject({
      highRisk: true,
      category: 'financial',
      controlLabel: '确认支付',
    });
    expect(assessComputerActionRisk({
      kind: 'batch',
      actions: [
        { kind: 'activate', ref: 'el-search' },
        { kind: 'activate', ref: 'el-send' },
      ],
    }, observationSummary)).toMatchObject({
      highRisk: true,
      category: 'external_send',
      controlLabel: 'Send message',
    });
  });

  it('detects high-risk click coordinates by picking the innermost matching element', () => {
    expect(assessComputerActionRisk({
      kind: 'click',
      point: { x: 240, y: 115 },
      button: 'left',
      count: 1,
    }, observationSummary)).toMatchObject({
      highRisk: true,
      category: 'destructive',
      controlLabel: 'Delete Account',
    });
  });
});
