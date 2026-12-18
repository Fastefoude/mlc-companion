const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

async function loadDrag() {
  return import(pathToFileURL(path.join(__dirname, "..", "tools", "editor", "src", "drag.js")));
}

function createHarness({ scale, startX = 100, startY = 200, width = 200, height = 100 }) {
  const page = { elements: [{ id: "item", x: startX, y: startY, width, height }] };
  const documentListeners = new Map();
  const pageListeners = new Map();
  const originalDocument = global.document;
  global.document = {
    addEventListener(type, listener) { documentListeners.set(type, listener); },
    removeEventListener(type) { documentListeners.delete(type); },
  };
  const pageEl = {
    addEventListener(type, listener) { pageListeners.set(type, listener); },
    removeEventListener(type) { pageListeners.delete(type); },
  };
  const rect = { left: 50, top: 60, right: 50 + width * scale, bottom: 60 + height * scale };
  const node = { dataset: { id: "item" }, getBoundingClientRect() { return rect; } };
  return { page, node, rect, pageEl, pageListeners, documentListeners, restore() { global.document = originalDocument; } };
}

function startDrag(harness, point) {
  harness.pageListeners.get("mousedown")({
    target: { closest: () => harness.node }, clientX: point.x, clientY: point.y,
    preventDefault() {}, stopPropagation() {},
  });
}

function move(harness, point) {
  harness.documentListeners.get("mousemove")({ clientX: point.x, clientY: point.y });
  harness.documentListeners.get("mouseup")();
}

test("resize hit zone follows the rendered scale: body moves while visible corner resizes", async () => {
  const { createDragController } = await loadDrag();
  const harness = createHarness({ scale: 0.25 });
  try {
    const controller = createDragController({
      pageEl: harness.pageEl, canvasWrapper: {}, getCurrentPage: () => harness.page,
      getPageScale: () => 0.25, isLocked: () => false, snapToGrid: (value) => value,
      getGridEnabled: () => false, getGridSize: () => 20, onSelect: () => {},
      onBeforeDrag: () => {}, onDragEnd: () => {},
    });
    controller.mount();

    // CSS renders a 12px local corner affordance as 3 screen pixels at 25%.
    // This point is 10 screen pixels inside the visual rectangle, hence its body.
    startDrag(harness, { x: harness.rect.right - 10, y: harness.rect.bottom - 10 });
    move(harness, { x: harness.rect.right - 5, y: harness.rect.bottom - 5 });
    assert.deepEqual(harness.page.elements[0], { id: "item", x: 120, y: 220, width: 200, height: 100 });

    // A point inside the displayed corner remains a resize gesture.
    startDrag(harness, { x: harness.rect.right - 2, y: harness.rect.bottom - 2 });
    move(harness, { x: harness.rect.right + 3, y: harness.rect.bottom + 3 });
    assert.deepEqual(harness.page.elements[0], { id: "item", x: 120, y: 220, width: 220, height: 120 });
  } finally { harness.restore(); }
});
