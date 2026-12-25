import type { TuiBackend, TuiRewindCheckpoint, TuiRewindMode } from '../tui-backend.js';
import type { TuiState } from '../tui-types.js';

export interface RewindCommandContext {
  client: TuiBackend;
  state: TuiState;
  sessionVersion?: () => number;
  choose: (title: string, options: string[]) => Promise<string | undefined>;
  showText: (title: string, text: string) => void;
  reloadHistory: () => Promise<void>;
  restorePrompt: (text: string) => void;
  forkAtRow?: (rowNumber: number) => Promise<void>;
}

function formatCheckpointChoice(item: TuiRewindCheckpoint): string {
  const badge = item.hasWorkspaceCheckpoint
    ? item.filesChanged && item.filesChanged > 0
      ? `[conv + ${item.filesChanged} file${item.filesChanged === 1 ? '' : 's'}]`
      : '[conv + workspace]'
    : '[conversation]';
  return `Turn ${item.turnNumber} ${badge} · ${item.preview}`;
}

export async function runTuiRewindCommand(
  args: string,
  context: RewindCommandContext,
): Promise<string | undefined> {
  const { client, state } = context;
  const conversationId = state.currentConversationId;
  const version = context.sessionVersion?.();
  const isCurrent = () => state.currentConversationId === conversationId && version === context.sessionVersion?.();

  if (state.activeRunId || state.isCompacting || state.activityStatus === 'sending') {
    throw new Error('Wait for the active run to finish before rewinding.');
  }
  if (typeof client.listCheckpoints !== 'function' || typeof client.rewindSession !== 'function') {
    throw new Error('Checkpoint rewind is not supported by this backend.');
  }

  const checkpoints = await client.listCheckpoints(conversationId);
  if (!isCurrent()) return;
  if (!checkpoints.length) {
    return 'No turns available to rewind in this conversation.';
  }

  const rawArg = args.trim().toLowerCase();
  let selected: TuiRewindCheckpoint | undefined;
  if (!rawArg) {
    const ordered = [...checkpoints].reverse();
    const choices = ordered.map(formatCheckpointChoice);
    const picked = await context.choose('Rewind to checkpoint (reverts turn and later turns)', choices);
    if (!picked || !isCurrent()) return;
    selected = ordered[choices.indexOf(picked)];
  } else if (rawArg === 'last' || rawArg === 'latest') {
    selected = checkpoints[checkpoints.length - 1];
  } else {
    const turnNumber = Number.parseInt(rawArg, 10);
    if (!Number.isFinite(turnNumber) || String(turnNumber) !== rawArg) {
      throw new Error('Usage: /rewind [turn-number|last]');
    }
    selected = checkpoints.find((item) => item.turnNumber === turnNumber);
    if (!selected) {
      throw new Error(`Turn ${turnNumber} not found (1–${checkpoints.length}).`);
    }
  }

  if (!selected || !isCurrent()) return;

  const hasWorkspaceInRange = checkpoints.some(
    (item) => item.userRoundIndex >= selected!.userRoundIndex && item.hasWorkspaceCheckpoint,
  );

  const actions: string[] = [];
  if (hasWorkspaceInRange) actions.push('Rewind conversation & workspace');
  actions.push('Rewind conversation only');
  if (hasWorkspaceInRange) actions.push('Restore workspace files only');
  if (selected.hasWorkspaceCheckpoint && selected.turnId && typeof client.getCheckpointDiff === 'function') {
    actions.push('Inspect turn diff');
  }
  if (context.forkAtRow) {
    actions.push('Fork at this turn instead (keep current session)');
  }
  actions.push('Cancel');

  const action = await context.choose(`Turn ${selected.turnNumber}: ${selected.preview}`, actions);
  if (!action || action === 'Cancel' || !isCurrent()) return;

  if (action === 'Inspect turn diff' && selected.turnId && client.getCheckpointDiff) {
    const diffResult = await client.getCheckpointDiff(conversationId, selected.turnId);
    if (!isCurrent()) return;
    const text = diffResult.diff?.diff?.trim() || 'No workspace file changes recorded for this turn.';
    context.showText(`Turn ${selected.turnNumber} checkpoint diff`, text);
    return;
  }

  if (action.startsWith('Fork at this turn') && context.forkAtRow) {
    await context.forkAtRow(selected.rowNumber);
    return;
  }

  const mode: TuiRewindMode = action === 'Rewind conversation & workspace'
    ? 'both'
    : action === 'Restore workspace files only'
      ? 'workspace'
      : 'conversation';

  const result = await client.rewindSession(conversationId, {
    userRoundIndex: selected.userRoundIndex,
    turnId: selected.turnId,
    mode,
  });
  if (!isCurrent()) return;

  if (result.rewoundConversation) {
    await context.reloadHistory();
    if (result.restoredPrompt) {
      context.restorePrompt(result.restoredPrompt);
    }
  }

  const parts: string[] = [];
  if (result.rewoundConversation) {
    parts.push(`rewound conversation before turn ${selected.turnNumber} (${result.removedMessages} message(s) removed)`);
  }
  if (result.restoredWorkspace) {
    parts.push(`restored workspace files (${result.filesChanged} file change(s))`);
  }
  if (result.restoredPrompt && result.rewoundConversation) {
    parts.push('prompt restored to composer');
  }
  return parts.length ? `Rewind complete: ${parts.join(' · ')}.` : 'Nothing was changed.';
}
