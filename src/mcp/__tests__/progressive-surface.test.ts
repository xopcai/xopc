import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  A2UI_PROTOCOL_V1,
  A2UI_V1_BASIC_CATALOG_ID,
  PRODUCT_DELIVERY_VERSION,
  type CapabilityDescriptor,
} from '@xopcai/gateway-contract';
import { z } from 'zod';

import { PendingMcpDeliverables, PendingMcpSurfaces } from '../../agent/external/active-turns.js';
import { buildExternalWarmContextBrief } from '../../agent/external/context-brief.js';
import { resolveBuiltInCapabilityIds } from '../../agent/external/mcp-bridge.js';
import { CapabilityDispatcher, defineReadCapability } from '../../capabilities/runtime/dispatcher.js';
import { ConfigSchema } from '../../config/schema.js';
import { ChatStreamMapper } from '../../gateway/chat-stream/mapper.js';
import {
  isAdminCapability,
  MCP_PROGRESSIVE_TOOL_THRESHOLD,
  resolveCanonicalXopcCapability,
  summarizeDeferredDomains,
} from '../capability-registry.js';
import { createCapabilityMcpServer } from '../capability-server.js';
import { GatewayHttpError } from '../gateway-http-client.js';
import { listMcpProductTools } from '../product-tools.js';
import { buildProgressiveToolList } from '../progressive-surface.js';
import { listMcpResources, readMcpResource } from '../resources-and-prompts.js';
import { MCP_SERVER_INSTRUCTIONS, MCP_STANDALONE_INSTRUCTIONS } from '../tool-contract.js';

function makeDescriptor(
  id: string,
  effect: 'read' | 'local-write' | 'external-write' = 'read',
  description = `Execute ${id}`,
  inputSchema: Record<string, unknown> = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
): CapabilityDescriptor {
  return {
    id,
    majorVersion: 1,
    descriptorDigest: 'a'.repeat(64),
    description,
    effect,
    surfaces: ['mcp'],
    inputSchema,
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' }, hugeNestedField: { type: 'array' } } },
  };
}

