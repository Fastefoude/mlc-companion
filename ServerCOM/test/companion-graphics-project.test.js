const test = require('node:test');
const assert = require('node:assert/strict');

const {
  getCompanionViewportKeys,
  isCompanionViewportEnabled,
} = require('../src/project/projectUtils');
const { validateProject } = require('../src/project/validateProject');

function projectWith(...elements) {
  return {
    meta: { name: 'test', version: 1 },
    surface: { cols: 2, rows: 2 },
    pages: [{ id: 'page_1', elements }],
  };
}

test('historical buttons remain valid and do not enable Companion graphics', () => {
  const button = { id: 'legacy', type: 'button', satKey: 1 };
  const project = projectWith(button);

  assert.doesNotThrow(() => validateProject(project));
  assert.equal(isCompanionViewportEnabled(button), false);
  assert.deepEqual([...getCompanionViewportKeys(project)], []);
  assert.equal(Object.hasOwn(button, 'companionViewport'), false);
});

test('enabled Companion viewports are selected by their existing satKey', () => {
  const project = projectWith(
    {
      id: 'live',
      type: 'button',
      satKey: 3,
      companionViewport: { enabled: true },
    },
    {
      id: 'local',
      type: 'button',
      satKey: 4,
      companionViewport: { enabled: false },
    }
  );

  assert.doesNotThrow(() => validateProject(project));
  assert.deepEqual([...getCompanionViewportKeys(project)], [3]);
});

test('invalid Companion viewport blocks project validation', () => {
  assert.throws(
    () =>
      validateProject(
        projectWith({
          id: 'bad-object',
          type: 'button',
          satKey: 1,
          companionViewport: true,
        })
      ),
    /companionViewport doit être un objet/i
  );

  assert.throws(
    () =>
      validateProject(
        projectWith({
          id: 'bad-enabled',
          type: 'button',
          satKey: 1,
          companionViewport: { enabled: 'yes' },
        })
      ),
    /companionViewport\.enabled doit être un booléen/i
  );
});
