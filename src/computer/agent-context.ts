import { createHash, randomUUID } from 'node:crypto';
import type { Api, Model, ImageContent } from '@earendil-works/pi-ai';
import type { ComputerModelBinding } from '@xopcai/computer-control-contract';

const MAX_SLIDING_FRAMES_PER_OWNER = 3;

type AgentTurn = {
  runId: string; binding: ComputerModelBinding; visual: boolean;
  authorize?: (operation: string, args: unknown) => Promise<void>;
  complete?: (operation: string, result: unknown) => Promise<unknown>;
  cleanup?: () => Promise<unknown>;
};
type EphemeralFrame = {
  id: string;
  owner: string;
  runId: string;
  toolCallId: string;
  binding: string;
  bytes: Uint8Array;
  mimeType: string;
  createdAt: number;
  expiresAt: number;
};

const turns = new Map<string, AgentTurn>();
const frames = new Map<string, EphemeralFrame>();

/** Called by the actual embedded model request, never from tool arguments. */
export function bindComputerAgentTurn(owner: string, runId: string, model: Model<Api>): void {
  const previous = turns.get(owner);
  let origin: string;
  try { origin = new URL(model.baseUrl).origin; }
  catch {
    clearComputerFrames(owner);
    if (previous) turns.set(owner, { ...previous, runId, visual: false });
    return;
  }
  const binding: ComputerModelBinding = {
    planner: 'agent', runId, modelRef: `${model.provider}/${model.id}`,
    origin, runtimeLocation: 'unknown',
    recipientHash: createHash('sha256').update(JSON.stringify([model.api, model.baseUrl])).digest('hex'),
  };
  turns.set(owner, { ...(previous?.runId === runId ? previous : {}), runId, binding, visual: model.input?.includes('image') === true });
}

export function hasVisualComputerAgentTurn(owner: string): boolean {
  return turns.get(owner)?.visual === true;
}

export function computerAgentTurn(owner: string): AgentTurn {
  const turn = turns.get(owner);
  if (!turn?.visual) throw new Error('COMPUTER_AGENT_MODEL_REQUIRED');
  return turn;
}

export function setComputerProgramAuthorization(owner: string, authorize: AgentTurn['authorize'], complete?: AgentTurn['complete']): void {
  const turn = turns.get(owner);
  if (turn) { turn.authorize = authorize; turn.complete = complete; }
}

/**
 * Retains an ephemeral in-memory frame in a bounded sliding window (max 3 frames per owner)
 * so the main visual model can see immediate visual trajectories without persisting pixels.
 */
export function retainComputerFrame(
  owner: string,
  toolCallId: string,
  bytes: Uint8Array,
  mimeType: string,
  options?: { replaceAll?: boolean },
): string {
  const turn = computerAgentTurn(owner);
  const now = Date.now();
  if (options?.replaceAll) {
    clearComputerFrames(owner);
  } else {
    // Evict expired frames and same-toolCallId duplicates, keeping the sliding window bounded.
    const owned: EphemeralFrame[] = [];
    for (const [id, frame] of frames) {
      if (frame.expiresAt <= now || (frame.owner === owner && frame.toolCallId === toolCallId)) {
        frame.bytes.fill(0);
        frames.delete(id);
      } else if (frame.owner === owner) {
        owned.push(frame);
      }
    }
    owned.sort((a, b) => a.createdAt - b.createdAt);
    while (owned.length >= MAX_SLIDING_FRAMES_PER_OWNER) {
      const oldest = owned.shift()!;
      oldest.bytes.fill(0);
      frames.delete(oldest.id);
    }
  }
  const id = randomUUID();
  frames.set(id, {
    id,
    owner,
    toolCallId,
    runId: turn.runId,
    binding: JSON.stringify(turn.binding),
    bytes: new Uint8Array(bytes),
    mimeType,
    createdAt: now,
    expiresAt: now + 120_000,
  });
  return id;
}

export function clearComputerFrames(owner: string): void {
  for (const [id, frame] of frames) {
    if (frame.owner === owner || frame.expiresAt <= Date.now()) {
      frame.bytes.fill(0);
      frames.delete(id);
    }
  }
}

export function computerRequestFrameCleanup(owner: string, runId: string): () => void {
  const captured = [...frames].filter(([, frame]) => frame.owner === owner && frame.runId === runId);
  return () => {
    // Keep only the most recent frame across immediate continuation within the same run;
    // zero and evict older projected frames after the request finishes.
    const sorted = captured.sort(([, a], [, b]) => a.createdAt - b.createdAt);
    for (const [id, frame] of sorted.slice(0, Math.max(0, sorted.length - 1))) {
      if (frames.get(id) === frame) {
        frame.bytes.fill(0);
        frames.delete(id);
      }
    }
  };
}

/** Projects a copy for one provider request; persisted messages retain only text. */
export function computerImagesForRequest(owner: string, runId: string, toolCallId: string): ImageContent[] {
  const turn = turns.get(owner);
  if (!turn?.visual || turn.runId !== runId) return [];
  const result: ImageContent[] = [];
  for (const [id, frame] of frames) {
    if (frame.expiresAt <= Date.now()) { frame.bytes.fill(0); frames.delete(id); continue; }
    if (frame.owner === owner && frame.runId === runId && frame.toolCallId === toolCallId
      && frame.binding === JSON.stringify(turn.binding)) {
      result.push({ type: 'image', data: Buffer.from(frame.bytes).toString('base64'), mimeType: frame.mimeType });
    }
  }
  return result;
}

export async function endComputerAgentTurn(owner: string, runId: string): Promise<void> {
  const turn = turns.get(owner);
  if (turn?.runId !== runId) return;
  try { await turn.cleanup?.(); }
  finally { clearComputerFrames(owner); turns.delete(owner); }
}