function buildFullHostedDescriptors(): CapabilityDescriptor[] {
  const ids = listMcpProductTools(true, { includeAdmin: false });
  return ids.map(id => {
    const isWrite = /(create|update|delete|send|publish|emit|revise|act|write|append|capture|restore|command|reorder|propose|pause|resume|stop|run|rerun|cancel|set_enabled|draft|start|steer|respond|tts|music_generation|video_draft|generate_image|call|patch|upsert|review)/.test(id);
    return makeDescriptor(id, isWrite ? 'local-write' : 'read', `Capability ${id}`);
  });
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setupProgressiveClient(descriptors: CapabilityDescriptor[], postImpl?: ReturnType<typeof vi.fn>) {
  const gateway = {
    getJson: vi.fn().mockResolvedValue({ capabilities: descriptors }),
    postJson: postImpl ?? vi.fn().mockResolvedValue({ data: { ok: true, note: { id: 'n-1', title: 'Hello' } } }),
  };
  const server = createCapabilityMcpServer(gateway);
  const client = new Client({ name: 'test-ext', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  cleanups.push(async () => {
    await client.close();
    await server.close();
  });
  return { gateway, client };
}

describe('Progressive MCP disclosure surface', () => {
  it('compresses hosted read_write tools/list from 120+ capabilities down to <= 13 tools with zero outputSchema bloat', () => {
    const allHosted = buildFullHostedDescriptors();
    expect(allHosted.length).toBeGreaterThan(100);
    expect(allHosted.every(d => !isAdminCapability(d.id))).toBe(true);

    const tools = buildProgressiveToolList(allHosted);
    expect(tools.length).toBeLessThanOrEqual(13);
    const names = tools.map(t => t.name);
    expect(names).toContain('xopc_discover');
    expect(names).toContain('xopc_call');
    expect(names).toContain('xopc_workspace_search');
    expect(names).toContain('xopc_media_generate_image');
    expect(names).toContain('xopc_media_send');
    expect(names).toContain('xopc_artifacts_publish');
    expect(names).toContain('xopc_ui_surface_emit');
    expect(names).toContain('xopc_chat_preview_create');
    expect(names).toContain('xopc_browser_read');
    expect(names).toContain('xopc_browser_act');
    expect(names).toContain('xopc_browser_request_input');
    expect(names).toContain('xopc_browser_takeover');
    // Deferred capabilities must not inflate tools/list
    expect(names).not.toContain('xopc_automations_create');
    expect(names).not.toContain('xopc_notes_create');
    // No bloated outputSchema sent in tools/list
    for (const tool of tools) {
      expect(tool.outputSchema).toBeUndefined();
    }
  });

  it('exposes narrow standalone grants (<= threshold) directly without wrapper indirection', () => {
    const small = [
      makeDescriptor('xopc.browser.read', 'read'),
      makeDescriptor('xopc.browser.act', 'external-write'),
    ];
    expect(small.length).toBeLessThanOrEqual(MCP_PROGRESSIVE_TOOL_THRESHOLD);
    const tools = buildProgressiveToolList(small);
    expect(tools.map(t => t.name)).toEqual(['xopc_browser_read', 'xopc_browser_act']);
  });

  it('supports bilingual xopc_discover (directory, Chinese query, domain alias) and xopc_call with self-healing errors', async () => {
    const descriptors = buildFullHostedDescriptors();
    const postJson = vi.fn()
      .mockResolvedValueOnce({ data: { ok: true, note: { id: 'note-42', title: 'Sprint Plan' } } })
      .mockRejectedValueOnce(new GatewayHttpError(400, 'INVALID_INPUT', undefined, 'title: Required'));

    const { client, gateway } = await setupProgressiveClient(descriptors, postJson);

    const listed = await client.listTools();
    expect(listed.tools.length).toBeLessThanOrEqual(13);

    // 1. Empty args returns domain directory
    const dirRes = await client.callTool({ name: 'xopc_discover', arguments: {} }) as {
      content: Array<{ text: string }>;
    };
    const dir = JSON.parse(dirRes.content[0]!.text) as { domains: Array<{ domain: string; guideUri?: string }> };
    expect(dir.domains.some(d => d.domain === 'automations' && d.guideUri === 'xopc://guides/automations')).toBe(true);
    expect(dir.domains.some(d => d.domain === 'notes')).toBe(true);

    // 2. Chinese query matches automations/chat_schedule with exact inputSchema & guideUri
    const zhRes = await client.callTool({ name: 'xopc_discover', arguments: { query: '创建定时任务' } }) as {
      content: Array<{ text: string }>;
    };
    const zh = JSON.parse(zhRes.content[0]!.text) as {
      capabilities: Array<{ capability: string; inputSchema: Record<string, unknown>; requiresIdempotencyKey: boolean }>;
      guides?: string[];
    };
    expect(zh.capabilities.length).toBeGreaterThan(0);
    expect(zh.capabilities.some(c => c.capability.startsWith('xopc.automations.') || c.capability.startsWith('xopc.chat_schedule.'))).toBe(true);
    expect(zh.capabilities[0]!.inputSchema).toBeDefined();

    // 3. Domain alias filtering ("schedule" -> automations + chat_schedule)
    const domainRes = await client.callTool({ name: 'xopc_discover', arguments: { domain: 'schedule', limit: 12 } }) as {
      content: Array<{ text: string }>;
    };
    const dom = JSON.parse(domainRes.content[0]!.text) as { capabilities: Array<{ capability: string }> };
    expect(dom.capabilities.length).toBeGreaterThan(0);
    expect(dom.capabilities.every(c => c.capability.startsWith('xopc.automations.') || c.capability.startsWith('xopc.chat_schedule.'))).toBe(true);

    // 4. xopc_call executes deferred capability cleanly and preserves Open in xopc hint
    const callRes = await client.callTool({
      name: 'xopc_call',
      arguments: {
        capability: 'xopc.notes.create',
        input: { title: 'Sprint Plan' },
        idempotencyKey: 'note-key-1',
      },
    }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(callRes.isError).toBeFalsy();
    expect(callRes.content[1]?.text).toBe('Open in xopc: [Sprint Plan](xopc://open?kind=note&id=note-42)');
    expect(gateway.postJson).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        capability: 'xopc.notes.create',
        input: { title: 'Sprint Plan' },
        idempotencyKey: 'note-key-1',
      }),
      expect.any(AbortSignal),
    );

    // 5. Self-healing INVALID_INPUT returns exact inputSchema so the agent can retry without an extra discover call
    const badRes = await client.callTool({
      name: 'xopc_call',
      arguments: {
        capability: 'xopc.notes.create',
        input: {},
        idempotencyKey: 'note-key-2',
      },
    }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(badRes.isError).toBe(true);
    expect(JSON.parse(badRes.content[0]!.text)).toMatchObject({
      code: 'INVALID_INPUT',
      capability: 'xopc.notes.create',
      requiresIdempotencyKey: true,
      inputSchema: { type: 'object', required: ['title'] },
    });

    // 6. Zero-match xopc_discover returns availableDomains hint for quick recovery
    const zeroRes = await client.callTool({
      name: 'xopc_discover',
      arguments: { query: 'zxqjv_qqq_99999' },
    }) as { isError?: boolean; content: Array<{ text: string }> };
    expect(zeroRes.isError).toBeFalsy();
    const zeroBody = JSON.parse(zeroRes.content[0]!.text) as { capabilities: unknown[]; availableDomains?: string[] };
    expect(zeroBody.capabilities).toEqual([]);
    expect(zeroBody.availableDomains).toContain('notes');

    // 7. xopc_call on read-only capability tolerates an accidental idempotencyKey without failing
    postJson.mockResolvedValueOnce({ data: { ok: true, items: [] } });
    const readWithKeyRes = await client.callTool({
      name: 'xopc_call',
      arguments: {
        capability: 'xopc.notes.list',
        input: { limit: 5 },
        idempotencyKey: 'accidental-read-key',
      },
    }) as { isError?: boolean };
    expect(readWithKeyRes.isError).toBeFalsy();
    expect(gateway.postJson).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({
        capability: 'xopc.notes.list',
        input: { limit: 5 },
      }),
      expect.any(AbortSignal),
    );
  });

  it('dynamically summarizes only granted sub-capabilities for media and rich_ui domains', () => {
    const withoutShareOrVideo = ['xopc.media.tts', 'xopc.ui_surface.update'];
    expect(summarizeDeferredDomains(withoutShareOrVideo)).toEqual(['media(tts)', 'rich_ui(update)']);

    const onlyMcpApps = ['xopc.mcp_apps.list_tools', 'xopc.share.create'];
    expect(summarizeDeferredDomains(onlyMcpApps)).toEqual(['media(share)', 'rich_ui(mcp_apps)']);
  });

  it('serves unified xopc://guides/{topic} resources gated by granted capabilities', async () => {
    const dispatcher = new CapabilityDispatcher();
    const policy = { majorVersion: 1, effect: 'read' as const, surfaces: ['mcp'] as const, scopes: ['workspace.read'] as const };
    for (const id of ['xopc.ui_surface.emit', 'xopc.chat_schedule.create', 'xopc.automations.create', 'xopc.media.generate_image']) {
      dispatcher.register(defineReadCapability({
        ...policy,
        id,
        description: id,
        input: z.object({}),
        output: z.record(z.string(), z.unknown()),
        execute: () => ({ ok: true }),
      }));
      dispatcher.exposeToMcp(id, { scope: 'workspace.read', output: z.record(z.string(), z.unknown()) });
    }
    const ctx = {
      principalId: 'mcp:test',
      surface: 'mcp' as const,
      actor: { kind: 'integration' as const, id: 'mcp:test' },
      scopes: ['workspace.read' as const],
      conversationId: 'conv-1',
      authorize: () => true,
    };

    const resources = listMcpResources(dispatcher, ctx);
    for (const uri of ['xopc://guides/a2ui', 'xopc://guides/chat-schedule', 'xopc://guides/automations', 'xopc://guides/media-delivery']) {
      expect(resources.some(r => r.uri === uri)).toBe(true);
      const read = await readMcpResource(uri, dispatcher, ctx);
      expect(read.contents[0]).toMatchObject({ uri, mimeType: 'text/markdown' });
    }
  });

  it('keeps instructions & warm context brief strictly deduplicated and within compact token budgets', () => {
    expect(MCP_SERVER_INSTRUCTIONS.length).toBeLessThan(1_000);
    expect(MCP_STANDALONE_INSTRUCTIONS.length).toBeLessThan(1_100);

    const cfgNoBrowser = ConfigSchema.parse({ browser: { enabled: false } });
    const grantedNoBrowser = resolveBuiltInCapabilityIds({
      contextAccess: 'read_write',
      cfg: cfgNoBrowser,
    });
    expect(grantedNoBrowser.some(id => id.startsWith('xopc.browser.'))).toBe(false);
    expect(grantedNoBrowser.some(id => isAdminCapability(id))).toBe(false);

    const brief = buildExternalWarmContextBrief({
      conversationId: 'conv-budget-test',
      contextAccess: 'read_write',
      builtInMcpMounted: true,
      grantedCapabilityIds: grantedNoBrowser,
      cfg: cfgNoBrowser,
    })!;
    expect(brief.length).toBeLessThan(1_500);
    expect(brief).not.toContain('xopc_browser_read');
    expect(brief).toContain('xopc_discover');
    expect(brief).toContain('xopc_call');
  });

  it('unwraps xopc_call cleanly for sidecar capture, canonical capability resolution, and tts_audio streaming', () => {
    expect(resolveCanonicalXopcCapability('mcp__xopc__xopc_call', { capability: 'xopc.media.tts' }))
      .toBe('xopc.media.tts');
    expect(resolveCanonicalXopcCapability('xopc_call', undefined, { resolvedCapability: 'xopc.ui_surface.emit' }))
      .toBe('xopc.ui_surface.emit');

    const surfaces = new PendingMcpSurfaces();
    surfaces.record('xopc.ui_surface.emit', 'k-ui', {
      delivery: {
        version: PRODUCT_DELIVERY_VERSION,
        operation: 'created',
        presentation: {
          kind: 'a2ui_surface',
          surfaceId: 'surf-1',
          protocolVersion: A2UI_PROTOCOL_V1,
          catalogId: A2UI_V1_BASIC_CATALOG_ID,
          title: 'Test Surface',
          preferredDisplayMode: 'inline',
          status: 'active',
          messagesV1: [{
            version: A2UI_PROTOCOL_V1,
            createSurface: {
              surfaceId: 'surf-1',
              catalogId: A2UI_V1_BASIC_CATALOG_ID,
              components: [{ id: 'root', component: 'Text', text: 'Hello' }],
            },
          }],
          fallbackMarkdown: 'Hello',
        },
      },
    });
    expect(surfaces.take('xopc.ui_surface.emit', {
      capability: 'xopc.ui_surface.emit',
      input: { surfaceId: 'surf-1' },
      idempotencyKey: 'k-ui',
    }, {})).toBeTruthy();

    const previewId = '11111111-1111-4111-8111-111111111111';
    const sourceHash = 'a'.repeat(64);
    const previewDelivery = {
      version: PRODUCT_DELIVERY_VERSION,
      operation: 'created' as const,
      primary: {
        kind: 'chat_preview' as const,
        id: previewId,
        title: 'Large Prototype',
        status: 'preview_ready',
        revision: sourceHash,
        capabilities: ['preview' as const, 'edit' as const, 'continue_in_chat' as const, 'fix' as const],
      },
      presentation: {
        kind: 'inline_preview' as const,
        reference: {
          kind: 'chat_preview' as const,
          id: previewId,
          title: 'Large Prototype',
          status: 'preview_ready',
          revision: sourceHash,
          capabilities: ['preview' as const, 'edit' as const, 'continue_in_chat' as const, 'fix' as const],
        },
        sourceHash,
        preferredHeight: 480,
      },
    };
    surfaces.record('xopc.chat_preview.create', 'k-prev-create', { delivery: previewDelivery });
    expect(surfaces.take('xopc.chat_preview.create', { title: 'Large Prototype', idempotencyKey: 'k-prev-create' }, {}))
      .toEqual(previewDelivery);

    surfaces.record('xopc.chat_preview.revise', 'k-prev-revise', {
      delivery: { ...previewDelivery, operation: 'updated' as const },
    });
    expect(surfaces.take('xopc.chat_preview.revise', {
      capability: 'xopc.chat_preview.revise',
      input: { previewId },
      idempotencyKey: 'k-prev-revise',
    }, {})).toMatchObject({ operation: 'updated', presentation: { kind: 'inline_preview', sourceHash } });

    const deliverables = new PendingMcpDeliverables();
    deliverables.record('xopc.media.tts', 'k-tts', {
      ok: true,
      media: [{ type: 'voice', uri: 'media://tts/a.mp3', mimeType: 'audio/mpeg', name: 'a.mp3' }],
    });
    const taken = deliverables.take('xopc.media.tts', {
      capability: 'xopc.media.tts',
      idempotencyKey: 'k-tts',
    });
    expect(taken?.media).toHaveLength(1);

    const mapper = new ChatStreamMapper({ runId: 'r-1', conversationId: 'c-1', channel: 'webchat' });
    mapper.map({ type: 'agent_start' });
    const events = mapper.map({
      type: 'tool_execution_end',
      toolCallId: 'tc-1',
      toolName: 'mcp__xopc__xopc_call',
      isError: false,
      result: {
        content: [{ type: 'text', text: '{"ok":true}' }],
        details: {
          resolvedCapability: 'xopc.media.tts',
          media: [{ type: 'voice', uri: 'media://tts/a.mp3', mimeType: 'audio/mpeg', name: 'a.mp3' }],
        },
      },
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'tts_audio',
        payload: expect.objectContaining({ uri: 'media://tts/a.mp3' }),
      }),
    ]));
  });
});
