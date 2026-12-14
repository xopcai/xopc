/** JSONL model boundary for disposable OSWorld guests; never executes desktop input. */
import '../../src/infra/http-proxy-env.js';

import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';

import { COMPUTER_FRAME_MAX_BYTES, COMPUTER_FRAME_MAX_PIXELS } from '@xopcai/computer-control-contract';
import {
  ChatCompletionsComputerAdapter, ComputerObservationNotesSchema, predictComputerStep,
  type ComputerPredictionInput, type StructuredComputerCompletion,
} from '../../src/computer/model-adapter.js';
import { computerDiagnostic } from '../../src/computer/errors.js';
import { computerModelProfile } from '../../src/computer/model-policy.js';
import { getApiKey, resolveModel } from '../../src/providers/index.js';
import { completeWithResolvedCredentials } from '../../src/providers/model-call.js';
import { formatVisualOverlayHint, renderVisualOverlay } from '../../src/computer/visual-overlay.js';
import { cloudDecisionError, retryCloudDecision } from './model-request-retry.mjs';

const CLOUD_MODEL_REF = 'xopc-cloud/openai-codex/gpt-6.1-sol';
const [modelRef = CLOUD_MODEL_REF] = process.argv.slice(2);
const CLOUD_FRAME_BYTES = 512 * 1024;
const FEEDBACK_MAX_BYTES = 32 * 1024;
const guestActions = ['click', 'drag', 'typeText', 'pressKeys', 'scroll', 'wait'] as const;
const History = z.object({
  goal: z.string().max(1000), action: z.enum([...guestActions, 'batch']),
  actionPreview: z.string().max(1000), dispatch: z.literal('completed'), outcome: z.literal('unknown'),
  after: z.string().max(2000), afterStateDigest: z.string().max(100),
}).strict();
const Request = z.discriminatedUnion('op', [
  z.object({ op: z.literal('preflight') }).strict(),
  z.object({ op: z.literal('predict'), goal: z.string().min(1).max(4000), summary: z.string().max(12000),
    width: z.number().int().positive().max(16384), height: z.number().int().positive().max(16384),
    screenshotBase64: z.string().min(1).max(Math.ceil(COMPUTER_FRAME_MAX_BYTES / 3) * 4),
    history: z.array(History).max(6),
    worksheetAddressBatch: z.literal(true).optional(),
    observationNotes: ComputerObservationNotesSchema.optional(),
    desktopDocumentEvidence: z.literal(true).optional(),
    desktopPresentationReview: z.literal(true).optional(),
    desktopFileManagerShortcut: z.literal(true).optional(),
    desktopApplicationMenuShortcut: z.literal(true).optional(),
    recovery: z.string().max(400).optional(),
    feedback: z.object({ image: z.string().min(1).max(Math.ceil(FEEDBACK_MAX_BYTES / 3) * 4),
      afterInput: z.string().min(1).max(100), inputsAgo: z.number().int().min(1).max(10) }).strict().optional(),
  }).strict(),
]);

