import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

import { app, desktopCapturer, systemPreferences } from 'electron';
import { WebSocket, WebSocketServer } from 'ws';

import type { BrowserPreviewIce, BrowserPreviewSignal } from '@xopcai/realtime-protocol';

import { startComputerTakeoverMedia, type ComputerTakeoverMedia } from '../../electron/computer/takeover-media.js';
import { registerPrivateRendererScheme } from '../../electron/private-renderer-document.js';

registerPrivateRendererScheme();
if (process.env.XOPC_MEDIA_PROBE_SOFTWARE === '1') app.commandLine.appendSwitch('disable-accelerated-video-encode');
app.setPath('userData', process.env.XOPC_MEDIA_PROBE_DATA!);
app.on('window-all-closed', () => {});
process.once('SIGINT', () => app.quit());
process.once('SIGTERM', () => app.quit());

void app.whenReady().then(async () => {
  const mode = process.env.XOPC_MEDIA_PROBE_MODE === 'relay' ? 'relay' : 'all';
  const ice: BrowserPreviewIce = {
    iceTransportPolicy: mode,
    iceServers: mode === 'relay' ? [{
      urls: [process.env.XOPC_MEDIA_PROBE_TURN!],
      username: process.env.XOPC_MEDIA_PROBE_TURN_USER!, credential: process.env.XOPC_MEDIA_PROBE_TURN_PASSWORD!,
    }] : [],
  };
  const token = randomUUID();
  const fixtureTitle = `xopc Window Media Probe ${randomUUID()}`;
  const fixture = spawn(process.env.XOPC_MEDIA_PROBE_FIXTURE!, [fixtureTitle], { stdio: ['pipe', 'ignore', 'inherit'] });
  fixture.stdin.on('error', () => {});
  fixture.once('error', error => { console.error(error); app.exit(1); });
  fixture.once('exit', () => app.quit());
  app.once('before-quit', () => fixture.stdin.end());
  let source;
  for (let attempt = 0; attempt < 40 && !source; attempt++) {
    const candidates = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
    const matches = candidates.filter(candidate => candidate.name === fixtureTitle && /^window:\d+:0$/.test(candidate.id));
    if (matches.length === 1) source = matches[0];
    else await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!source) throw new Error(`Fixture source unavailable. Screen recording permission: ${systemPreferences.getMediaAccessStatus('screen')}`);
  const sourceId = source.id;
  const windowId = sourceId.split(':')[1];
  const viewerPage = await readFile(new URL('../preload/computer-takeover-viewer.html', import.meta.url));
  const server = createServer((request, response) => {
    if (request.url !== '/' || request.method !== 'GET') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(viewerPage);
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  let claimed = false;
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/signal/' + token || claimed) { socket.destroy(); return; }
    claimed = true;
    sockets.handleUpgrade(request, socket, head, ws => {
      console.log(JSON.stringify({ type: 'viewer_connected', mode }));
      const lifetime = new AbortController();
      let media: ComputerTakeoverMedia | undefined;
      let lastClick = 0;
      function send(payload: object): void {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
      }
      ws.once('close', () => { lifetime.abort(); media?.close(); });
      app.once('before-quit', () => { lifetime.abort(); media?.close(); ws.terminate(); });
      ws.on('message', bytes => {
        let message;
        try { message = JSON.parse(bytes.toString()); } catch { ws.close(1008); return; }
        if (message?.type === 'report' || message?.type === 'diagnostic') console.log(JSON.stringify({ type: message.type, mode, ...message.report }));
        if (message?.type === 'signal' && ['offer', 'candidate'].includes(message.signal?.type)) media?.signal(message.signal as BrowserPreviewSignal);
      });
      void startComputerTakeoverMedia({
        windowId, ice, signal: lifetime.signal,
        async validateTarget() {
          if (fixture.exitCode !== null) throw new Error('Fixture unavailable');
        },
        onSignal: signal => {
          if (signal.type === 'answer') console.log(JSON.stringify({ type: 'answer', video: signal.sdp.split('\r\n')
            .filter(line => line.startsWith('m=video') || /^a=rtpmap:\d+ (H264|VP8)/.test(line)) }));
          send({ type: 'signal', signal });
        },
        onConnection: open => {
          console.log(JSON.stringify({ type: 'data_channel', open }));
          if (!open) send({ type: 'closed' });
        },
        onFailure: code => { console.log(JSON.stringify({ type: 'failure', code })); send({ type: 'failure', code }); },
        onStats: rows => console.log(JSON.stringify({ type: 'sender_stats', rows })),
        onControl(text) {
          let command;
          try { command = JSON.parse(text); } catch { return; }
          if (command?.type === 'ping') { media?.sendControl('{"type":"pong"}'); return; }
          if (command?.type !== 'click' || !Number.isSafeInteger(command.seq) || command.seq <= lastClick || fixture.exitCode !== null) return;
          lastClick = command.seq;
          fixture.stdin.write('click\n');
          media?.sendControl(JSON.stringify({ type: 'ack', seq: command.seq }));
        },
      }).then(result => {
        media = result;
        console.log(JSON.stringify({ type: 'capture_started' }));
        send({ type: 'start', ice });
      }).catch(error => {
        const code = error instanceof Error ? error.message : String(error);
        console.error(JSON.stringify({ type: 'failure', code }));
        send({ type: 'failure', code });
      });
    });
  });
  server.listen(Number(process.env.XOPC_MEDIA_PROBE_PORT ?? 47383), '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address === 'object') console.log(JSON.stringify({ type: 'ready', port: address.port, token, mode,
      signedApp: process.execPath, screenPermission: systemPreferences.getMediaAccessStatus('screen') }));
  });
}).catch(error => {
  console.error(error);
  app.exit(1);
});
