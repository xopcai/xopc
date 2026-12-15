import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveStarPromptPath } from '../../config/paths-state.js';
import {
  STAR_PROMPT_MIN_COMPLETED_TURNS,
  formatStarPrompt,
  maybePrintStarPrompt,
  readStarPromptState,
  recordCompletedConversationTurn,
  shouldShowStarPrompt,
  type StarPromptState,
} from '../star-prompt.js';

const SHOWN_AT = '2026-12-15T02:00:00.000Z';

function readyState(completedTurns = STAR_PROMPT_MIN_COMPLETED_TURNS): StarPromptState {
  return { completedTurns };
}

describe('shouldShowStarPrompt', () => {
  it('locks the threshold at three completed turns', () => {
    expect(STAR_PROMPT_MIN_COMPLETED_TURNS).toBe(3);
  });

  it('shows on a TTY after three turns when the hint is new', () => {
    expect(shouldShowStarPrompt({
      stdoutIsTTY: true,
      env: {},
      state: readyState(),
    })).toBe(true);
  });

  it('stays quiet when stdout is not a TTY', () => {
    expect(shouldShowStarPrompt({
      stdoutIsTTY: false,
      env: {},
      state: readyState(8),
    })).toBe(false);
  });

  it('stays quiet when CI is set', () => {
    for (const CI of ['true', '1', 'false']) {
      expect(shouldShowStarPrompt({
        stdoutIsTTY: true,
        env: { CI },
        state: readyState(),
      })).toBe(false);
    }
  });

  it('does not treat an empty CI value as set', () => {
    expect(shouldShowStarPrompt({
      stdoutIsTTY: true,
      env: { CI: '   ' },
      state: readyState(),
    })).toBe(true);
  });

  it('stays quiet when XOPC_NO_STAR_PROMPT=1', () => {
    expect(shouldShowStarPrompt({
      stdoutIsTTY: true,
      env: { XOPC_NO_STAR_PROMPT: '1' },
      state: readyState(),
    })).toBe(false);
  });

  it('ignores other values of the disable switch', () => {
    for (const XOPC_NO_STAR_PROMPT of ['0', 'true', '']) {
      expect(shouldShowStarPrompt({
        stdoutIsTTY: true,
        env: { XOPC_NO_STAR_PROMPT },
        state: readyState(),
      })).toBe(true);
    }
  });

  it('requires at least three completed turns', () => {
    expect(shouldShowStarPrompt({ stdoutIsTTY: true, env: {}, state: readyState(0) })).toBe(false);
    expect(shouldShowStarPrompt({ stdoutIsTTY: true, env: {}, state: readyState(2) })).toBe(false);
    expect(shouldShowStarPrompt({ stdoutIsTTY: true, env: {}, state: readyState(3) })).toBe(true);
    expect(shouldShowStarPrompt({ stdoutIsTTY: true, env: {}, state: readyState(4) })).toBe(true);
  });

  it('stays quiet after the hint has been shown', () => {
    expect(shouldShowStarPrompt({
      stdoutIsTTY: true,
      env: {},
      state: { completedTurns: 5, shownAt: SHOWN_AT },
    })).toBe(false);
  });

  it('keeps the copy soft and points at the repo', () => {
    const text = formatStarPrompt();
    expect(text).toContain('⭐ Enjoying xopc? A GitHub star helps others find it: https://github.com/xopcai/xopc');
    expect(text).toContain('XOPC_NO_STAR_PROMPT=1');
    expect(text).not.toMatch(/please star/i);
  });
});

