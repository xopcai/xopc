import { Loader, type Container, type LoaderIndicatorOptions, type TUI } from '@earendil-works/pi-tui';

import { theme } from '../theme.js';
import { formatActiveRunStatus, formatRunDuration } from '../tui-run-status-format.js';
import type { TuiState } from '../tui-types.js';

export const TUI_BUSY_ACTIVITY_STATES = new Set<string>([
  'sending',
  'waiting',
  'awaiting-input',
  'streaming',
  'reviewing',
  'running',
  'compacting',
  'stalled',
  'recovering',
  'aborting',
]);

export interface ActivityStatusControllerDeps {
  tui: Pick<TUI, 'requestRender'> & { terminal: { setProgress(active: boolean): void } };
  statusContainer: Pick<Container, 'clear' | 'addChild'>;
  invalidateBottomBar: () => void;
  state: TuiState;
  showTerminalProgress: () => boolean;
  getExtensionWorkingOverlay: () => {
    visible: boolean;
    message?: string;
    indicator?: LoaderIndicatorOptions;
  };
  createLoader?: (indicator?: LoaderIndicatorOptions) => Loader;
  now?: () => number;
}

export interface ActivityStatusController {
  isBusy(status?: string): boolean;
  getLastStreamActivityAt(): number;
  touchStreamingActivity(): void;
  syncTerminalProgress(): void;
  renderStatus(): void;
  setActivityStatus(status: string): void;
  setConnectionStatus(text: string): void;
  setIndicator(indicator?: LoaderIndicatorOptions): void;
  dispose(): void;
}

/**
 * Manages the TUI live activity spinner, elapsed-time refresh timer,
 * OSC 9;4 terminal progress indicator, and stream activity heartbeat.
 */
export function createActivityStatusController(
  deps: ActivityStatusControllerDeps,
): ActivityStatusController {
  const now = deps.now ?? Date.now;
  let statusLoader: Loader | null = null;
  let statusStartedAt: number | null = null;
  let lastActivityStatus = '';
  let elapsedTimerId: ReturnType<typeof setInterval> | null = null;
  let lastStreamActivityAt = now();

  const isBusy = (status = deps.state.activityStatus): boolean => TUI_BUSY_ACTIVITY_STATES.has(status);

  const syncTerminalProgress = () => {
    if (!deps.showTerminalProgress()) {
      deps.tui.terminal.setProgress(false);
      return;
    }
    deps.tui.terminal.setProgress(isBusy());
  };

  const touchStreamingActivity = () => {
    lastStreamActivityAt = now();
    if (deps.state.activeRunId && deps.state.runStatus.lastActivityAt == null) {
      deps.state.runStatus = {
        ...deps.state.runStatus,
        runId: deps.state.activeRunId,
        startedAt: deps.state.runStatus.startedAt ?? lastStreamActivityAt,
        lastActivityAt: lastStreamActivityAt,
      };
    }
  };

  const clearElapsedTimer = () => {
    if (elapsedTimerId) {
      clearInterval(elapsedTimerId);
      elapsedTimerId = null;
    }
  };

  const renderStatus = () => {
    const busy = isBusy();
    const ext = deps.getExtensionWorkingOverlay();
    if (busy && ext.visible) {
      if (!statusStartedAt || lastActivityStatus !== deps.state.activityStatus) {
        statusStartedAt = now();
      }
      if (!statusLoader) {
        deps.statusContainer.clear();
        statusLoader = deps.createLoader
          ? deps.createLoader(ext.indicator)
          : new Loader(
              deps.tui as TUI,
              (spinner) => theme.accent(spinner),
              (text) => theme.bold(theme.accentSoft(text)),
              '',
              ext.indicator,
            );
        deps.statusContainer.addChild(statusLoader);
      }
      const renderLoaderMessage = () => {
        const activeRunStatus = formatActiveRunStatus(deps.state);
        if (activeRunStatus) return activeRunStatus;
        const elapsed = formatRunDuration(now() - statusStartedAt!);
        const message = deps.state.progressMessage ?? ext.message ?? deps.state.activityStatus;
        return `${message} (${elapsed})`;
      };
      statusLoader.setMessage(`xopc • ${renderLoaderMessage()} | ${deps.state.connectionStatus}`);
      if (!elapsedTimerId) {
        elapsedTimerId = setInterval(() => {
          if (statusStartedAt && statusLoader) {
            statusLoader.setMessage(`xopc • ${renderLoaderMessage()} | ${deps.state.connectionStatus}`);
          }
        }, 1000);
      }
    } else {
      if (!busy) {
        deps.state.progressMessage = null;
        statusStartedAt = null;
      }
      clearElapsedTimer();
      statusLoader?.stop();
      statusLoader = null;
      deps.statusContainer.clear();
    }
    lastActivityStatus = deps.state.activityStatus;
    deps.invalidateBottomBar();
    syncTerminalProgress();
    deps.tui.requestRender();
  };

  const setActivityStatus = (status: string) => {
    deps.state.activityStatus = status as TuiState['activityStatus'];
    renderStatus();
  };

  const setConnectionStatus = (text: string) => {
    deps.state.connectionStatus = text;
    renderStatus();
  };

  const setIndicator = (indicator?: LoaderIndicatorOptions) => {
    statusLoader?.setIndicator(indicator);
  };

  const dispose = () => {
    clearElapsedTimer();
    statusLoader?.stop();
    statusLoader = null;
    deps.statusContainer.clear();
    deps.tui.terminal.setProgress(false);
  };

  return {
    isBusy,
    getLastStreamActivityAt: () => lastStreamActivityAt,
    touchStreamingActivity,
    syncTerminalProgress,
    renderStatus,
    setActivityStatus,
    setConnectionStatus,
    setIndicator,
    dispose,
  };
}
