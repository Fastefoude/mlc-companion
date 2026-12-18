const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const editorRoot = path.join(__dirname, '..', 'tools', 'editor');

async function loadLayout() {
  return import(pathToFileURL(path.join(editorRoot, 'src', 'layout.js')));
}

test('fraction shortcuts place each axis at every supported marker and preserve size, border, and opposite axis', async () => {
  const { placeElementCenterAtFraction } = await loadLayout();
  const expectedX = new Map([['1/4', 200], ['1/3', 300], ['1/2', 500], ['2/3', 700], ['3/4', 800]]);
  const expectedY = new Map([['1/4', 150], ['1/3', 217], ['1/2', 350], ['2/3', 483], ['3/4', 550]]);

  for (const [fraction, expected] of expectedX) {
    const [numerator, denominator] = fraction.split('/').map(Number);
    const element = { x: 17, y: 29, width: 200, height: 100, border: { width: 3, color: '#112233' } };
    assert.equal(placeElementCenterAtFraction(element, { baseWidth: 1200, baseHeight: 800 }, 'x', numerator, denominator), true, `X ${fraction}`);
    assert.equal(element.x, expected, `X ${fraction}`);
    assert.equal(element.y, 29, `X ${fraction} keeps Y`);
    assert.deepEqual({ width: element.width, height: element.height, border: element.border }, { width: 200, height: 100, border: { width: 3, color: '#112233' } });
  }

  for (const [fraction, expected] of expectedY) {
    const [numerator, denominator] = fraction.split('/').map(Number);
    const element = { x: 17, y: 29, width: 200, height: 100, border: { width: 3, color: '#112233' } };
    assert.equal(placeElementCenterAtFraction(element, { baseWidth: 1200, baseHeight: 800 }, 'y', numerator, denominator), true, `Y ${fraction}`);
    assert.equal(element.y, expected, `Y ${fraction}`);
    assert.equal(element.x, 17, `Y ${fraction} keeps X`);
    assert.deepEqual({ width: element.width, height: element.height, border: element.border }, { width: 200, height: 100, border: { width: 3, color: '#112233' } });
  }
});

test('fraction shortcut handler snapshots before mutation, marks project changed, renders, and can be undone', async () => {
  const { createFractionShortcutHandler } = await loadLayout();
  const element = { x: 10, y: 20, width: 200, height: 100 };
  let snapshot;
  let changed = 0;
  let rendered = 0;
  const handleShortcut = createFractionShortcutHandler({
    getSelectedElement: () => element,
    getCurrentPage: () => ({ baseWidth: 1200, baseHeight: 800 }),
    pushHistory: () => { snapshot = structuredClone(element); },
    markProjectChanged: () => { changed += 1; },
    renderAll: () => { rendered += 1; },
  });

  assert.equal(handleShortcut({ axis: 'x', fraction: '1/2' }), true);
  assert.equal(element.x, 500);
  assert.deepEqual(snapshot, { x: 10, y: 20, width: 200, height: 100 });
  assert.equal(changed, 1);
  assert.equal(rendered, 1);

  Object.assign(element, snapshot);
  assert.deepEqual(element, { x: 10, y: 20, width: 200, height: 100 });
});

test('inspector declares all ten buttons and wires them only to the S6 shortcut handler', () => {
  const index = fs.readFileSync(path.join(editorRoot, 'index.html'), 'utf8');
  const dom = fs.readFileSync(path.join(editorRoot, 'src', 'dom.js'), 'utf8');
  const main = fs.readFileSync(path.join(editorRoot, 'src', 'main.js'), 'utf8');
  const expected = ['x:1/4', 'x:1/3', 'x:1/2', 'x:2/3', 'x:3/4', 'y:1/4', 'y:1/3', 'y:1/2', 'y:2/3', 'y:3/4'];

  for (const marker of expected) {
    const [axis, fraction] = marker.split(':');
    assert.match(index, new RegExp(`data-fraction-axis="${axis}" data-fraction="${fraction.replace('/', '\\/')}"`), marker);
  }
  assert.match(dom, /fractionButtons: document\.querySelectorAll\("\[data-fraction-axis\]"\)/);
  assert.match(main, /import \{ createFractionShortcutHandler \} from "\.\/layout\.js"/);
  assert.match(main, /const fractionShortcut = createFractionShortcutHandler\(/);
  assert.match(main, /fractionButtons\?\.forEach\(\(button\) => button\.addEventListener\("click", \(\) => \{/);
  assert.match(main, /fractionShortcut\(\{ axis: button\.dataset\.fractionAxis, fraction: button\.dataset\.fraction \}\)/);
});
