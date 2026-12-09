const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');

const root = path.join(__dirname, '..', '..');
const bitmap = `data:image/webp;base64,${fs
  .readFileSync(path.join(root, 'test', 'fixtures', 'companion-button.webp'))
  .toString('base64')}`;
const project = {
  meta: { name: 'Kiosk QA', version: 1 },
  surface: { cols: 1, rows: 1 },
  keyStateKey: 0,
  currentPageId: 'page_1',
  pages: [
    {
      id: 'page_1',
      name: 'Page 1',
      baseWidth: 300,
      baseHeight: 300,
      backgroundColor: '#20252b',
      elements: [
        {
          id: 'qa-button',
          type: 'button',
          label: 'Fallback local',
          satKey: 0,
          companionViewport: { enabled: true },
          x: 75,
          y: 75,
          width: 150,
          height: 150,
          style: {
            bgColor: '#444444',
            textColor: '#ffffff',
            radius: 16,
          },
        },
      ],
    },
  ],
};

const events = [];
const app = express();
app.use(express.static(path.join(root, 'public')));
app.get('/project.json', (_req, res) => res.json(project));
app.get('/qa-state', (_req, res) => res.json({ events }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(message) {
  const body = JSON.stringify(message);
  for (const socket of wss.clients) {
    if (socket.readyState === WebSocket.OPEN) socket.send(body);
  }
}

function sendFreshBitmap() {
  broadcast({
    type: 'state',
    version: 1,
    deviceId: 'panel:qa',
    key: 0,
    color: '#444444',
    textColor: '#ffffff',
    textBase64: Buffer.from('Fallback local').toString('base64'),
    pressed: false,
    bitmapDataUrl: bitmap,
    bitmapFormat: 'webp',
    bitmapFresh: true,
  });
}

app.post('/qa-disconnect', (_req, res) => {
  broadcast({ type: 'sat-status', connected: false });
  res.sendStatus(204);
});
app.post('/qa-reconnect', (_req, res) => {
  broadcast({ type: 'sat-status', connected: true });
  setTimeout(sendFreshBitmap, 50);
  res.sendStatus(204);
});

wss.on('connection', (socket) => {
  socket.send(JSON.stringify({ type: 'sat-status', connected: true }));
  setTimeout(sendFreshBitmap, 25);
  socket.on('message', (data) => events.push(JSON.parse(data.toString())));
});

server.listen(3000, '127.0.0.1', () => {
  console.log('KIOSK_QA_READY http://127.0.0.1:3000/kiosk.html');
});

function stop() {
  for (const socket of wss.clients) socket.terminate();
  wss.close(() => server.close(() => process.exit(0)));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
