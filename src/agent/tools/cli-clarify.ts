import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { normalizeClarificationSubmission } from '@xopcai/gateway-contract';
import type { GatewayClarifyRequestFn } from './clarify-tool.js';

export function createCliReadlineClarifyRequestFn(): GatewayClarifyRequestFn {
  return async (_context, request) => {
    const rl = readline.createInterface({ input, output });
    try {
      if (request.kind === 'approval') {
        output.write(`\n${request.question}\n${JSON.stringify(request.approval)}\n`);
        const decision = (await rl.question('Type approve or deny: ')).trim();
        return { status: 'answered', answer: normalizeClarificationSubmission(request, { decision }).answer };
      }
      if (request.schemaVersion === 2 && request.questions?.length) {
        const answers: Array<{ questionId: string; choiceId?: string; choiceIds?: string[]; text?: string }> = [];
        for (const q of request.questions) {
          output.write(`\n[${q.header}] ${q.question}\n`);
          if (q.type === 'text') {
            const raw = (await rl.question('Your answer: ')).trim();
            answers.push({ questionId: q.id, text: raw });
            continue;
          }
          const recommended = q.type === 'single_choice'
            ? new Set(q.recommendedChoiceId ? [q.recommendedChoiceId] : [])
            : new Set(q.recommendedChoiceIds ?? []);
          q.choices.forEach((choice, index) => output.write(
            `  ${index + 1}) ${choice.label}${choice.description ? ` — ${choice.description}` : ''}${recommended.has(choice.id) ? ' (recommended)' : ''}\n`,
          ));
          const raw = (await rl.question('Choice number(s) or your answer: ')).trim();
          if (q.type === 'multi_choice' && /^\d+(?:\s*,\s*\d+)*$/.test(raw)) {
            const choiceIds = raw.split(',').map(s => q.choices[Number(s.trim()) - 1]?.id).filter((id): id is string => Boolean(id));
            answers.push(choiceIds.length ? { questionId: q.id, choiceIds } : { questionId: q.id, text: raw });
          } else if (q.type === 'single_choice' && /^\d+$/.test(raw)) {
            const choice = q.choices[Number(raw) - 1];
            answers.push(choice ? { questionId: q.id, choiceId: choice.id } : { questionId: q.id, text: raw });
          } else {
            answers.push({ questionId: q.id, text: raw });
          }
        }
        return { status: 'answered', answer: normalizeClarificationSubmission(request, { schemaVersion: 2, answers }).answer };
      }
      throw new Error('Clarification requires questions[] (schemaVersion 2)');
    } finally { rl.close(); }
  };
}
