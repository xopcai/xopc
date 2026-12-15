import { describe, expect, it } from 'vitest';

import {
  deliveryForMcpCapabilityResult,
  extractExternalToolProductDelivery,
  formatMcpOpenInXopcHint,
  normalizeXopcCapabilityId,
} from '../product-delivery.js';
import { toolResult } from '../tool-contract.js';

describe('MCP product delivery and clickable links', () => {
  it('normalizes external tool names across Claude, Codex, ACP, and canonical formats', () => {
    expect(normalizeXopcCapabilityId('xopc.notes.create')).toBe('xopc.notes.create');
    expect(normalizeXopcCapabilityId('xopc_notes_create')).toBe('xopc.notes.create');
    expect(normalizeXopcCapabilityId('mcp__xopc__xopc_notes_create')).toBe('xopc.notes.create');
    expect(normalizeXopcCapabilityId('xopc__xopc_local_apps_get')).toBe('xopc.local_apps.get');
    expect(normalizeXopcCapabilityId('xopc/xopc_task_runs_get')).toBe('xopc.task_runs.get');
    expect(normalizeXopcCapabilityId('mcp__xopc__xopc_projects_create_milestone')).toBe('xopc.projects.create_milestone');
    expect(normalizeXopcCapabilityId('mcp__other__read_file')).toBeNull();
    expect(normalizeXopcCapabilityId('exec_command')).toBeNull();
  });

  it('builds ProductDeliveryEnvelope and Open in xopc links for core product capabilities', () => {
    const notePayload = { ok: true, note: { id: 'note-1', title: 'Architecture [Draft]', markdown: 'Body' } };
    const noteDelivery = deliveryForMcpCapabilityResult('xopc.notes.create', notePayload);
    expect(noteDelivery).toMatchObject({
      operation: 'created',
      primary: { kind: 'note', id: 'note-1', title: 'Architecture [Draft]' },
    });
    expect(formatMcpOpenInXopcHint('xopc.notes.create', notePayload, noteDelivery)).toBe(
      'Open in xopc: [Architecture Draft](xopc://open?kind=note&id=note-1)',
    );

    // Tasks create unwraps model.task
    const taskPayload = {
      ok: true,
      runId: 'run-9',
      model: {
        operationalState: 'running',
        task: { id: 'task-42', title: 'Ship feature', phase: 'ready', version: 2 },
      },
    };
    const taskDelivery = deliveryForMcpCapabilityResult('xopc.tasks.create', taskPayload);
    expect(taskDelivery).toMatchObject({
      operation: 'started',
      primary: { kind: 'task', id: 'task-42', title: 'Ship feature' },
    });
    expect(formatMcpOpenInXopcHint('xopc.tasks.create', taskPayload, taskDelivery)).toBe(
      'Open in xopc: [Ship feature](xopc://open?kind=task&id=task-42)',
    );

    // Tasks list unwraps items[].task
    const taskList = deliveryForMcpCapabilityResult('xopc.tasks.list', {
      items: [
        { task: { id: 't1', title: 'Alpha', phase: 'ready' } },
        { task: { id: 't2', title: 'Beta', phase: 'backlog' } },
      ],
    });
    expect(taskList?.presentation).toMatchObject({
      kind: 'table',
      items: [
        expect.objectContaining({ kind: 'task', id: 't1', title: 'Alpha' }),
        expect.objectContaining({ kind: 'task', id: 't2', title: 'Beta' }),
      ],
    });
    expect(formatMcpOpenInXopcHint('xopc.tasks.list', {}, taskList)).toContain(
      '- [Alpha](xopc://open?kind=task&id=t1)\n- [Beta](xopc://open?kind=task&id=t2)',
    );

    // Sessions create
    const sessionPayload = {
      ok: true,
      session: { conversationId: 'conv-123', name: 'Release review', agentId: 'main' },
    };
    const sessionDelivery = deliveryForMcpCapabilityResult('xopc.sessions.create', sessionPayload);
    expect(sessionDelivery?.primary).toMatchObject({ kind: 'session', id: 'conv-123', title: 'Release review' });
    expect(formatMcpOpenInXopcHint('xopc.sessions.create', sessionPayload, sessionDelivery)).toBe(
      'Open in xopc: [Release review](xopc://open?kind=session&id=conv-123)',
    );

    // Calendar create & automation run
    const calPayload = { ok: true, event: { id: 'evt-7', title: 'Design sync', startAt: '2026-12-16T10:00:00Z' } };
    expect(formatMcpOpenInXopcHint('xopc.calendar.create', calPayload)).toBe(
      'Open in xopc: [Design sync](xopc://open?kind=calendar_event&id=evt-7)',
    );

    const autoRunPayload = { ok: true, run: { id: 'run-5', automationId: 'auto-3', automationName: 'Daily digest' } };
    expect(formatMcpOpenInXopcHint('xopc.automations.run', autoRunPayload)).toBe(
      'Open in xopc: [Daily digest](xopc://open?kind=automation&id=auto-3&view=run&runId=run-5)',
    );

    // Workspace search table
    const searchPayload = {
      query: 'roadmap',
      hits: [
        { kind: 'project', id: 'p1', title: 'Apollo' },
        { kind: 'note', id: 'n1', title: 'Q4 Roadmap' },
        { kind: 'knowledge', id: 'k1', title: 'fact' },
      ],
    };
    const searchDelivery = deliveryForMcpCapabilityResult('xopc.workspace.search', searchPayload);
    expect(searchDelivery?.presentation).toMatchObject({
      kind: 'table',
      items: [
        expect.objectContaining({ kind: 'project', id: 'p1' }),
        expect.objectContaining({ kind: 'note', id: 'n1' }),
      ],
    });

    // Files get produces workspace file link
    const filePayload = { id: 'f1', name: 'report.md', relativePath: 'docs/report.md', revision: 'r1' };
    expect(formatMcpOpenInXopcHint('xopc.files.get', filePayload)).toBe(
      'Open in xopc: [report.md](xopc://workspace/file?path=docs%2Freport.md)',
    );

    // Delete actions do not emit deliveries
    expect(deliveryForMcpCapabilityResult('xopc.notes.delete', { ok: true, note: { id: 'n1', title: 'Deleted' } })).toBeUndefined();

    // Empty lists do not emit empty table cards
    expect(deliveryForMcpCapabilityResult('xopc.projects.list', { ok: true, items: [] })).toBeUndefined();
    expect(deliveryForMcpCapabilityResult('xopc.notes.list', { items: [] })).toBeUndefined();
    expect(deliveryForMcpCapabilityResult('xopc.automations.list', { ok: true, items: [] })).toBeUndefined();

    // Notes list preserves snippet summaries
    const notesList = deliveryForMcpCapabilityResult('xopc.notes.list', {
      items: [{ id: 'n-list-1', title: 'Meeting Notes', snippet: 'Action items from standup' }],
      total: 1,
      hasMore: false,
    });
    expect(notesList?.presentation).toMatchObject({
      kind: 'table',
      items: [expect.objectContaining({ kind: 'note', id: 'n-list-1', summary: 'Action items from standup' })],
    });

    // Local apps list works without inline snapshots
    const appsList = deliveryForMcpCapabilityResult('xopc.local_apps.list', {
      apps: [{ id: 'app-crm', name: 'Personal CRM', description: 'Track contacts' }],
    });
    expect(appsList?.presentation).toMatchObject({
      kind: 'table',
      items: [expect.objectContaining({ kind: 'local_app', id: 'app-crm', title: 'Personal CRM' })],
    });
    expect(formatMcpOpenInXopcHint('xopc.local_apps.list', {}, appsList)).toBe(
      'Open in xopc: [Personal CRM](xopc://open?kind=local_app&id=app-crm)',
    );

    // Agents list unwraps { agent, effective } view entries
    const agentsList = deliveryForMcpCapabilityResult('xopc.agents.list', {
      ok: true,
      agents: [
        { agent: { id: 'ada', profile: { name: 'Ada', description: 'Built-in assistant' } }, effective: {} },
      ],
    });
    expect(agentsList?.presentation).toMatchObject({
      kind: 'table',
      items: [expect.objectContaining({ kind: 'agent', id: 'ada', title: 'Ada' })],
    });

    // Project save_context links back to the project via item.projectId
    const saveCtx = deliveryForMcpCapabilityResult('xopc.projects.save_context', {
      ok: true,
      item: { id: 'ctx-1', projectId: 'proj-9', title: 'PR #123' },
    });
    expect(saveCtx?.primary).toMatchObject({ kind: 'project', id: 'proj-9' });

    // Task runs list links to the parent task
    const runsList = deliveryForMcpCapabilityResult('xopc.task_runs.list', {
      ok: true,
      taskId: 'task-88',
      items: [],
    });
    expect(runsList?.primary).toMatchObject({ kind: 'task', id: 'task-88' });
  });

  it('keeps content[0].text as strict JSON and appends Open in xopc hint in content[1]', () => {
    const payload = { ok: true, note: { id: 'note-9', title: 'Release Notes' } };
    const result = toolResult(payload, 'xopc.notes.create');
    expect(result.structuredContent).toEqual(payload);
    expect(JSON.parse(result.content[0]!.text)).toEqual(payload);
    expect(result.content).toHaveLength(2);
    expect(result.content[1]!.text).toBe('Open in xopc: [Release Notes](xopc://open?kind=note&id=note-9)');
  });

  it('extracts deliveries from Claude concatenated output and Codex CallToolResult wrappers', () => {
    // Claude joins content[0] + content[1] with newline
    const claudeDelivery = extractExternalToolProductDelivery({
      toolName: 'mcp__xopc__xopc_notes_create',
      content: [{
        type: 'text',
        text: '{"ok":true,"note":{"id":"n-claude","title":"Claude Note"}}\nOpen in xopc: [Claude Note](xopc://open?kind=note&id=n-claude)',
      }],
    });
    expect(claudeDelivery).toMatchObject({
      operation: 'created',
      primary: { kind: 'note', id: 'n-claude', title: 'Claude Note' },
    });

    // Codex stringifies MCP CallToolResult wrapper
    const codexDelivery = extractExternalToolProductDelivery({
      toolName: 'xopc__xopc_projects_create',
      content: [{
        type: 'text',
        text: JSON.stringify({
          content: [{ type: 'text', text: '{"ok":true,"project":{"id":"p-codex","name":"Codex Project"}}' }],
          structuredContent: { ok: true, project: { id: 'p-codex', name: 'Codex Project' } },
        }),
      }],
    });
    expect(codexDelivery).toMatchObject({
      operation: 'created',
      primary: { kind: 'project', id: 'p-codex', title: 'Codex Project' },
    });
  });
});
