import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import { join } from 'node:path';

import { renderSlackPrivateView } from '../src/connectors/slack-private-view.js';

const [, , directory, port, connection] = process.argv;
const channel = {
  ca: readFileSync(join(directory, 'ca.pem')),
  cert: readFileSync(join(directory, 'client.pem')),
  key: readFileSync(join(directory, 'client.key')),
  port: Number(port), accessToken: 'grant', signal: AbortSignal.timeout(8000),
};
await assert.rejects(new Promise<void>((resolve, reject) => {
  get({
    hostname: '127.0.0.1', port: channel.port, ca: channel.ca, agent: false, signal: channel.signal,
    path: '/v1/private-views/' + connection + '/revision', headers: { Authorization: 'Bearer grant' },
  }, res => { res.resume(); resolve(); }).on('error', reject);
}), /certificate required|socket hang up|handshake failure|alert certificate/i);
const result = await renderSlackPrivateView(channel, connection, 'fixture', 1);
assert.equal(result.items.length, 1);
assert.equal(result.items[0].text, 'private fixture');
console.log('XOPC_PRIVATE_VIEW_OK');
