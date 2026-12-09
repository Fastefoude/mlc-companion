const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createGraphicsState,
  reduceGraphicsState,
} = require('../public/companionGraphics');

test('graphics viewport waits for a fresh bitmap before becoming interactive', () => {
  let state = createGraphicsState();
  state = reduceGraphicsState(state, { type: 'connected' });

  assert.equal(state.showBitmap, false);
  assert.equal(state.interactive, false);
  assert.equal(state.showFallback, true);

  state = reduceGraphicsState(state, {
    type: 'bitmap',
    dataUrl: 'data:image/webp;base64,UklGRg==',
  });
  assert.equal(state.showBitmap, true);
  assert.equal(state.interactive, true);
  assert.equal(state.showFallback, false);
});

test('graphics viewport keeps the last bitmap for five seconds but disables interaction immediately', () => {
  let state = reduceGraphicsState(createGraphicsState(), { type: 'connected' });
  state = reduceGraphicsState(state, {
    type: 'bitmap',
    dataUrl: 'data:image/webp;base64,UklGRg==',
  });
  state = reduceGraphicsState(state, { type: 'disconnected' });

  assert.equal(state.showBitmap, true);
  assert.equal(state.interactive, false);
  assert.equal(state.stale, true);

  state = reduceGraphicsState(state, { type: 'fallback-timeout' });
  assert.equal(state.showBitmap, false);
  assert.equal(state.showFallback, true);

  state = reduceGraphicsState(state, { type: 'connected' });
  assert.equal(state.interactive, false);
  assert.equal(state.showFallback, true);

  state = reduceGraphicsState(state, {
    type: 'bitmap',
    dataUrl: 'data:image/webp;base64,V0VCUA==',
  });
  assert.equal(state.showBitmap, true);
  assert.equal(state.interactive, true);
  assert.equal(state.stale, false);
});
