const test = require('node:test');
const assert = require('node:assert/strict');

const { buildSatelliteStatusMessage, buildStateMessage, canSendWithoutBackpressure, sendJsonIfWritable } = require('../src/ws/clientHub');

test('internal state message carries the versioned WebP viewport contract', () => {
  assert.deepEqual(
    buildStateMessage('panel:internalCOM', {
      keyIndex: 3,
      color: '#112233',
      textColor: '#ffffff',
      textBase64: 'SGVsbG8=',
      pressed: false,
      bitmapDataUrl: 'data:image/webp;base64,UklGRg==',
      bitmapFormat: 'webp',
      bitmapFresh: true,
    }),
    {
      type: 'state',
      version: 1,
      deviceId: 'panel:internalCOM',
      key: 3,
      color: '#112233',
      textColor: '#ffffff',
      textBase64: 'SGVsbG8=',
      pressed: false,
      bitmapDataUrl: 'data:image/webp;base64,UklGRg==',
      bitmapFormat: 'webp',
      bitmapFresh: true,
    }
  );
});

test('historical state message remains bitmap-free', () => {
  const message = buildStateMessage('panel:internalCOM', {
    keyIndex: 1,
    color: '#334455',
    textColor: null,
    textBase64: null,
    pressed: false,
    bitmapDataUrl: null,
    bitmapFormat: null,
    bitmapFresh: false,
  });

  assert.equal(message.bitmapDataUrl, null);
  assert.equal(message.bitmapFresh, false);
  assert.equal(message.color, '#334455');
});

test('Satellite status replay tells a new kiosk whether graphics can synchronize', () => {
  assert.deepEqual(
    buildSatelliteStatusMessage({
      connected: true,
      lastError: null,
      lastChange: 123,
    }),
    {
      type: 'sat-status',
      connected: true,
      lastError: null,
      lastChange: 123,
    }
  );
});

test('broadcast skips clients whose outgoing buffer exceeds 1 MiB', () => {
  assert.equal(canSendWithoutBackpressure({ bufferedAmount: 1024 * 1024 }), true);
  assert.equal(canSendWithoutBackpressure({ bufferedAmount: 1024 * 1024 + 1 }), false);
});

test('le helper de rejeu refuse aussi un client en backpressure', () => {
  let sent = false;
  const ws = {
    readyState: 1,
    bufferedAmount: 1024 * 1024 + 1,
    send: () => { sent = true; },
  };
  assert.equal(sendJsonIfWritable(ws, { type: 'state' }), false);
  assert.equal(sent, false);
});
