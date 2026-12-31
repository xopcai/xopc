import { describe, expect, it } from 'vitest';

import { isExplicitFollowUp, parseLocalCheckTime, requestedCheckTime } from '../proactivity/follow-up-request.js';

const request = '我们继续讨论 personal agent 的主动联系方案。明天下午再检查一下，如果有值得补充的建议，主动在这里告诉我。';

describe('Personal follow-up requests', () => {
  const received = Date.parse('2026-12-31T08:11:47.321+08:00');
  const envelope = '[2026-12-31 08:11 GMT+8] ';
  it('ignores the gateway timestamp without discarding a user-specified time', () => {
    const parse = (body: string) => requestedCheckTime(envelope + body, received, 'Asia/Shanghai');
    expect(parse('如果还没处理就提醒我')).toBeUndefined();
    expect(parse('今天 08:14 如果还没处理就提醒我')).toBe(Date.parse('2026-12-31T08:14:00+08:00'));
    expect(parse('2027-01-02 10:30 提醒我')).toBe(Date.parse('2027-01-02T10:30:00+08:00'));
  });
  it.each([
    ['这个待确认事项如果 5 分钟后我还没处理，提醒我一下。', 5],
    ['2分钟之后提醒我', 2],
    ['1 小时后提醒我', 60],
    ['1 个小时 15 分钟以后提醒我', 75],
    ['半小时后提醒我', 30],
  ] as const)('measures %s from receipt, preserving seconds and milliseconds', (body, minutes) => {
    expect(requestedCheckTime(envelope + body, received, 'Asia/Shanghai')).toBe(received + minutes * 60_000);
  });
  it.each(['5 分钟前', '每隔 5 分钟', '1.5小时后', '-5分钟后'])('does not infer a delay from %s', text => {
    expect(requestedCheckTime(text, received, 'Asia/Shanghai')).toBeUndefined();
  });
  it('recognizes a conditional request for useful proactive follow-up', () => {
    expect(isExplicitFollowUp(request)).toBe(true);
    expect(isExplicitFollowUp('Check back tomorrow and tell me if there is something useful.')).toBe(true);
  });
  it.each(['不要提醒我', '不用跟进这个话题', '别主动告诉我', '如果用户要求你明天跟进，你会怎么做？', 'Do not follow up tomorrow', '我们讨论一下主动联系方案'])('does not authorize %s', text => {
    expect(isExplicitFollowUp(text)).toBe(false);
  });
  it('uses the user timezone for tomorrow afternoon', () => {
    const observedAt = Date.parse('2026-10-09T19:38:00+08:00');
    expect(requestedCheckTime(request, observedAt, 'Asia/Shanghai')).toBe(Date.parse('2026-10-10T15:00:00+08:00'));
    expect(requestedCheckTime('明天下午3点半再检查', observedAt, 'Asia/Shanghai')).toBe(Date.parse('2026-10-10T15:30:00+08:00'));
  });
  it('uses calendar days across daylight saving changes', () => {
    expect(requestedCheckTime('1 天后提醒我', Date.parse('2026-10-31T19:38:00-04:00'), 'America/New_York'))
      .toBe(Date.parse('2026-11-01T19:38:00-05:00'));
    expect(requestedCheckTime(request, Date.parse('2026-10-31T19:38:00-04:00'), 'America/New_York'))
      .toBe(Date.parse('2026-11-01T15:00:00-05:00'));
  });
  it('parses local dates without model epoch arithmetic and rejects nonexistent times', () => {
    expect(parseLocalCheckTime('2026-10-10T15:00', 'Asia/Shanghai')).toBe(Date.parse('2026-10-10T15:00:00+08:00'));
    expect(() => parseLocalCheckTime('2026-03-08T02:30', 'America/New_York')).toThrow('Invalid local');
    expect(() => parseLocalCheckTime('2026-10-10T15:00Z', 'Asia/Shanghai')).toThrow('nextCheckLocal');
    expect(() => parseLocalCheckTime('2026-02-30T15:00', 'Asia/Shanghai')).toThrow('Invalid local');
  });
});
