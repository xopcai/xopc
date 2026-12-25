import type { TuiBackend, TuiJobStreamSession, TuiJobStreamSnapshot } from './tui-backend.js';

function isStreamSetupUnsupportedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\(501\)|not supported|WebSocket is unavailable/i.test(message);
}

/**
 * Attach explicitly to a running PTY; Ctrl+] detaches without killing it.
 *
 * Uses push-streaming (`client.attachJobStream`, backed by in-process subscription
 * in embedded mode or WebSocket in Gateway mode) when available, and falls back to
 * HTTP polling against older Gateways.
 */
export async function attachTuiTerminal(client: TuiBackend, conversationId: string, id: string): Promise<void> {
  if (typeof client.attachJobStream === 'function') {
    const setup = await tryStartStreamingSession(client, conversationId, id);
    if (setup) {
      await runStreamingSession(setup);
      return;
    }
  }
  await attachTuiTerminalPolling(client, conversationId, id);
}

interface PendingStreamSetup {
  session: TuiJobStreamSession;
  bufferedSnapshots: TuiJobStreamSnapshot[];
  bufferedOutputs: Array<{ chunk: string; offset?: number }>;
  initialFailure?: unknown;
  bindLiveHandlers: (handlers: {
    onSnapshot: (snapshot: TuiJobStreamSnapshot) => void;
    onOutput: (chunk: string, offset?: number) => void;
    onError: (message: string) => void;
  }) => void;
}

async function tryStartStreamingSession(
  client: TuiBackend,
  conversationId: string,
  id: string,
): Promise<PendingStreamSetup | null> {
  const bufferedSnapshots: TuiJobStreamSnapshot[] = [];
  const bufferedOutputs: Array<{ chunk: string; offset?: number }> = [];
  let initialFailure: unknown;
  let liveHandlers: {
    onSnapshot: (snapshot: TuiJobStreamSnapshot) => void;
    onOutput: (chunk: string, offset?: number) => void;
    onError: (message: string) => void;
  } | null = null;

  try {
    const session = await client.attachJobStream!(conversationId, id, {
      onSnapshot: (snapshot) => {
        if (liveHandlers) liveHandlers.onSnapshot(snapshot);
        else bufferedSnapshots.push(snapshot);
      },
      onOutput: (chunk, offset) => {
        if (liveHandlers) liveHandlers.onOutput(chunk, offset);
        else bufferedOutputs.push({ chunk, offset });
      },
      onError: (message) => {
        if (liveHandlers) liveHandlers.onError(message);
        else initialFailure = new Error(message);
      },
    });
    return {
      session,
      bufferedSnapshots,
      bufferedOutputs,
      get initialFailure() {
        return initialFailure;
      },
      bindLiveHandlers: (handlers) => {
        liveHandlers = handlers;
      },
    };
  } catch (error) {
    if (isStreamSetupUnsupportedError(error)) return null;
    throw error;
  }
}

