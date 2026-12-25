import type { TUI } from '@earendil-works/pi-tui';

import type { SessionTimelineItem } from '../../session/transcript-outline.js';
import type { ChatLog } from '../components/chat-log.js';
import { theme } from '../theme.js';
import {
  buildTuiTimelineTurns,
  findNearestTimelineTurnByDisplayIndex,
  findTimelineTurnByNumber,
  type TuiTimelineTurn,
} from '../tui-timeline.js';

export interface TimelineCommandDeps {
  chatLog: ChatLog;
  tui: Pick<TUI, 'requestRender'>;
  uiOverlays?: { openTimeline?: (initialQuery?: string) => void };
  loadTimeline?: () => Promise<SessionTimelineItem[]> | SessionTimelineItem[];
  loadHistoryWindow?: (opts: { rowNumber: number }) => boolean | Promise<boolean>;
  loadSessionHistory?: () => void | Promise<void>;
}

function timelineUsage(): string {
  return [
    'Usage: /timeline [turn|latest|prev|next|search <text>]',
    'Examples: /timeline, /timeline 12, /timeline prev, /timeline search deploy',
  ].join('\n');
}

function currentTimelineTurnIndex(turns: readonly TuiTimelineTurn[], chatLog: ChatLog): number {
  const viewState = chatLog.getTimelineViewportState();
  if (viewState.mode === 'history') {
    const current = findNearestTimelineTurnByDisplayIndex(turns, viewState.displayIndex);
    const index = current ? turns.findIndex((turn) => turn.id === current.id) : -1;
    return index >= 0 ? index : turns.length - 1;
  }
  return turns.length - 1;
}

export async function runTimelineCommand(commandArgs: string, deps: TimelineCommandDeps): Promise<void> {
  const raw = commandArgs.trim();
  if (!raw) {
    if (deps.uiOverlays?.openTimeline) {
      deps.uiOverlays.openTimeline();
    } else {
      deps.chatLog.addSystem('Timeline picker is not available in this mode.');
      deps.tui.requestRender();
    }
    return;
  }

  const [subcommandRaw, ...rest] = raw.split(/\s+/);
  const subcommand = (subcommandRaw ?? '').toLowerCase();

  if (subcommand === 'search' || subcommand === 'find') {
    if (deps.uiOverlays?.openTimeline) {
      deps.uiOverlays.openTimeline(rest.join(' ').trim());
    } else {
      deps.chatLog.addSystem('Timeline picker is not available in this mode.');
      deps.tui.requestRender();
    }
    return;
  }

  if (subcommand === 'latest' || subcommand === 'live' || subcommand === 'end') {
    await deps.loadSessionHistory?.();
    deps.chatLog.jumpToLatest();
    deps.chatLog.addSystem(theme.dim('Returned to latest transcript view.'));
    deps.tui.requestRender();
    return;
  }

  if (!deps.loadTimeline) {
    deps.chatLog.addSystem('Timeline is not available in this mode.');
    deps.tui.requestRender();
    return;
  }

  const turns = buildTuiTimelineTurns(await Promise.resolve(deps.loadTimeline()));
  if (turns.length === 0) {
    deps.chatLog.addSystem('No timeline turns found.');
    deps.tui.requestRender();
    return;
  }

  let target: TuiTimelineTurn | undefined;
  if (subcommand === 'prev' || subcommand === 'previous') {
    target = turns[Math.max(0, currentTimelineTurnIndex(turns, deps.chatLog) - 1)];
  } else if (subcommand === 'next') {
    target = turns[Math.min(turns.length - 1, currentTimelineTurnIndex(turns, deps.chatLog) + 1)];
  } else {
    const turnNumber = Number.parseInt(subcommand, 10);
    if (!Number.isFinite(turnNumber) || String(turnNumber) !== subcommand) {
      deps.chatLog.addSystem(timelineUsage());
      deps.tui.requestRender();
      return;
    }
    target = findTimelineTurnByNumber(turns, turnNumber);
  }

  if (!target) {
    deps.chatLog.addSystem(`Timeline turn not found: ${raw}`);
    deps.tui.requestRender();
    return;
  }

  if (!deps.chatLog.jumpToDisplayIndex(target.displayIndex)) {
    const loaded =
      target.rowNumber !== undefined && deps.loadHistoryWindow
        ? await deps.loadHistoryWindow({ rowNumber: target.rowNumber })
        : false;
    if (loaded && deps.chatLog.jumpToDisplayIndex(target.displayIndex)) {
      deps.tui.requestRender();
      return;
    }
    deps.chatLog.addSystem(`Turn ${target.turn} is outside loaded history.`);
  }
  deps.tui.requestRender();
}
