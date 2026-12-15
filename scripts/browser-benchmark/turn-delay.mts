import assert from 'node:assert/strict';
import { createSocket, type Socket } from 'node:dgram';
import { once } from 'node:events';

// Loopback-only test shim in front of a local UDP TURN service. Never inspect or store payloads.
// Both peers traverse the shim, so each round trip crosses four delayed legs.
const upstreamPort = Number(process.argv[2]);
assert(Number.isInteger(upstreamPort) && upstreamPort >= 1024 && upstreamPort <= 65535, 'Expected local TURN UDP port');
const clients = new Map<string, Socket>();
const listener = createSocket('udp4');
let packets = 0;
let dropped = 0;
let pending = 0;
let stopped = false;

function forward(send: () => void) {
  if (++packets % 50 === 0 || pending >= 2048) {
    dropped++;
    return;
  }
  pending++;
  setTimeout(() => {
    pending--;
    if (!stopped) send();
  }, 25);
}

listener.on('message', (data, peer) => {
  const key = `${peer.address}:${peer.port}`;
  if (!clients.has(key)) {
    if (clients.size >= 32) return;
    const socket = createSocket('udp4');
    clients.set(key, socket);
    socket.on('message', reply => forward(() => listener.send(reply, peer.port, peer.address)));
    socket.connect(upstreamPort, '127.0.0.1');
  }
  const client = clients.get(key)!;
  forward(() => client.send(data));
});
listener.bind(0, '127.0.0.1');
await once(listener, 'listening');
console.log(`turn:127.0.0.1:${listener.address().port}?transport=udp`);

function close() {
  if (stopped) return;
  stopped = true;
  listener.close();
  for (const client of clients.values()) client.close();
  console.log(JSON.stringify({ packets, dropped, clients: clients.size }));
}
process.once('SIGTERM', close);
process.once('SIGINT', close);
