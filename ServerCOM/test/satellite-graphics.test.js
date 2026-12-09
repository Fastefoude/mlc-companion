const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocketServer } = require('ws');

const { parseSatLine } = require('../src/satellite/protocol');
const {
  buildAddDeviceCommand,
  createKeyStateFromArgs,
  createSatelliteClient,
  appendSatelliteChunk,
  redactSatelliteLine,
} = require('../src/satellite/satelliteClient');

test('Satellite borne le buffer sans newline et masque les bitmaps dans les logs', () => {
  assert.throws(
    () => appendSatelliteChunk('a'.repeat(1024), 'b', 1024),
    /buffer Satellite dépasse 1024 octets/
  );
  assert.deepEqual(appendSatelliteChunk('PING ', 'client\nPONG', 1024), {
    lines: ['PING client'],
    rest: 'PONG',
  });
  const redacted = redactSatelliteLine(
    'KEY-STATE KEY=3 BITMAP="data:image/webp;base64,UklGRg==" COLOR=#fff'
  );
  assert.equal(redacted, 'KEY-STATE KEY=3 BITMAP="[redacted]" COLOR=#fff');
  assert.doesNotMatch(redacted, /UklGRg/);
});

test('Satellite parser preserves quoted fields, positional status, and WebP payload', () => {
  assert.deepEqual(
    parseSatLine('ADD-DEVICE OK DEVICEID="panel:internal COM"'),
    {
      cmd: 'ADD-DEVICE',
      status: 'OK',
      args: { DEVICEID: 'panel:internal COM' },
    }
  );

  assert.deepEqual(parseSatLine('PONG client'), {
    cmd: 'PONG',
    status: undefined,
    args: {},
    payload: 'client',
  });

  const parsed = parseSatLine(
    'KEY-STATE DEVICEID="panel:internalCOM" KEY=3 PRESSED=false BITMAP="data:image/webp;base64,UklGRi A="'
  );
  assert.equal(parsed.cmd, 'KEY-STATE');
  assert.equal(parsed.status, undefined);
  assert.equal(parsed.args.KEY, '3');
  assert.equal(parsed.args.BITMAP, 'data:image/webp;base64,UklGRi A=');
});

test('ADD-DEVICE requests WebP only when a Companion viewport is enabled', () => {
  const base = {
    deviceId: 'panel:internalCOM',
    keysTotal: 32,
    keysPerRow: 8,
  };

  const localOnly = buildAddDeviceCommand({ ...base, graphicsEnabled: false });
  assert.match(localOnly, /COLORS=hex TEXT=true\n$/);
  assert.doesNotMatch(localOnly, /BITMAPS=/);
  assert.doesNotMatch(localOnly, /BITMAP_FORMAT=/);

  const graphics = buildAddDeviceCommand({ ...base, graphicsEnabled: true });
  assert.match(graphics, /BITMAPS=150/);
  assert.match(graphics, /BITMAP_FORMAT="webp"/);
  assert.match(graphics, /\n$/);
});

test('key-state exposes a bitmap only for explicitly enabled satKeys', () => {
  const args = {
    KEY: '3',
    COLOR: '#112233',
    TEXTCOLOR: '#ffffff',
    TEXT: 'SGVsbG8=',
    PRESSED: 'false',
    BITMAP: 'data:image/webp;base64,UklGRg==',
  };

  const enabled = createKeyStateFromArgs(args, new Set([3]));
  assert.equal(enabled.keyIndex, 3);
  assert.equal(enabled.bitmapDataUrl, args.BITMAP);
  assert.equal(enabled.bitmapFormat, 'webp');
  assert.equal(enabled.bitmapFresh, true);

  const disabled = createKeyStateFromArgs(args, new Set([4]));
  assert.equal(disabled.bitmapDataUrl, null);
  assert.equal(disabled.bitmapFormat, null);
  assert.equal(disabled.bitmapFresh, false);
});

async function waitFor(predicate, timeoutMs = 1000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('project reload re-registers the Satellite device with current graphics options', async (t) => {
  const received = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));

  server.on('connection', (socket) => {
    socket.on('message', (data) => received.push(data.toString()));
  });

  const state = {
    project: {
      pages: [{ id: 'page_1', elements: [{ id: 'b1', type: 'button', satKey: 1 }] }],
    },
    keysTotal: 4,
    lastKeyStates: new Map(),
    satelliteStatus: { connected: false },
    lastSyncColor: null,
    lastSyncPageId: null,
  };
  const address = server.address();
  const client = createSatelliteClient({
    satelliteUrl: `ws://127.0.0.1:${address.port}`,
    deviceId: 'panel:test',
    debug: false,
    state,
    getSurfaceConfig: () => ({ cols: 2, rows: 2 }),
    getAllPages: (project) => project.pages,
  });

  t.after(async () => {
    client.stop?.();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  });

  client.connect();
  await waitFor(() => received.some((line) => line.startsWith('ADD-DEVICE')));
  assert.doesNotMatch(received.find((line) => line.startsWith('ADD-DEVICE')), /BITMAPS=/);

  state.project.pages[0].elements[0].companionViewport = { enabled: true };
  state.lastKeyStates.set(99, { keyIndex: 99, bitmapDataUrl: 'stale' });
  client.refreshDevice();
  assert.equal(state.lastKeyStates.size, 0);

  await waitFor(() => received.filter((line) => line.startsWith('ADD-DEVICE')).length === 2);
  assert.match(received.at(-1), /BITMAPS=150/);
  assert.ok(received.some((line) => line.startsWith('REMOVE-DEVICE')));
});