async function connect() {
  const model = resolveModel(modelRef);
  if (`${model.provider}/${model.id}` !== modelRef) throw new Error('OSWORLD_MODEL_IDENTITY_MISMATCH');
  const benchmarkCloudRoute = modelRef === CLOUD_MODEL_REF;
  const isDeepSeekFlash = model.provider === 'deepseek' && model.id === 'deepseek-flash';
  if (!benchmarkCloudRoute && !isDeepSeekFlash && !/^gpt-6\.1(?:-|$)/.test(model.id)
    && process.env.XOPC_OSWORLD_ALLOW_ANY_MODEL !== '1') {
    throw new Error('OSWORLD_GPT61_REQUIRED');
  }
  // Exercise the pinned general-purpose vision/function model without advertising it as a deployed GUI model.
  const advertisedProfile = computerModelProfile(model);
  const profile = advertisedProfile ?? (benchmarkCloudRoute && model.api === 'openai-completions'
    ? computerModelProfile({ ...model, computerUse: { profile: 'structured-tools-v1' } })
    : undefined);
  if (profile !== 'structured-tools-v1') throw new Error('OSWORLD_STRUCTURED_PROFILE_REQUIRED');
  const apiKey = await getApiKey(model.provider);
  if (!apiKey) throw new Error('OSWORLD_CREDENTIAL_UNAVAILABLE');
  const reasoningMode = process.env.XOPC_OSWORLD_REASONING;
  const gridOverlayMode = process.env.XOPC_OSWORLD_GRID_OVERLAY;
  const complete: StructuredComputerCompletion = async (input, signal) => {
    let response: Response | undefined;
    // The shared call resolves the Cloud OAuth token for each request. A
    // desktop episode can outlive the access token used during preflight.
    const requestedReasoning = isDeepSeekFlash
      ? reasoningMode === 'off'
        ? undefined
        : reasoningMode === 'high'
          ? ('high' as const)
          : reasoningMode === 'coarse-off'
            ? (input.systemPrompt.includes('crop of a desktop screenshot') ? ('low' as const) : undefined)
            : ('low' as const)
      : undefined;
    let overlaid: Awaited<ReturnType<typeof renderVisualOverlay>> | undefined;
    let outboundBytes = input.image;
    let outboundMime = input.mimeType;
    let systemPrompt = input.systemPrompt;
    try {
      if (gridOverlayMode === '1' || gridOverlayMode === 'auto') {
        const meta = await sharp(input.image, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS }).metadata();
        const w = meta.width ?? 0;
        const h = meta.height ?? 0;
        if (w > 0 && h > 0 && (gridOverlayMode === '1' || w > 1280 || h > 1280)) {
          overlaid = await renderVisualOverlay(input.image, w, h, { grid: true });
          outboundBytes = overlaid.bytes;
          outboundMime = overlaid.mimeType;
          systemPrompt = `${systemPrompt}\n${formatVisualOverlayHint({ gridStep: overlaid.gridStep })}`;
        }
      }
      const reply = await completeWithResolvedCredentials(model, {
      systemPrompt, tools: [input.tool], messages: [{ role: 'user', timestamp: Date.now(), content: [
        ...(input.visualFeedback ? [
          { type: 'text' as const, text: input.visualFeedback.description },
          { type: 'image' as const, data: Buffer.from(input.visualFeedback.image).toString('base64'), mimeType: 'image/jpeg' },
          { type: 'text' as const, text: 'Current full screenshot:' },
        ] : []),
        { type: 'image', data: Buffer.from(outboundBytes).toString('base64'), mimeType: outboundMime },
        { type: 'text', text: input.context },
      ] }],
    }, { maxTokens: input.maxTokens, signal, toolChoice: 'auto', maxRetries: 0,
      ...(requestedReasoning ? { reasoning: requestedReasoning } : {}),
      fetch: async (...args) => {
        response = await fetch(...args);
        return response;
      },
    }, undefined, { operation: 'computer_eval.predict', trigger: 'user', metadataOnly: true });
    if (reply.stopReason === 'error') throw cloudDecisionError(reply, response);
    if (reply.stopReason === 'aborted' || reply.stopReason === 'length') throw new Error('OSWORLD_MODEL_INCOMPLETE_RESPONSE');
    return reply.content.filter(item => item.type === 'toolCall');
    } finally {
      overlaid?.bytes.fill(0);
    }
  };
  const useStructuredComplete = benchmarkCloudRoute || isDeepSeekFlash || process.env.XOPC_OSWORLD_ALLOW_ANY_MODEL === '1';
  const maxOutputTokens = isDeepSeekFlash || model.reasoning ? 16384 : 2048;
  return { adapter: new ChatCompletionsComputerAdapter({ modelId: model.id, api: model.api, baseUrl: model.baseUrl, apiKey, profile,
    headers: model.headers, maxOutputTokens, ...(model.reasoning ? { reasoning: true } : {}) }, fetch, useStructuredComplete ? complete : undefined),
    modelIdentity: createHash('sha256').update(JSON.stringify({ provider: model.provider, id: model.id,
      api: model.api, baseUrl: model.baseUrl, profile })).digest('hex') };
}

