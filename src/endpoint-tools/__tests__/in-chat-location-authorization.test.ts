import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { locationDescriptor, type TurnOrigin } from '@xopcai/endpoint-tools-protocol';

import { runWithEmbeddedExecutionSession } from '../../agent/embedded/execution-context.js';
import { EndpointToolProvider } from '../../agent/external-tools/endpoint-provider.js';
import type { ClarifyRequestPayload, ClarifyRequestResult } from '../../agent/tools/clarify-tool.js';
import type { GatewayPrincipal } from '../../gateway/security/gateway-principal.js';
import { GatewayAgentRunner } from '../../gateway/service/agent-runner.js';
import {
  createClarificationWait,
  getActiveClarification,
  getClarification,
  listOpenForegroundDeviceWaits,
} from '../../storage/sqlite/clarification-wait-repository.js';
import { requireXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import {
  claimNextSessionInput,
  finishSessionInputRun,
  insertSessionInput,
} from '../../storage/sqlite/session-input-repository.js';
import { setMobileCapabilityAllowed } from '../device-capability-grants.js';
import { recordDeviceExecutionActor } from '../execution-actor.js';
import { EndpointToolRuntime } from '../runtime.js';

const OWNER_ACTOR: GatewayPrincipal = {
  kind: 'owner',
  principalId: 'local-owner',
  scopes: ['gateway.admin'],
};

const DEVICE_ACTOR: GatewayPrincipal = {
  kind: 'device',
  principalId: 'mac-principal',
  deviceId: 'mac-principal',
  scopes: ['sessions.write'],
};

function registerDevice(
  runtime: EndpointToolRuntime,
  params: {
    principalId: string;
    endpointId: string;
    displayName: string;
    kind: 'mobile' | 'web';
    availability: 'foreground' | 'background';
  },
) {
  const connectionId = randomUUID();
  runtime.registry.register(
    {
      principalId: params.principalId,
      endpointId: params.endpointId,
      connectionInstanceId: randomUUID(),
      displayName: params.displayName,
      kind: params.kind,
      platform: params.kind === 'mobile' ? 'ios' : 'web',
      appVersion: '1.0.0',
      availability: params.availability,
      nonce: randomUUID(),
      signedAt: Date.now(),
      signature: 'fixture',
      tools: [locationDescriptor(params.kind)],
    },
    connectionId,
    { readyState: 1, send: () => {}, close: () => {} },
  );
  return { connectionId };
}

function createTurn(origin: TurnOrigin, actor: GatewayPrincipal) {
  const conversation = createConversation({ agentId: 'main', sourceChannel: 'webchat' });
  const inputId = randomUUID();
  const runId = randomUUID();
  const clientMessageId = `msg-${runId}`;
  insertSessionInput({
    id: inputId,
    conversationId: conversation.key,
    expectedTranscriptId: conversation.transcriptId,
    clientMessageId,
    requestedDelivery: 'next',
    effectiveDelivery: 'next',
    status: 'queued',
    content: '用手机位置查一下天气',
    kind: 'message',
    origin,
  });
  recordDeviceExecutionActor(conversation.key, clientMessageId, actor);
  claimNextSessionInput(conversation.key, runId);
  return { conversationId: conversation.key, runId, inputId };
}

function createTestRunner(runtime: EndpointToolRuntime) {
  const emitted: Array<{ type: string; payload: unknown }> = [];
  const runner = new GatewayAgentRunner({
    bus: {} as never,
    sessionIndex: { getSessionMetadata: async () => null } as never,
    getAgentService: () => ({}) as never,
    getChannelManager: () => ({}) as never,
    getConfig: () => ({}) as never,
    emit: (type, payload) => emitted.push({ type, payload }),
    publishRealtime: () => {},
    completeRealtimeTopic: () => {},
    resolveTurnContext: async () => null,
    issueDeviceGrantForApproval: (conversationId, request) =>
      runtime.issueDeviceGrantForApproval(conversationId, request),
    isDeviceForeground: (endpointId) =>
      runtime.registry.get(endpointId)?.availability === 'foreground',
  });
  vi.spyOn(runner.inputs, 'drain').mockResolvedValue(undefined);
  const unsubscribe = runtime.registry.onAvailabilityChange((endpointId, availability) => {
    runner.handleEndpointAvailabilityChange(endpointId, availability);
  });
  return { runner, emitted, unsubscribe };
}

describe('in-chat cross-device location authorization', () => {
  beforeEach(() => {
    requireXopcDatabase();
  });

  it('fast-path: executes approximate mobile location directly without approval when phone capability switch is enabled', async () => {
    const runtime = new EndpointToolRuntime({ audit: { started: vi.fn(), finished: vi.fn() } });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ current: { temperature_2m: 22, relative_humidity_2m: 55, weather_code: 1, wind_speed_10m: 8 } }), { status: 200 }),
    );
    try {
      registerDevice(runtime, {
        principalId: 'mac-web',
        endpointId: 'mac-web:tab',
        displayName: 'Work Mac Web',
        kind: 'web',
        availability: 'foreground',
      });
      registerDevice(runtime, {
        principalId: 'phone-fast',
        endpointId: 'phone-fast:ios',
        displayName: '主力 iPhone',
        kind: 'mobile',
        availability: 'foreground',
      });
      setMobileCapabilityAllowed('phone-fast', 'mobile.device.get_location', true);

      const invokeSpy = vi.spyOn(runtime.invocations, 'invoke').mockResolvedValue({
        content: [{
          type: 'json',
          value: {
            latitude: 31.22,
            longitude: 121.48,
            accuracyMeters: 3000,
            capturedAt: Date.now(),
            precision: 'approximate',
            coordinateSystem: 'WGS84',
          },
        }],
      });

      const origin: TurnOrigin = { type: 'endpoint', endpointId: 'mac-web:tab' };
      const { conversationId, runId, inputId } = createTurn(origin, OWNER_ACTOR);
      const requestClarification = vi.fn();
      const provider = new EndpointToolProvider({
        runtime,
        requestClarification,
        getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId, origin }),
      });

      const result = await runWithEmbeddedExecutionSession(
        conversationId,
        () => provider.execute(
          'endpoint:phone-fast%3Aios:mobile.device.get_location',
          { purpose: 'weather', precision: 'approximate' },
          undefined,
          { toolCallId: 'call-fast' },
        ),
        runId,
      );

      expect(requestClarification).not.toHaveBeenCalled();
      expect(invokeSpy).toHaveBeenCalledWith(expect.objectContaining({
        endpointId: 'phone-fast:ios',
        toolName: 'mobile.device.get_location',
        gatewayCapability: true,
        arguments: { purpose: 'weather', precision: 'approximate' },
      }));
      const payloadText = (result.content[0] as { text: string }).text;
      expect(payloadText).toContain('"temperatureCelsius":22');
      expect(payloadText).not.toContain('31.22');
    } finally {
      fetchSpy.mockRestore();
      runtime.close();
    }
  });

  it('prompts one-time approval in chat when phone switch is off or precise location is requested, then executes on owner approval without a second phone prompt', async () => {
    const runtime = new EndpointToolRuntime({ audit: { started: vi.fn(), finished: vi.fn() } });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ elements: [{ tags: { name: 'Blue Bottle Coffee' } }] }), { status: 200 }),
    );
    const { runner, unsubscribe } = createTestRunner(runtime);
    try {
      registerDevice(runtime, {
        principalId: 'mac-web',
        endpointId: 'mac-web:tab',
        displayName: 'Work Mac Web',
        kind: 'web',
        availability: 'foreground',
      });
      registerDevice(runtime, {
        principalId: 'phone-precise',
        endpointId: 'phone-precise:ios',
        displayName: '主力 iPhone',
        kind: 'mobile',
        availability: 'foreground',
      });
      // Even when the switch is ON, precise location still requires one-time approval in chat.
      setMobileCapabilityAllowed('phone-precise', 'mobile.device.get_location', true);

      const invokeSpy = vi.spyOn(runtime.invocations, 'invoke').mockResolvedValue({
        content: [{
          type: 'json',
          value: {
            latitude: 31.2304,
            longitude: 121.4737,
            accuracyMeters: 15,
            capturedAt: Date.now(),
            precision: 'precise',
            coordinateSystem: 'WGS84',
          },
        }],
      });

      const origin: TurnOrigin = { type: 'endpoint', endpointId: 'mac-web:tab' };
      const { conversationId, runId, inputId } = createTurn(origin, OWNER_ACTOR);
      const requestClarification = async (
        ctx: { conversationId: string; runId: string; toolCallId: string },
        request: ClarifyRequestPayload,
      ): Promise<ClarifyRequestResult> => {
        const wait = createClarificationWait({
          conversationId: ctx.conversationId,
          runId: ctx.runId,
          toolCallId: ctx.toolCallId,
          kind: request.kind === 'approval' ? 'approval' : 'input',
          question: request.question,
          approval: request.approval,
          choiceDetails: request.choiceDetails,
          approvalKey: request.approvalKey,
          deviceGrantRequest: request.deviceGrantRequest,
        });
        return { status: 'waiting', waitId: wait.id, expiresAt: wait.expiresAt };
      };

      const provider = new EndpointToolProvider({
        runtime,
        requestClarification,
        getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId, origin }),
      });

      const waiting = await runWithEmbeddedExecutionSession(
        conversationId,
        () => provider.execute(
          'endpoint:phone-precise%3Aios:mobile.device.get_location',
          { purpose: 'nearby', precision: 'precise', category: 'cafe' },
          undefined,
          { toolCallId: 'call-precise' },
        ),
        runId,
      );

      expect(invokeSpy).not.toHaveBeenCalled();
      expect(waiting.details).toMatchObject({ status: 'waiting', kind: 'approval' });

      const activeWait = getActiveClarification(conversationId)!;
      expect(activeWait.kind).toBe('approval');
      expect(activeWait.deviceGrantRequest).toMatchObject({
        actorPrincipalId: 'local-owner',
        targetEndpointId: 'phone-precise:ios',
        toolName: 'mobile.device.get_location',
        arguments: { purpose: 'nearby', precision: 'precise', category: 'cafe' },
      });

      // Non-owner device credentials cannot approve the owner's cross-device location request.
      const deniedByDevice = runner.resolveClarificationResponse({
        id: activeWait.id,
        expectedVersion: activeWait.version,
        idempotencyKey: 'device-spoof',
        action: 'answer',
        decision: 'approve',
        responseActor: DEVICE_ACTOR,
      });
      expect(deniedByDevice).toMatchObject({ ok: false, code: 'NOT_FOUND' });

      // Owner approves inline in chat -> single-call grant is issued and clarification_resume is queued.
      const approved = runner.resolveClarificationResponse({
        id: activeWait.id,
        expectedVersion: activeWait.version,
        idempotencyKey: 'owner-approve-1',
        action: 'answer',
        decision: 'approve',
        responseActor: OWNER_ACTOR,
      });
      expect(approved).toMatchObject({ ok: true, queued: true });
      expect(runtime.grants.list()).toHaveLength(1);

      // Simulate resumed execution turn where origin is { type: 'system', source: 'internal' }.
      finishSessionInputRun(conversationId, runId, 'suspended');
      const resumeRunId = randomUUID();
      const claimed = claimNextSessionInput(conversationId, resumeRunId);
      expect(claimed?.kind).toBe('clarification_resume');

      const resumeProvider = new EndpointToolProvider({
        runtime,
        requestClarification,
        getCurrentContext: () => ({
          conversationId,
          channel: 'webchat',
          chatId: conversationId,
          origin: { type: 'system', source: 'internal' },
        }),
      });

      const executed = await runWithEmbeddedExecutionSession(
        conversationId,
        () => resumeProvider.execute(
          'endpoint:phone-precise%3Aios:mobile.device.get_location',
          { purpose: 'nearby', precision: 'precise', category: 'cafe' },
          undefined,
          { toolCallId: 'call-precise-resumed' },
        ),
        resumeRunId,
      );

      expect(invokeSpy).toHaveBeenCalledTimes(1);
      // Single-call mobile grant does not set gatewayCapability and requires no second prompt on the phone.
      expect(invokeSpy).toHaveBeenCalledWith(expect.not.objectContaining({ gatewayCapability: true }));
      expect(JSON.stringify(executed.content)).toContain('Blue Bottle Coffee');
      // Grant is consumed after one use.
      expect(runtime.grants.list()).toHaveLength(0);
    } finally {
      unsubscribe();
      fetchSpy.mockRestore();
      runtime.close();
    }
  });

  it('transitions approval for a background phone into a foreground wait and auto-resumes when the phone opens xopc', async () => {
    const runtime = new EndpointToolRuntime({ audit: { started: vi.fn(), finished: vi.fn() } });
    const { runner, emitted, unsubscribe } = createTestRunner(runtime);
    try {
      registerDevice(runtime, {
        principalId: 'mac-web',
        endpointId: 'mac-web:tab',
        displayName: 'Work Mac Web',
        kind: 'web',
        availability: 'foreground',
      });
      const phone = registerDevice(runtime, {
        principalId: 'phone-bg',
        endpointId: 'phone-bg:ios',
        displayName: '口袋里的 iPhone',
        kind: 'mobile',
        availability: 'background',
      });

      const origin: TurnOrigin = { type: 'endpoint', endpointId: 'mac-web:tab' };
      const { conversationId, runId, inputId } = createTurn(origin, OWNER_ACTOR);
      const approvalWait = createClarificationWait({
        conversationId,
        runId,
        toolCallId: 'call-bg',
        kind: 'approval',
        question: 'Allow using 口袋里的 iPhone’s approximate location to check current weather? (One-time)',
        approval: { operation: 'Use device location once', target: '口袋里的 iPhone' },
        approvalKey: 'device-grant:bg-test',
        deviceGrantRequest: {
          actorPrincipalId: 'local-owner',
          targetEndpointId: 'phone-bg:ios',
          targetPrincipalId: 'phone-bg',
          toolName: 'mobile.device.get_location',
          arguments: { purpose: 'weather', precision: 'approximate' },
        },
      });

      // Owner approves while phone is still in background -> approval resolves and transitions to foreground wait.
      const approved = runner.resolveClarificationResponse({
        id: approvalWait.id,
        expectedVersion: approvalWait.version,
        idempotencyKey: 'approve-bg-1',
        action: 'answer',
        decision: 'approve',
        responseActor: OWNER_ACTOR,
      });
      expect(approved.ok).toBe(true);
      if (approved.ok) {
        expect(approved.queued).toBe(false);
        expect(approved.clarification.kind).toBe('input');
        expect(approved.clarification.deviceGrantRequest).toMatchObject({
          waitForForeground: true,
          preApproved: true,
        });
      }
      expect(getClarification(approvalWait.id)?.status).toBe('resolved');
      expect(listOpenForegroundDeviceWaits('phone-bg:ios')).toHaveLength(1);
      expect(runtime.grants.list()).toHaveLength(0);

      // User opens xopc on the phone -> foreground heartbeat automatically issues grant & resumes conversation.
      runtime.registry.heartbeat('phone-bg:ios', phone.connectionId, 'foreground');

      expect(listOpenForegroundDeviceWaits('phone-bg:ios')).toHaveLength(0);
      expect(runtime.grants.list()).toHaveLength(1);
      const resumeRow = requireXopcDatabase().db.prepare(
        `SELECT kind FROM session_inputs WHERE conversation_id = ? AND status = 'queued' AND kind = 'clarification_resume'`,
      ).get(conversationId);
      expect(resumeRow).toEqual({ kind: 'clarification_resume' });
      expect(emitted.some(event => event.type === 'clarification.updated')).toBe(true);
    } finally {
      unsubscribe();
      runtime.close();
    }
  });

  it('fast-path pauses cleanly when pre-authorized phone is in background and auto-resumes on foreground', async () => {
    const runtime = new EndpointToolRuntime({ audit: { started: vi.fn(), finished: vi.fn() } });
    const { unsubscribe } = createTestRunner(runtime);
    try {
      registerDevice(runtime, {
        principalId: 'mac-web',
        endpointId: 'mac-web:tab',
        displayName: 'Work Mac Web',
        kind: 'web',
        availability: 'foreground',
      });
      const phone = registerDevice(runtime, {
        principalId: 'phone-fast-bg',
        endpointId: 'phone-fast-bg:ios',
        displayName: '主力 iPhone',
        kind: 'mobile',
        availability: 'background',
      });
      setMobileCapabilityAllowed('phone-fast-bg', 'mobile.device.get_location', true);

      const origin: TurnOrigin = { type: 'endpoint', endpointId: 'mac-web:tab' };
      const { conversationId, runId, inputId } = createTurn(origin, OWNER_ACTOR);
      const provider = new EndpointToolProvider({
        runtime,
        requestClarification: async (ctx, request) => {
          const wait = createClarificationWait({
            conversationId: ctx.conversationId,
            runId: ctx.runId,
            toolCallId: ctx.toolCallId,
            kind: request.kind === 'approval' ? 'approval' : 'input',
            question: request.question,
            choiceDetails: request.choiceDetails,
            deviceGrantRequest: request.deviceGrantRequest,
          });
          return { status: 'waiting', waitId: wait.id };
        },
        getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId, origin }),
      });

      const waiting = await runWithEmbeddedExecutionSession(
        conversationId,
        () => provider.execute(
          'endpoint:phone-fast-bg%3Aios:mobile.device.get_location',
          { purpose: 'weather', precision: 'approximate' },
          undefined,
          { toolCallId: 'call-fast-bg' },
        ),
        runId,
      );

      expect(waiting.details).toMatchObject({ status: 'waiting', kind: 'input' });
      expect(listOpenForegroundDeviceWaits('phone-fast-bg:ios')).toHaveLength(1);

      // Opening xopc on the phone auto-resumes without needing a single-call grant (fast-path already authorized).
      runtime.registry.heartbeat('phone-fast-bg:ios', phone.connectionId, 'foreground');

      expect(listOpenForegroundDeviceWaits('phone-fast-bg:ios')).toHaveLength(0);
      expect(runtime.grants.list()).toHaveLength(0);
      const resumeRow = requireXopcDatabase().db.prepare(
        `SELECT kind FROM session_inputs WHERE conversation_id = ? AND status = 'queued' AND kind = 'clarification_resume'`,
      ).get(conversationId);
      expect(resumeRow).toEqual({ kind: 'clarification_resume' });
    } finally {
      unsubscribe();
      runtime.close();
    }
  });

  it('keeps cross-device phone location completely hidden from non-owner device credentials', async () => {
    const runtime = new EndpointToolRuntime({ audit: { started: vi.fn(), finished: vi.fn() } });
    try {
      registerDevice(runtime, {
        principalId: 'mac-principal',
        endpointId: 'mac-principal:web',
        displayName: 'Shared Mac',
        kind: 'web',
        availability: 'foreground',
      });
      registerDevice(runtime, {
        principalId: 'phone-private',
        endpointId: 'phone-private:ios',
        displayName: 'Private iPhone',
        kind: 'mobile',
        availability: 'foreground',
      });
      setMobileCapabilityAllowed('phone-private', 'mobile.device.get_location', true);

      const origin: TurnOrigin = { type: 'endpoint', endpointId: 'mac-principal:web' };
      const { conversationId, runId } = createTurn(origin, DEVICE_ACTOR);
      const provider = new EndpointToolProvider({
        runtime,
        getCurrentContext: () => ({ conversationId, channel: 'webchat', chatId: conversationId, origin }),
      });

      const hits = await runWithEmbeddedExecutionSession(
        conversationId,
        () => provider.search('location'),
        runId,
      );
      expect(hits.map(hit => hit.toolRef)).not.toContain('endpoint:phone-private%3Aios:mobile.device.get_location');
      await expect(runWithEmbeddedExecutionSession(
        conversationId,
        () => provider.describe('endpoint:phone-private%3Aios:mobile.device.get_location'),
        runId,
      )).resolves.toBeUndefined();
    } finally {
      runtime.close();
    }
  });
});
