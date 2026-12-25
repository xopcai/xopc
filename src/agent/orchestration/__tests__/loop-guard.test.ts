import { describe, expect, it } from 'vitest';
import { detectToolLoops, type RecentToolCall } from '../loop-guard.js';

const call = (revision = 'a', resultPreview = 'same'): RecentToolCall => ({ name: 'exec_command', params: { cmd: 'pnpm test' }, revision, resultPreview });
describe('loop guard', () => {
  it('warns about repeated failures at streak >= 4 without busting cache on 2-3 retries', () => {
    expect(detectToolLoops([call(), call(), call()]).injection).toBeNull();
    expect(detectToolLoops([call(), call(), call(), call()]).injection).toContain('4 identical');
  });
  it('does not carry an old stalled group across progress', () => {
    expect(detectToolLoops([call(), call(), call('b')]).injection).toBeNull();
    expect(detectToolLoops([call(), call(), call('a', 'different')]).injection).toBeNull();
  });
  it('compares complete arguments and output instead of a shared prefix', () => {
    expect(detectToolLoops([call('a', 'x'.repeat(500) + 'a'), call('a', 'x'.repeat(500) + 'b')]).injection).toBeNull();
  });
  it('ignores receipt paths and timing but preserves substantive output', () => {
    expect(detectToolLoops([
      call('a', 'pass\nℹ duration_ms 12.5\nLog: /tmp/one.log'),
      call('a', 'pass\nℹ duration_ms 31.7\nLog: /tmp/two.log'),
      call('a', 'pass\nℹ duration_ms 41.0\nLog: /tmp/three.log'),
      call('a', 'pass\nℹ duration_ms 52.1\nLog: /tmp/four.log'),
    ]).injection).toContain('4 identical');
    expect(detectToolLoops([call('a', 'pass\nLog: /tmp/one.log'), call('a', 'fail\nLog: /tmp/two.log')]).injection).toBeNull();
  });
  it('detects a stalled two-call cycle without treating an edit as a duplicate', () => {
    expect(detectToolLoops([call('a'), {name:'review_workspace',params:{},revision:'a'},
      call('a'), {name:'review_workspace',params:{},revision:'a'}]).injection).toContain('repeated cycle');
    expect(detectToolLoops([call('a'), call('b')]).injection).toBeNull();
  });
  it('warns about a repeated three-call cycle', () => {
    const res = detectToolLoops([call('a'), call('b'), call('c'), call('a'), call('b'), call('c')]);
    expect(res.injection).toContain('repeated cycle');
    expect(res.stalledStreak).toBe(6);
    expect(res.escalateToClosing).toBe(true);
  });
  it('signals escalation to closing after 6 identical calls or 3x two-call cycles', () => {
    const identical = detectToolLoops([call(), call(), call(), call(), call(), call()]);
    expect(identical.stalledStreak).toBe(6);
    expect(identical.escalateToClosing).toBe(true);
    expect(identical.injection).toContain('Sustained tool loop detected');

    const cycle2 = detectToolLoops([call('a'), call('b'), call('a'), call('b'), call('a'), call('b')]);
    expect(cycle2.alternating).toBe(true);
    expect(cycle2.stalledStreak).toBe(6);
    expect(cycle2.escalateToClosing).toBe(true);

    const shortWarn = detectToolLoops([call(), call(), call(), call()]);
    expect(shortWarn.stalledStreak).toBe(4);
    expect(shortWarn.escalateToClosing).toBe(false);
  });
});