async function runStreamingSession(setup: PendingStreamSetup): Promise<void> {
  const { session } = setup;
  let detached = false;
  let failure: unknown = setup.initialFailure;
  let offset = 0;
  let inputQueue = Promise.resolve();

  const raw = process.stdin.isRaw;
  const paused = process.stdin.isPaused();

  const writeSnapshot = (snapshot: TuiJobStreamSnapshot) => {
    const start = snapshot.offset - snapshot.data.length;
    if (start > 0) {
      process.stdout.write('\r\n[Earlier terminal output was truncated]\r\n');
    }
    if (snapshot.data) {
      process.stdout.write(snapshot.data);
    }
    offset = snapshot.offset;
  };

  const writeOutput = (chunk: string, nextOffset?: number) => {
    if (typeof nextOffset === 'number' && nextOffset <= offset) return;
    if (chunk) process.stdout.write(chunk);
    offset = typeof nextOffset === 'number' ? nextOffset : offset + chunk.length;
  };

  const sendResize = () => {
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 30;
    if (detached) return;
    inputQueue = inputQueue.then(() => session.resize(cols, rows)).catch((error) => {
      if (!detached) {
        failure = error;
        detached = true;
        session.close();
      }
    });
  };

  const onInput = (chunk: Buffer) => {
    const text = chunk.toString();
    const escape = text.indexOf('\x1d');
    const chars = escape < 0 ? text : text.slice(0, escape);
    if (chars) {
      inputQueue = inputQueue.then(() => session.write(chars)).catch((error) => {
        if (!detached) {
          failure = error;
          detached = true;
          session.close();
        }
      });
    }
    if (escape >= 0) {
      detached = true;
      inputQueue = inputQueue.finally(() => {
        session.close();
      });
    }
  };

  process.stdin.setRawMode?.(true);
  process.stdin.on('data', onInput);
  process.stdin.resume();
  process.stdout.on('resize', sendResize);
  process.stdout.write('\x1b[2J\x1b[HAttached terminal (streaming) · Ctrl+] detach\r\n');

  // Flush any snapshots/chunks received during handshake AFTER clearing the screen.
  for (const snapshot of setup.bufferedSnapshots) writeSnapshot(snapshot);
  for (const item of setup.bufferedOutputs) writeOutput(item.chunk, item.offset);
  setup.bindLiveHandlers({
    onSnapshot: writeSnapshot,
    onOutput: writeOutput,
    onError: (message) => {
      if (!detached) {
        failure = new Error(message);
        detached = true;
      }
    },
  });

  try {
    if (!failure) {
      sendResize();
      await session.done;
    }
    await inputQueue;
    if (failure) throw failure;
  } finally {
    detached = true;
    process.stdout.off('resize', sendResize);
    process.stdin.off('data', onInput);
    session.close();
    if (paused) process.stdin.pause();
    process.stdin.setRawMode?.(raw ?? false);
    process.stdout.write('\x1b[0m\x1b[?25h\r\nDetached terminal\r\n');
  }
}

async function attachTuiTerminalPolling(client: TuiBackend, conversationId: string, id: string): Promise<void> {
  const initial = await client.getJob(conversationId, id);
  if (!initial.tty || initial.status !== 'running') throw new Error('Attach requires a running job created with tty:true.');
  let offset = (initial.outputLength ?? initial.aggregatedOutput.length) - initial.aggregatedOutput.length;
  let cols = 0, rows = 0, detached = false;
  let failure: unknown;
  let inputQueue = Promise.resolve();
  const input = (chunk: Buffer) => {
    const text = chunk.toString();
    const escape = text.indexOf('\x1d');
    const chars = escape < 0 ? text : text.slice(0, escape);
    if (escape >= 0) detached = true;
    if (chars) inputQueue = inputQueue.then(() => client.writeJob(conversationId, id, chars)).catch(error => { failure = error; detached = true; });
  };
  const raw = process.stdin.isRaw;
  const paused = process.stdin.isPaused();
  process.stdin.setRawMode?.(true);
  process.stdin.on('data', input);
  process.stdin.resume();
  process.stdout.write('\x1b[2J\x1b[HAttached terminal · Ctrl+] detach\r\n');
  try {
    while (!detached) {
      if (cols !== process.stdout.columns || rows !== process.stdout.rows) {
        cols = process.stdout.columns || 100; rows = process.stdout.rows || 30;
        await client.resizeJob(conversationId, id, cols, rows);
      }
      const job = await client.getJob(conversationId, id);
      const end = job.outputLength ?? job.aggregatedOutput.length;
      const start = end - job.aggregatedOutput.length;
      if (offset < start) process.stdout.write('\r\n[Earlier terminal output was truncated]\r\n');
      if (offset < end) process.stdout.write(job.aggregatedOutput.slice(Math.max(0, offset - start)));
      offset = end;
      if (job.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await inputQueue;
    if (failure) throw failure;
  } finally {
    process.stdin.off('data', input);
    if (paused) process.stdin.pause();
    process.stdin.setRawMode?.(raw ?? false);
    process.stdout.write('\x1b[0m\x1b[?25h\r\nDetached terminal\r\n');
  }
}
