import { XopcArtifact, XopcChatBlock, XopcChatRow, XopcChatTool, XopcContentBlock, XopcHistoryMedia,
  XopcProductDelivery, XopcProductPresentation, XopcProductReference, XopcTurnOutcome, XopcReviewFinding, XopcMessage, XopcAudioCandidate, XopcAudioWire } from '../model/chat';
import { XopcMemoryReceipt } from '../model/userUnderstanding';
import { markdownLink } from './markdown';
import { mergeChatA2uiUpdates } from './chatA2ui';
import { isRichUiPresentationKind } from './chatRichUi';

export function chatReview(raw?: XopcContentBlock): XopcContentBlock | undefined {
  if (!raw || raw.type !== 'review') return undefined;
  const findings = (Array.isArray(raw.findings) ? raw.findings : []).filter((finding: XopcReviewFinding): boolean =>
    !!finding && typeof finding.title === 'string' && typeof finding.body === 'string' && Number.isInteger(finding.priority) && finding.priority >= 0 && finding.priority <= 3);
  return { type: 'review', target: typeof raw.target === 'string' ? raw.target : '',
    summary: typeof raw.summary === 'string' ? raw.summary : '', findings,
    overallCorrectness: typeof raw.overallCorrectness === 'string' ? raw.overallCorrectness : '',
    overallExplanation: typeof raw.overallExplanation === 'string' ? raw.overallExplanation : '' };
}

export function chatIsSilentReplyFragment(text: string, streaming: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed === 'NO_REPLY') return true;
  return streaming && 'NO_REPLY'.startsWith(trimmed);
}

export function chatAnswerText(row: XopcChatRow): string {
  if (!row.blocks) return row.text.trim();
  return row.blocks.filter((block: XopcChatBlock): boolean => chatIsAnswerBlock(block, !!row.live))
    .map((block: XopcChatBlock): string => block.text).join('\n').trim();
}

export function chatIsAnswerBlock(block: XopcChatBlock, live: boolean = false): boolean {
  if (block.kind !== 'text') return false;
  if (block.presentation === undefined || block.presentation === 'answer') return true;
  if (block.conversationSurface) {
    return !chatIsSilentReplyFragment(block.text, live && block.presentation === 'pending');
  }
  return false;
}

export function chatCompletedStepCount(row: XopcChatRow): number {
  const fromCalls = (row.toolCalls || []).length;
  const fromLive = (row.activityTools || []).filter((item): boolean => item.kind === 'tool' && item.status !== 'running').length;
  return Math.max(fromCalls, fromLive);
}

export function chatProductCapability(reference: XopcProductReference | undefined, capability: string): boolean {
  return !!reference && Array.isArray(reference.capabilities) && reference.capabilities.includes(capability);
}

export function chatResultText(result?: Object): string {
  if (result === undefined || result === null) return '';
  return typeof result === 'string' ? result : JSON.stringify(result);
}

export function chatMedia(block: XopcContentBlock, id: string): XopcHistoryMedia | undefined {
  const mime = block.mimeType || block.source?.media_type || (block.type === 'image' ? 'image/png' : 'audio/mpeg');
  let uri = block.uri || block.source?.data || block.data || '';
  if (uri && !/^(data:|https?:|media:|xopc-file:|\/)/i.test(uri)) uri = 'data:' + mime + ';base64,' + uri.replace(/\s/g, '');
  if (!uri && !block.workspaceRelativePath) return undefined;
  return { id, name: block.name || (block.type === 'image' ? 'image' : 'audio'), type: block.type,
    mimeType: mime, size: 0, uri, workspaceRelativePath: block.workspaceRelativePath };
}

function firstAudioString(items: (string | undefined)[]): string {
  return items.find((item: string | undefined): boolean => typeof item === 'string' && !!item.trim())?.trim() || '';
}

