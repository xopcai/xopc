import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { prepareOsworldModelFrame } from '../osworld/model-frame.mjs';
import { compactOsworldHistory } from '../osworld/model-history.mjs';

describe('OSWorld JSONL bridge offline boundary', () => {
  it('shares repeated historical AX fields while retaining new and truncated screen evidence', () => {
    const common = {
      elements: [{ role: 'field', name: 'See "Preview", then Save', bounds: { x: 110, y: 80, width: 150, height: 22 } }],
      worksheetTabs: ['Quarterly Report', 'Operations Summary'],
    };
    const earlierDocument = { title: 'Source', notes: ['A distinct observation about the source workbook.'] };
    const current = JSON.stringify({ ...common, foregroundWindow: 'Destination' });
    const first = { action: 'click', afterStateDigest: 'first',
      after: JSON.stringify({ ...common, foregroundWindow: 'Source', foregroundDocument: earlierDocument }) };
    const second = { action: 'click', afterStateDigest: 'second',
      after: JSON.stringify({ ...common, foregroundWindow: 'Preview', foregroundDocument: earlierDocument }).slice(0, -1)
        + ',"status":"Export requ' };
    const duplicate = { ...second, afterStateDigest: 'third' };
    const [a, b, c, unchanged] = compactOsworldHistory([first, second, duplicate, { ...first, after: current }], current);
    expect(a.after).toContain('Same fields as current window context: elements, worksheetTabs.');
    expect(a.after).toContain(JSON.stringify(earlierDocument));
    expect(b.after).toContain('Same fields as history entry 1: foregroundDocument.');
    expect(b.after).toContain('"foregroundWindow":"Preview"');
    expect(b.after).toContain('"status":"Export requ');
    expect(c).toEqual({ ...b, afterStateDigest: 'third' });
    expect(unchanged.after).toBe(current);
    expect(b.after.length).toBeLessThan(second.after.length);
  });

  it('rejects malformed input before credential resolution without echoing input or a stack', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/osworld/model-bridge.mts'], {
      input: 'untrusted-private-input\n', encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, XOPC_LOG_CONSOLE: 'false', XOPC_LOG_FILE: 'false' },
    });
    expect(result.status, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({ ok: false, errorCode: 'OSWORLD_BRIDGE_FAILED', modelRequests: 0 });
    expect(result.stdout + result.stderr).not.toContain('untrusted-private-input');
    expect(result.stderr).toBe('');
  }, 70_000);

  it('bounds a detailed gridded frame and feedback together without changing pixel coordinates', async () => {
    const width = 1920;
    const height = 1080;
    const channels = 3;
    const source = Buffer.alloc(width * height * channels, 0xed);
    let seed = 123456789;
    // A large textured panel exercises the JPEG quality ladder with realistic screen dimensions.
    for (let row = 80; row < 950; row++) {
      const start = row * width * channels + 300;
      for (let index = start; index < start + 1620 * channels; index++) {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        seed ^= seed << 5;
        source[index] = seed & 255;
      }
    }
    const image = await sharp(source, { raw: { width, height, channels } }).png().toBuffer();
    const feedbackBytes = 32 * 1024;
    const uploadBudget = 512 * 1024;
    const input = { image, mimeType: 'image/png' as const, gridMode: 'auto', requireBudget: true };

    const frame = await prepareOsworldModelFrame(input);
    expect(frame.bytes.byteLength).toBeLessThanOrEqual(uploadBudget);

    const withFeedback = await prepareOsworldModelFrame({ ...input, feedbackBytes });
    expect(withFeedback.bytes.byteLength).toBeLessThanOrEqual(frame.bytes.byteLength);
    expect(withFeedback.bytes.byteLength + feedbackBytes).toBeLessThanOrEqual(uploadBudget);
    expect(withFeedback).toMatchObject({ gridStep: 200, mimeType: 'image/jpeg' });
    expect(await sharp(withFeedback.bytes).metadata()).toMatchObject({ width, height, format: 'jpeg' });
  }, 20_000);
});
