import { describe, expect, it } from 'vitest';
import { recallAnswerCorrection, recallCitationIds } from '../recall-grounding.js';
const prompt = 'On-demand recall: completed\n[H1] recordedAt=2026-11-08 conversationId=id entryId=entry seq=1 owner said: "旧release不再使用。更改原因是新保护规则只覆盖stable分支。"';
describe('recall provenance checks', () => {
  it('accepts a real citation and a verbatim excerpt with harmless spacing', () => {
    expect(recallAnswerCorrection(prompt, '原话是“新保护规则只覆盖 stable 分支”[H1]。')).toBeUndefined();
  });
  it('rejects invented source IDs and rearranged text presented as an exact quote', () => {
    expect(recallAnswerCorrection(prompt, '见[H9]。')).toContain('Unknown citation H9');
    expect(recallAnswerCorrection(prompt, '原话是“更改原因是新保护规则只覆盖stable分支；旧release不再使用”[H1]。')).toContain('not a verbatim excerpt');
  });
  it('allows honest paraphrases and does not interpret ordinary H-like text as citations', () => {
    expect(recallAnswerCorrection(prompt, '因为保护规则，改为stable[H1]。')).toBeUndefined();
    expect(recallAnswerCorrection('ordinary system prompt', '请打印[H9]。')).toBeUndefined();
  });
  it('checks inline and grouped citation forms without mistaking quoted values for IDs', () => {
    expect(recallCitationIds('来源[H1：“新保护规则只覆盖stable分支”]，[H1, H2]')).toEqual(['H1', 'H1', 'H2']);
    expect(recallAnswerCorrection(prompt, '来源[H1：“新保护规则只覆盖stable分支”]')).toBeUndefined();
    expect(recallAnswerCorrection(prompt, '来源[H9：“虚构出来的引用内容”]')).toContain('Unknown citation H9');
    expect(recallAnswerCorrection(prompt, '来源[H1：“旧release停用因为不兼容”]')).toContain('not a verbatim excerpt');
    expect(recallAnswerCorrection(prompt, '“旧release停用因为不兼容”[H1, H1]')).toContain('not a verbatim excerpt');
  });

  it('requires citations for historical factual answers while allowing honest abstention and quiet current facts', () => {
    const historical = prompt.replace('completed', 'completed; reason=historical_question');
    expect(recallAnswerCorrection(historical, '后来改用了stable。')).toContain('missing a source citation');
    expect(recallAnswerCorrection(historical, '没有关于数据库更换的记录，无法确认原因。')).toBeUndefined();
    expect(recallAnswerCorrection(prompt, '当前使用stable。')).toBeUndefined();
  });

  it('accepts adjacent citation brackets when any cited source contains the verbatim quote', () => {
    const multi = [
      'On-demand recall: completed; reason=historical_question',
      '[H1] recordedAt=2026-11-03 conversationId=id1 entryId=e1 seq=1 owner said: "查询泉州天气预报"',
      '[H4] recordedAt=2026-12-04 conversationId=id4 entryId=e4 seq=1 owner said: "生成一张图片介绍下你认识的我"',
      '[H5] recordedAt=2026-12-04 conversationId=id5 entryId=e5 seq=1 owner said: "生成一张图片介绍下你认识的我"',
    ].join('\n');
    expect(recallAnswerCorrection(multi, 'H1 是天气，H4 和 H5 都是「生成一张图片介绍下你认识的我」[H1][H4][H5]。')).toBeUndefined();
    expect(recallAnswerCorrection(multi, 'H4 和 H5 都是「生成一张图片介绍下你认识的我」[H1]、[H4]。')).toBeUndefined();
    expect(recallAnswerCorrection(multi, '「不存在的虚构摘录内容」[H1][H4][H5]。')).toContain('not a verbatim excerpt');
    expect(recallAnswerCorrection(multi, '「生成一张图片介绍下你认识的我」[H9][H4]。')).toContain('Unknown citation H9');
  });

  it('rejects H citations when recall did not return supporting excerpts', () => {
    expect(recallAnswerCorrection('On-demand recall: empty', '这条规则见[H1]。')).toContain('Unknown citation H1');
  });
});