export function chatHistoryAudio(message: XopcMessage, prefix: string): XopcHistoryMedia[] {
  const candidates: XopcAudioCandidate[] = [];
  for (const group of [message.ttsAudio, message.tts_audio, message.tts, message.audio]) {
    if (Array.isArray(group)) group.forEach((item: XopcAudioCandidate): void => { candidates.push(item); });
    else if (group !== undefined) candidates.push(group);
  }
  const uri = firstAudioString([message.ttsAudioUri, message.tts_audio_uri, message.audioUri, message.audio_url]);
  if (uri) candidates.push({ uri, mimeType: firstAudioString([message.mimeType, message.mime_type]), name: message.name });
  const output: XopcHistoryMedia[] = [];
  for (const candidate of candidates) {
    if (!candidate || (typeof candidate !== 'string' && typeof candidate !== 'object')) continue;
    const raw: XopcAudioWire = typeof candidate === 'string' ? { uri: candidate } : candidate;
    const mime = firstAudioString([raw.mimeType, raw.mime_type]) || 'audio/mpeg';
    const data = firstAudioString([raw.data]);
    const source = firstAudioString([raw.uri, raw.url, raw.audioUri, raw.audio_url])
      || (data ? data.startsWith('data:') ? data : 'data:' + mime + ';base64,' + data.replace(/\s/g, '') : '');
    const workspace = firstAudioString([raw.workspaceRelativePath, raw.workspace_relative_path, raw.path]);
    if (!source && !workspace) continue;
    output.push({ id: prefix + ':audio:' + output.length, name: firstAudioString([raw.name]) || 'voice.mp3',
      type: 'audio', mimeType: mime, size: 0, uri: source, workspaceRelativePath: workspace || undefined });
  }
  return output;
}

export function chatAttachments(files: XopcHistoryMedia[], prefix: string): XopcHistoryMedia[] {
  const output = new Map<string, XopcHistoryMedia>();
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    const name = typeof file.name === 'string' ? file.name : 'attachment';
    let mime = typeof file.mimeType === 'string' ? file.mimeType : '';
    if (!mime || mime === 'application/octet-stream') {
      const extension = name.toLowerCase().split('.').pop() || '';
      const known: Record<string, string> = { 'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'webp': 'image/webp', 'gif': 'image/gif',
        'mp3': 'audio/mpeg', 'wav': 'audio/wav', 'm4a': 'audio/mp4', 'mp4': 'video/mp4', 'txt': 'text/plain', 'md': 'text/markdown',
        'html': 'text/html', 'htm': 'text/html', 'csv': 'text/csv', 'xml': 'application/xml', 'pdf': 'application/pdf', 'json': 'application/json',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
      mime = known[extension] || 'application/octet-stream';
    }
    let uri = typeof file.uri === 'string' ? file.uri : '';
    if (!uri && typeof file.data === 'string' && file.data) uri = file.data.startsWith('data:') ? file.data : 'data:' + mime + ';base64,' + file.data;
    const workspace = typeof file.workspaceRelativePath === 'string' ? file.workspaceRelativePath : undefined;
    const id = typeof file.id === 'string' && file.id ? file.id : prefix + ':' + output.size;
    const key = uri || workspace || id;
    const type = /^(image|audio|video)\//.test(mime) ? mime.split('/')[0] : typeof file.type === 'string' ? file.type : 'document';
    output.set(key, { id, name, mimeType: mime, type, size: typeof file.size === 'number' ? file.size : 0, uri,
      fileId: typeof file.fileId === 'string' ? file.fileId : undefined, workspaceRelativePath: workspace,
      extractedText: typeof file.extractedText === 'string' ? file.extractedText : undefined });
  }
  return Array.from(output.values());
}

