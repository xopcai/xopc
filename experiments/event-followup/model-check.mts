import assert from 'node:assert/strict';
import { instructions, validate } from '../../src/event-center/decision.js';

// Opt-in only. The request body is fully synthetic, never read from a conversation or source.
const token = process.env.DEEPSEEK_API_KEY;
if (!token || process.env.XOPC_EVENT_MODEL_TEST !== '1')
  throw new Error('Set XOPC_EVENT_MODEL_TEST=1 and configure the evaluation provider');
const previous = { eventId: 'R9', decision: 'execute', receiptId: 'result-1' };
for (const followup of [false, true]) {
  const content = JSON.stringify({
    purpose: 'Review code when requirements change. Avoid repeating a completed review.',
    notification: 'on_change',
    resource: 'fixture:81:418',
    events: [
      {
        eventId: 'M2',
        source: 'mail',
        payload: {
          text: followup
            ? 'R9. Please also inspect concurrency in the queue.'
            : 'R9. Exact copy of previously delivered notification. No new requests.',
        },
      },
    ],
    history: [previous],
    pullRequest: {
      snapshot: { head: 'H', base: 'B', open: true, threads: [] },
      previous: {
        head: 'H',
        base: 'B',
        scope: 'general',
        result: { coverage: 'complete', summary: 'R9 fully reviewed, draft delivered.' },
      },
      mayRequestReview: true,
    },
  });
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-v4-flash',
      thinking: { type: 'disabled' },
      temperature: 0,
      max_tokens: 450,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content },
      ],
    }),
  });
  if (!response.ok) throw new Error('Provider status ' + response.status);
  const body = await response.json();
  const raw = body.choices[0].message.content;
  const decision = JSON.parse(raw);
  console.log(
    followup ? 'New scope' : 'Duplicate',
    decision.presentation?.kind ?? (decision.review ? 'request_review' : 'other'),
    body.usage?.total_tokens,
  );
  if (followup) assert(decision.review?.scope && decision.review.scope !== 'general');
  else assert.equal(validate(raw, ['M2'], [previous], 'on_change').presentation.kind, 'silent');
}