let connection: Awaited<ReturnType<typeof connect>> | undefined;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  let pixels: Buffer | undefined;
  let encodedPixels: Buffer | undefined;
  let feedbackPixels: Buffer | undefined;
  let modelRequests = 0;
  let modelRetryReason: string | undefined;
  try {
    if (line.length > 8 * 1024 * 1024) throw new Error('OSWORLD_REQUEST_LIMIT');
    const request = Request.parse(JSON.parse(line));
    connection ??= await connect();
    if (request.op === 'preflight') {
      process.stdout.write(JSON.stringify({ ok: true, modelRef, modelIdentity: connection.modelIdentity, profile: 'structured-tools-v1' }) + '\n');
      continue;
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(request.screenshotBase64)) throw new Error('OSWORLD_INVALID_IMAGE');
    pixels = Buffer.from(request.screenshotBase64, 'base64');
    if (pixels.byteLength > COMPUTER_FRAME_MAX_BYTES) throw new Error('OSWORLD_REQUEST_LIMIT');
    const image = sharp(pixels, { limitInputPixels: COMPUTER_FRAME_MAX_PIXELS });
    const metadata = await image.metadata();
    if (metadata.width !== request.width || metadata.height !== request.height || metadata.format !== 'png') throw new Error('OSWORLD_INVALID_IMAGE');
    await image.stats();
    if (request.feedback) {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(request.feedback.image)) throw new Error('OSWORLD_INVALID_IMAGE');
      feedbackPixels = Buffer.from(request.feedback.image, 'base64');
      if (feedbackPixels.length > FEEDBACK_MAX_BYTES) throw new Error('OSWORLD_INVALID_IMAGE');
      const feedbackImage = await sharp(feedbackPixels, { limitInputPixels: 804 * 200 }).metadata();
      if (feedbackImage.format !== 'jpeg' || feedbackImage.width > 804 || feedbackImage.height > 200) throw new Error('OSWORLD_INVALID_IMAGE');
    }
    const frameBudget = CLOUD_FRAME_BYTES - (feedbackPixels?.length ?? 0);
    if (modelRef === CLOUD_MODEL_REF && pixels.length > frameBudget) {
      // Keep the original pixel grid so click coordinates need no inverse transform.
      const settings = [
        [88, '4:4:4'], [76, '4:4:4'], [62, '4:4:4'],
        [62, '4:2:0'], [48, '4:2:0'], [34, '4:2:0'], [28, '4:2:0'],
      ] as const;
      for (const [quality, chromaSubsampling] of settings) {
        encodedPixels = await image.clone().jpeg({ quality, chromaSubsampling, mozjpeg: true }).toBuffer();
        if (encodedPixels.length <= frameBudget) break;
        encodedPixels.fill(0);
        encodedPixels = undefined;
      }
      if (!encodedPixels) throw new Error('OSWORLD_CLOUD_FRAME_LIMIT');
    }
    let observationNote: Parameters<NonNullable<ComputerPredictionInput['observationMemory']>['capture']>[0] | undefined;
    let interactionNormalized = false;
    const adapter = connection.adapter;
    const signal = AbortSignal.timeout(90_000);
    const predictionInput: ComputerPredictionInput = {
      goal: request.goal, image: encodedPixels ?? pixels, mimeType: encodedPixels ? 'image/jpeg' : 'image/png',
      width: request.width, height: request.height,
      summary: request.summary, history: request.history, flowHint: request.recovery,
      maxPlanActions: request.worksheetAddressBatch ? 2 : 1, interactionOnly: true,
      worksheetAddressBatch: request.worksheetAddressBatch,
      desktopFileManagerShortcut: request.desktopFileManagerShortcut,
      desktopApplicationMenuShortcut: request.desktopApplicationMenuShortcut,
      desktopDocumentEvidence: request.desktopDocumentEvidence,
      desktopPresentationReview: request.desktopPresentationReview,
      observationMemory: request.observationNotes && { notes: request.observationNotes, capture: note => { observationNote = note; } },
      ...(feedbackPixels && request.feedback ? { visualFeedback: { image: feedbackPixels,
        description: `Left is before, right is after ${request.feedback.afterInput} (${request.feedback.inputsAgo} inputs ago). Check for a temporary preview or notification that confirms a completed part of the task. Use that feedback to continue the remaining work and verify the final result.` } } : {}),
      actionKinds: guestActions,
      onModelRequest: () => modelRequests++,
      onInteractionNormalized: () => { interactionNormalized = true; },
    };
    const predict = () => predictComputerStep(adapter, predictionInput, () => {}, signal);
    const proposal = await retryCloudDecision(predict, signal, code => { modelRetryReason = code; });
    process.stdout.write(JSON.stringify({ ok: true, modelRef, modelIdentity: connection.modelIdentity, proposal, modelRequests,
      observationNote, modelRetryReason, ...(interactionNormalized ? { interactionNormalized } : {}) }) + '\n');
  } catch (error) {
    // OAuth/provider errors may include sensitive prose. Only emit known diagnostic codes.
    const diagnostic = computerDiagnostic(error);
    const code = diagnostic?.errorCode
      ?? (error instanceof Error && /^(?:OSWORLD|COMPUTER)_[A-Z_0-9]{1,70}$/.test(error.message) ? error.message : 'OSWORLD_BRIDGE_FAILED');
    process.stdout.write(JSON.stringify({ ok: false, errorCode: code, modelRequests, modelRetryReason,
      ...(diagnostic?.validation ? { validation: diagnostic.validation } : {}) }) + '\n');
    process.exitCode = 1;
    break;
  } finally { feedbackPixels?.fill(0); encodedPixels?.fill(0); pixels?.fill(0); }
}