export function chatOutcome(raw?: XopcTurnOutcome): XopcTurnOutcome | undefined {
  if (!raw || raw.version !== 1 || typeof raw.outcomeId !== 'string' || !Array.isArray(raw.deliverables)) return undefined;
  const items = new Map<string, XopcArtifact>();
  for (const artifact of raw.deliverables) {
    if (!artifact || typeof artifact.artifactId !== 'string' || typeof artifact.title !== 'string'
      || typeof artifact.kind !== 'string' || !['available', 'materializing', 'expired', 'missing', 'failed'].includes(artifact.availability)) continue;
    if ((artifact.uri !== undefined && typeof artifact.uri !== 'string') || (artifact.mimeType !== undefined && typeof artifact.mimeType !== 'string')
      || (artifact.workspaceRelativePath !== undefined && typeof artifact.workspaceRelativePath !== 'string') || (artifact.shareUrl !== undefined && typeof artifact.shareUrl !== 'string')) continue;
    const key = artifact.sourceFileId || artifact.artifactId;
    const old = items.get(key);
    if (!old || artifact.availability === 'available' || old.availability !== 'available') items.set(key, artifact);
  }
  return { version: 1, outcomeId: raw.outcomeId, runId: raw.runId, turnId: raw.turnId, status: raw.status,
    summary: raw.summary, deliverables: Array.from(items.values()) };
}

export function artifactMedia(artifact: XopcArtifact): XopcHistoryMedia {
  return { id: artifact.artifactId, name: artifact.title, type: artifact.kind,
    mimeType: artifact.mimeType || (artifact.kind === 'image' ? 'image/png' : 'application/octet-stream'),
    size: artifact.sizeBytes || 0, uri: artifact.uri || '', fileId: artifact.sourceFileId,
    workspaceRelativePath: artifact.workspaceRelativePath };
}

interface XopcToolOutputEnvelope { text?: string; content?: XopcContentBlock[]; details?: Object; delivery?: XopcProductDelivery; }
function validProductReference(reference?: XopcProductReference): boolean {
  return !!reference && typeof reference.id === 'string' && typeof reference.title === 'string'
    && ['task', 'project', 'note', 'automation', 'session', 'file', 'settings', 'local_app'].includes(reference.kind);
}
function validScheduleProposalPresentation(presentation?: XopcProductPresentation): boolean {
  return !!presentation
    && presentation.kind === 'chat_schedule_proposal'
    && typeof presentation.scheduleId === 'string' && presentation.scheduleId.trim().length > 0
    && typeof presentation.conversationId === 'string' && presentation.conversationId.trim().length > 0
    && typeof presentation.prompt === 'string'
    && !!presentation.schedule
    && (presentation.schedule.kind === 'interval' || presentation.schedule.kind === 'cron');
}
function deliveryRecord(raw?: Object): XopcProductDelivery | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const envelope = raw as XopcToolOutputEnvelope;
  const delivery = envelope.delivery || raw as XopcProductDelivery;
  const tableItems = delivery.presentation?.items;
  const validTable = delivery.presentation?.kind === 'table' && Array.isArray(tableItems)
    && tableItems.every((reference: XopcProductReference): boolean => validProductReference(reference));
  const validProposal = validScheduleProposalPresentation(delivery.presentation);
  if ((delivery.version === 1 || delivery.version === 2) && ['created', 'updated', 'opened', 'started', 'completed', 'failed'].includes(delivery.operation)
    && (validProductReference(delivery.primary) || validTable || validProposal)) return delivery;
  return envelope.details && envelope.details !== raw ? deliveryRecord(envelope.details) : undefined;
}

function displayDeliveries(delivery: XopcProductDelivery): XopcProductDelivery[] {
  if (validScheduleProposalPresentation(delivery.presentation)) return [delivery];
  if (isRichUiPresentationKind(delivery.presentation?.kind)) return [];
  if (delivery.primary?.kind === 'chat_preview') return [];
  if (delivery.presentation?.kind !== 'table') return delivery.primary ? [delivery] : [];
  const rows: XopcProductDelivery[] = [];
  for (const reference of delivery.presentation.items || []) {
    if (reference.kind === 'chat_preview') continue;
    const row: XopcProductDelivery = { version: delivery.version, operation: delivery.operation, primary: reference };
    if (delivery.presentation.query) row.searchResult = true;
    rows.push(row);
  }
  return rows;
}

