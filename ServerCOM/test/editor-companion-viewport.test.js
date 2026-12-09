const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

async function loadHelpers() {
  const file = path.join(
    __dirname,
    '..',
    'tools',
    'editor',
    'src',
    'companionViewport.js'
  );
  return import(pathToFileURL(file));
}

test('editor enables and disables the optional Companion viewport without migrating legacy buttons', async () => {
  const {
    isCompanionViewportEnabled,
    setCompanionViewportEnabled,
  } = await loadHelpers();
  const button = { id: 'legacy', type: 'button', satKey: 1 };

  assert.equal(isCompanionViewportEnabled(button), false);
  setCompanionViewportEnabled(button, true);
  assert.deepEqual(button.companionViewport, { enabled: true });
  assert.equal(isCompanionViewportEnabled(button), true);

  setCompanionViewportEnabled(button, false);
  assert.equal(Object.hasOwn(button, 'companionViewport'), false);
});

test('editor normalization persists only an enabled viewport', async () => {
  const { normalizeCompanionViewport } = await loadHelpers();

  assert.equal(normalizeCompanionViewport({}), undefined);
  assert.equal(
    normalizeCompanionViewport({ companionViewport: { enabled: false } }),
    undefined
  );
  assert.deepEqual(
    normalizeCompanionViewport({ companionViewport: { enabled: true } }),
    { enabled: true }
  );
});