describe('star prompt state file', () => {
  let stateDir: string;
  let env: NodeJS.ProcessEnv;

  afterEach(() => {
    if (stateDir) rmSync(stateDir, { recursive: true, force: true });
  });

  function useStateDir(): NodeJS.ProcessEnv {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-star-prompt-'));
    env = { XOPC_STATE_DIR: stateDir };
    return env;
  }

  function output(isTTY = true) {
    let written = '';
    return {
      isTTY,
      write(chunk: string) {
        written += chunk;
      },
      text: () => written,
    };
  }

  it('resolves the state file under the state directory', () => {
    expect(resolveStarPromptPath({ XOPC_STATE_DIR: '/tmp/xopc-state' })).toBe('/tmp/xopc-state/star-prompt.json');
  });

  it('starts at zero when the file is missing', () => {
    const testEnv = useStateDir();
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 0 });
  });

  it('persists completed turns across reads', () => {
    const testEnv = useStateDir();
    expect(recordCompletedConversationTurn(testEnv)).toBe(1);
    expect(recordCompletedConversationTurn(testEnv)).toBe(2);
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 2 });

    const onDisk = JSON.parse(readFileSync(resolveStarPromptPath(testEnv), 'utf8')) as StarPromptState;
    expect(onDisk).toEqual({ completedTurns: 2 });
    expect(onDisk.shownAt).toBeUndefined();
    expect(statSync(resolveStarPromptPath(testEnv)).mode & 0o777).toBe(0o600);
  });

  it('prints once, records shownAt, and stays quiet afterwards', () => {
    const testEnv = useStateDir();
    recordCompletedConversationTurn(testEnv);
    recordCompletedConversationTurn(testEnv);
    const stdout = output();
    expect(maybePrintStarPrompt({ env: testEnv, stdout, now: new Date(SHOWN_AT) })).toBe(false);
    expect(stdout.text()).toBe('');
    expect(readStarPromptState(testEnv).shownAt).toBeUndefined();

    recordCompletedConversationTurn(testEnv);
    expect(maybePrintStarPrompt({ env: testEnv, stdout, now: new Date(SHOWN_AT) })).toBe(true);
    expect(stdout.text()).toBe(`\n${formatStarPrompt()}\n`);
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 3, shownAt: SHOWN_AT });

    const again = output();
    recordCompletedConversationTurn(testEnv);
    expect(maybePrintStarPrompt({ env: testEnv, stdout: again, now: new Date('2026-12-16T00:00:00.000Z') })).toBe(false);
    expect(again.text()).toBe('');
    expect(readStarPromptState(testEnv).shownAt).toBe(SHOWN_AT);
    expect(readStarPromptState(testEnv).completedTurns).toBe(3);
  });

  it('does not record shownAt when stdout is not a TTY, CI is set, or the hint is disabled', () => {
    const testEnv = useStateDir();
    for (let i = 0; i < 3; i += 1) recordCompletedConversationTurn(testEnv);

    const notTty = output(false);
    expect(maybePrintStarPrompt({ env: testEnv, stdout: notTty })).toBe(false);

    const ci = output();
    expect(maybePrintStarPrompt({ env: { ...testEnv, CI: 'true' }, stdout: ci })).toBe(false);

    const disabled = output();
    expect(maybePrintStarPrompt({
      env: { ...testEnv, XOPC_NO_STAR_PROMPT: '1' },
      stdout: disabled,
    })).toBe(false);

    expect(notTty.text()).toBe('');
    expect(ci.text()).toBe('');
    expect(disabled.text()).toBe('');
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 3 });
  });

  it('can show again after the state file is removed once three turns are counted', () => {
    const testEnv = useStateDir();
    for (let i = 0; i < 3; i += 1) recordCompletedConversationTurn(testEnv);
    const first = output();
    expect(maybePrintStarPrompt({ env: testEnv, stdout: first, now: new Date(SHOWN_AT) })).toBe(true);

    rmSync(resolveStarPromptPath(testEnv));
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 0 });
    const hidden = output();
    expect(maybePrintStarPrompt({ env: testEnv, stdout: hidden })).toBe(false);

    for (let i = 0; i < 3; i += 1) recordCompletedConversationTurn(testEnv);
    const second = output();
    expect(maybePrintStarPrompt({ env: testEnv, stdout: second, now: new Date(SHOWN_AT) })).toBe(true);
    expect(second.text()).toContain('https://github.com/xopcai/xopc');
  });

  it('shows again when only shownAt is removed and the turn count remains', () => {
    const testEnv = useStateDir();
    writeFileSync(
      resolveStarPromptPath(testEnv),
      `${JSON.stringify({ completedTurns: 3 }, null, 2)}\n`,
    );
    const stdout = output();
    expect(maybePrintStarPrompt({ env: testEnv, stdout, now: new Date(SHOWN_AT) })).toBe(true);
    expect(readStarPromptState(testEnv).shownAt).toBe(SHOWN_AT);
  });

  it('treats corrupt JSON as a fresh counter', () => {
    const testEnv = useStateDir();
    writeFileSync(resolveStarPromptPath(testEnv), '{not json');
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 0 });
    expect(recordCompletedConversationTurn(testEnv)).toBe(1);
    expect(readStarPromptState(testEnv)).toEqual({ completedTurns: 1 });
  });

  it('does not replace an unreadable state path', () => {
    const testEnv = useStateDir();
    mkdirSync(resolveStarPromptPath(testEnv));
    expect(recordCompletedConversationTurn(testEnv)).toBe(0);
    expect(statSync(resolveStarPromptPath(testEnv)).isDirectory()).toBe(true);
    const stdout = output();
    expect(maybePrintStarPrompt({ env: testEnv, stdout })).toBe(false);
    expect(stdout.text()).toBe('');
    expect(statSync(resolveStarPromptPath(testEnv)).isDirectory()).toBe(true);
  });
});