export function toolOutputText(call: XopcChatTool): string {
  const details = call.details as XopcToolDetails | undefined;
  if (typeof details?.aggregatedOutput === 'string') return details.aggregatedOutput;
  if (typeof details?.diff === 'string') return details.diff;
  try {
    const parsed = JSON.parse(call.result || '') as XopcToolOutputEnvelope;
    if (parsed && Array.isArray(parsed.content)) return parsed.content.filter((part: XopcContentBlock): boolean => part?.type === 'text')
      .map((part: XopcContentBlock): string => part.text || '').join('\n');
    if (parsed && typeof parsed.text === 'string') return parsed.text;
  } catch (_) {}
  return call.result || '';
}

export interface XopcSearchLink { url: string; title: string; }
interface XopcToolDetails { kind?: string; aggregatedOutput?: string; diff?: string; results?: XopcSearchLink[]; details?: XopcToolDetails; }
export function chatSearchLinks(call: XopcChatTool): XopcSearchLink[] {
  if (!chatToolKey(call.name).includes('search')) return [];
  let details = call.details as XopcToolDetails | undefined;
  if (!details?.results) { try { const raw = JSON.parse(call.result || '') as XopcToolDetails; details = raw?.details || raw; } catch (_) {} }
  const found = new Map<string, XopcSearchLink>();
  for (const link of Array.isArray(details?.results) ? details!.results! : []) {
    if (!link || typeof link.url !== 'string' || !markdownLink(link.url)) continue;
    found.set(link.url, { url: link.url, title: typeof link.title === 'string' && link.title.trim() ? link.title : link.url });
  }
  return Array.from(found.values());
}

export function chatDeliveries(row: XopcChatRow): XopcProductDelivery[] {
  if (row.deliveries) {
    const products = new Map<string, XopcProductDelivery>();
    for (const delivery of row.deliveries) {
      for (const display of displayDeliveries(delivery)) {
        if (validScheduleProposalPresentation(display.presentation)) {
          products.set('chat_schedule_proposal:' + (display.presentation?.scheduleId || ''), display);
        } else if (display.primary) {
          products.set(display.primary.kind + ':' + display.primary.id, display);
        }
      }
    }
    return Array.from(products.values());
  }
  const results = new Map<string, XopcProductDelivery>();
  for (const call of row.toolCalls || []) {
    if (call.isError || call.status === 'running' || (call.result === undefined && call.status !== 'done')) continue;
    let delivery = deliveryRecord(call.details);
    if (!delivery) { try { delivery = deliveryRecord(JSON.parse(call.result || '') as Object); } catch (_) {} }
    if (!delivery) {
      const marker = toolOutputText(call).split(/\s+/).find((part: string): boolean => part.startsWith('xopc-product-delivery:'));
      if (marker) { try { delivery = deliveryRecord(JSON.parse(decodeURIComponent(marker.slice(22))) as Object); } catch (_) {} }
    }
    if (!delivery) continue;
    for (const display of displayDeliveries(delivery)) {
      if (validScheduleProposalPresentation(display.presentation)) {
        results.set('chat_schedule_proposal:' + (display.presentation?.scheduleId || ''), display);
      } else if (display.primary && display.primary.kind !== 'file') {
        results.set(display.primary.kind + ':' + display.primary.id, display);
      }
    }
  }
  return Array.from(results.values());
}

interface XopcMemoryReceiptEnvelope {
  receipt?: XopcMemoryReceipt;
  memoryReceipt?: XopcMemoryReceipt;
  details?: XopcMemoryReceiptEnvelope;
  status?: string;
  revisionId?: string;
  docId?: string;
  docTitle?: string;
  summary?: string;
  newContent?: string;
}

