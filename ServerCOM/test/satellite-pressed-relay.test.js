const test = require('node:test');
const assert = require('node:assert/strict');

const { parseSatLine } = require('../src/satellite/protocol');
const { createKeyStateFromArgs } = require('../src/satellite/satelliteClient');

test('KEY-STATE relays Satellite 0/1 PRESSED values as booleans', () => {
  const pressed = parseSatLine('KEY-STATE KEY=3 PRESSED=1');
  const released = parseSatLine('KEY-STATE KEY=3 PRESSED=0');

  assert.equal(createKeyStateFromArgs(pressed.args, new Set()).pressed, true);
  assert.equal(createKeyStateFromArgs(released.args, new Set()).pressed, false);
});

test('KEY-STATE preserves legacy true/false PRESSED compatibility', () => {
  const pressed = parseSatLine('KEY-STATE KEY=3 PRESSED=true');
  const released = parseSatLine('KEY-STATE KEY=3 PRESSED=false');

  assert.equal(createKeyStateFromArgs(pressed.args, new Set()).pressed, true);
  assert.equal(createKeyStateFromArgs(released.args, new Set()).pressed, false);
});