function normalizeMemoryReceipt(raw?: Object): XopcMemoryReceipt | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as XopcMemoryReceiptEnvelope;
  const nested = candidate.memoryReceipt ?? candidate.receipt;
  if (nested && typeof nested === 'object') {
    const resolved = normalizeMemoryReceipt(nested);
    if (resolved) return resolved;
  }
  if (candidate.details && candidate.details !== raw) {
    const resolved = normalizeMemoryReceipt(candidate.details);
    if (resolved) return resolved;
  }
  const docId = typeof candidate.docId === 'string' ? candidate.docId.trim() : '';
  const summary = typeof candidate.summary === 'string' ? candidate.summary.trim() : '';
  if (!docId || !summary) return undefined;
  const status = typeof candidate.status === 'string' && candidate.status.trim() ? candidate.status.trim() : 'saved';
  const docTitle = typeof candidate.docTitle === 'string' && candidate.docTitle.trim() ? candidate.docTitle.trim() : docId;
  const revisionId = typeof candidate.revisionId === 'string' && candidate.revisionId.trim() ? candidate.revisionId.trim() : undefined;
  const newContent = typeof candidate.newContent === 'string' && candidate.newContent.trim() ? candidate.newContent.trim() : undefined;
  return { status, revisionId, docId, docTitle, summary, newContent };
}

export function extractMemoryReceiptFromPayload(toolName?: string, details?: Object, result?: Object): XopcMemoryReceipt | undefined {
  if (!toolName || chatToolKey(toolName).toLowerCase() !== 'memory_write') return undefined;
  const fromDetails = normalizeMemoryReceipt(details);
  if (fromDetails) return fromDetails;
  if (result !== undefined && result !== null) {
    if (typeof result === 'string') {
      try {
        const parsed = JSON.parse(result) as Object;
        return normalizeMemoryReceipt(parsed);
      } catch (_) {
        return undefined;
      }
    }
    return normalizeMemoryReceipt(result);
  }
  return undefined;
}

export function mergeMemoryReceipts(
  existing?: XopcMemoryReceipt[],
  incoming?: XopcMemoryReceipt[],
): XopcMemoryReceipt[] | undefined {
  if (!existing?.length && !incoming?.length) return undefined;
  const byKey = new Map<string, XopcMemoryReceipt>();
  for (const item of (existing ?? []).concat(incoming ?? [])) {
    const key = item.revisionId || (item.docId + ':' + item.summary);
    byKey.set(key, item);
  }
  const merged = Array.from(byKey.values());
  return merged.length > 0 ? merged : undefined;
}

export function extractMemoryReceiptsFromToolCalls(toolCalls?: XopcChatTool[]): XopcMemoryReceipt[] {
  if (!toolCalls?.length) return [];
  const receipts: XopcMemoryReceipt[] = [];
  for (const call of toolCalls) {
    if (call.isError) continue;
    const receipt = extractMemoryReceiptFromPayload(call.name, call.details, call.result);
    if (receipt) receipts.push(receipt);
  }
  return mergeMemoryReceipts(undefined, receipts) ?? [];
}

export function refreshChatRow(row: XopcChatRow): XopcChatRow {
  const blocks = row.blocks || [];
  row.text = blocks.filter((block: XopcChatBlock): boolean => block.kind === 'text').map((block: XopcChatBlock): string => block.text).join('\n').trim();
  row.thinking = blocks.filter((block: XopcChatBlock): boolean => block.kind === 'thinking').map((block: XopcChatBlock): string => block.text).join('\n').trim();
  row.toolCalls = blocks.filter((block: XopcChatBlock): boolean => !!block.call).map((block: XopcChatBlock): XopcChatTool => block.call!);
  row.tools = row.toolCalls.map((call: XopcChatTool): string => call.name + '\n' + chatResultText(call.input) + '\n' + (call.result || '')).join('\n').trim();
  row.memoryReceipts = mergeMemoryReceipts(row.memoryReceipts, extractMemoryReceiptsFromToolCalls(row.toolCalls));
  return row;
}

// Retain segment identity; never fold distinct turns even if a user row is outside the current page.
export function mergeAssistantRows(rows: XopcChatRow[]): XopcChatRow[] {
  const output: XopcChatRow[] = [];
  for (const row of rows) {
    const previous = output[output.length - 1];
    if (!row.sourceIds) row.sourceIds = [row.id];
    if (row.role !== 'assistant' || previous?.role !== 'assistant'
      || !!row.voiceCallSummary || !!previous.voiceCallSummary
      || (row.turnId && previous.turnId && row.turnId !== previous.turnId)) {
      output.push(row); continue;
    }
    const blocks = previous.blocks || [];
    for (const block of row.blocks || []) {
      const index = blocks.findIndex((old: XopcChatBlock): boolean => old.id === block.id);
      if (index < 0) blocks.push(block); else blocks[index] = block;
    }
    previous.blocks = blocks; previous.outcome = row.outcome || previous.outcome; previous.turnId = row.turnId || previous.turnId;
    if (row.transcriptEntryId) previous.transcriptEntryId = row.transcriptEntryId;
    if (previous.timestampMs === undefined && row.timestampMs !== undefined) previous.timestampMs = row.timestampMs;
    previous.executionActivity = previous.executionActivity || row.executionActivity;
    if (previous.deliveries || row.deliveries) previous.deliveries = (previous.deliveries || []).concat(row.deliveries || []);
    if (previous.memoryReceipts || row.memoryReceipts) {
      previous.memoryReceipts = mergeMemoryReceipts(previous.memoryReceipts, row.memoryReceipts);
    }
    if (row.a2uiUpdates) previous.a2uiUpdates = mergeChatA2uiUpdates(previous.a2uiUpdates, row.a2uiUpdates);
    if (previous.generatedMediaIds || row.generatedMediaIds) {
      previous.generatedMediaIds = Array.from(new Set<string>((previous.generatedMediaIds ?? []).concat(row.generatedMediaIds ?? [])));
    }
    previous.sourceIds = Array.from(new Set<string>((previous.sourceIds || [previous.id]).concat(row.sourceIds)));
    const media = previous.media || [];
    previous.media = media.concat((row.media || []).filter((file: XopcHistoryMedia): boolean => !media.some((old: XopcHistoryMedia): boolean => old.uri === file.uri && old.id === file.id)));
    refreshChatRow(previous);
  }
  return output;
}

export function chatActivities(row: XopcChatRow, reasoning: string): XopcChatBlock[] {
  return (row.blocks || []).filter((block: XopcChatBlock): boolean => block.kind === 'tool' || block.kind === 'plan' || block.kind === 'diff'
    || (reasoning !== 'off' && ((block.kind === 'thinking' && (!!block.text.trim() || !!block.active))
      || (block.kind === 'text' && (block.presentation === 'pending' || block.presentation === 'narration') && !!block.text.trim()))));
}

export function chatAnswerStarted(row: XopcChatRow): boolean {
  if (!row.blocks) return !!row.text.trim();
  return row.blocks.some((block: XopcChatBlock): boolean => chatIsAnswerBlock(block, !!row.live) && !!block.text.trim());
}

export function chatToolKey(name: string): string { return name.split('__').pop() || name; }
export function chatToolDisplayKind(name: string): string {
  const key = chatToolKey(name).toLowerCase().replace(/-/g, '_');
  if (key.includes('search')) return 'search';
  if (key === 'read_file' || key === 'read_media' || key === 'image') return 'read';
  if (key === 'exec_command' || key === 'run_command') return 'command';
  if (key === 'write_file') return 'write';
  if (key === 'apply_patch' || key === 'edit_file') return 'edit';
  if (key === 'web_fetch' || key === 'web_extract' || key === 'open_url' || key === 'browser' || key === 'browser_use') return 'fetch';
  if (key === 'create_share') return 'share';
  if (key === 'text_to_speech') return 'speech';
  if (key === 'publish_artifacts') return 'publish';
  if (key === 'update_plan') return 'plan';
  return 'other';
}
