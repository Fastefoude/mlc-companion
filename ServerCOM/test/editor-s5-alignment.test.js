const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

async function load(moduleName) {
  return import(pathToFileURL(path.join(__dirname, "..", "tools", "editor", "src", moduleName)));
}

test("Ctrl/Cmd selection toggles immediately and keeps an active element", async () => {
  const { createSelectionController } = await load("selection.js");
  const page = { elements: [{ id: "wide", x: 10, y: 80, width: 300, height: 40 }, { id: "tall", x: 200, y: 20, width: 80, height: 200 }] };
  let renders = 0;
  const selection = createSelectionController({ getCurrentPage: () => page, lockedButtons: new Set(), renderAll: () => { renders += 1; }, updateSidebarOnly: () => {}, pushHistory: () => {} });
  selection.selectElementNoRender("wide");
  selection.selectElementNoRender("tall", { toggle: true });
  assert.deepEqual(selection.getSelectedElementIds(), ["wide", "tall"]);
  assert.equal(selection.getSelectedElementId(), "tall");
  selection.selectElementNoRender("tall", { toggle: true });
  assert.deepEqual(selection.getSelectedElementIds(), ["wide"]);
  assert.equal(selection.getSelectedElementId(), "wide");
  assert.equal(renders, 3);
});

test("six alignments use selected bounding edges or shared centers and undo restores", async () => {
  const { alignElements } = await load("layout.js");
  const { createHistory } = await load("history.js");
  let state = { page: { elements: [{ id: "wide", x: 10, y: 80, width: 300, height: 40 }, { id: "tall", x: 200, y: 20, width: 80, height: 200 }, { id: "other", x: 999, y: 999, width: 50, height: 50 }] } };
  const history = createHistory({ getState: () => state, setState: (next) => { state = next; }, getLockedButtons: () => new Set(), setLockedButtonsFromArray: () => {}, getZoomLevel: () => 1, setZoomLevel: () => {}, getSelectedElementId: () => null, setSelectedElementId: () => {} });
  const selected = ["wide", "tall"];
  const targets = () => state.page.elements.slice(0, 2);
  assert.equal(alignElements(state.page.elements, selected, "left"), true);
  assert.deepEqual(targets().map((element) => element.x), [10, 10]);
  assert.equal(alignElements(state.page.elements, selected, "right"), true);
  assert.deepEqual(targets().map((element) => element.x + element.width), [310, 310]);
  assert.equal(alignElements(state.page.elements, selected, "top"), true);
  assert.deepEqual(targets().map((element) => element.y), [20, 20]);
  assert.equal(alignElements(state.page.elements, selected, "bottom"), true);
  assert.deepEqual(targets().map((element) => element.y + element.height), [220, 220]);
  assert.equal(alignElements(state.page.elements, selected, "center-horizontal"), true);
  assert.deepEqual(targets().map((element) => element.x + element.width / 2), [215, 215]);
  history.push();
  assert.equal(alignElements(state.page.elements, selected, "center-vertical"), true);
  assert.deepEqual(targets().map((element) => element.y + element.height / 2), [160, 160]);
  assert.equal(state.page.elements[2].x, 999);
  history.undo();
  assert.deepEqual(targets().map((element) => element.y + element.height), [220, 220]);
});

test("spacing aligns one axis, distributes the perpendicular axis and refuses overflow without mutation", async () => {
  const { alignElements, canAlignElements } = await load("layout.js");
  const page = { baseWidth: 500, baseHeight: 400 };
  const elements = [
    { id: "second", x: 200, y: 130, width: 40, height: 60 },
    { id: "first", x: 40, y: 40, width: 80, height: 20 },
    { id: "third", x: 320, y: 80, width: 70, height: 30 },
  ];
  const ids = ["third", "second", "first"];

  assert.equal(canAlignElements(elements, ids, "top", { enabled: true, distance: 25, page }), true);
  assert.equal(alignElements(elements, ids, "top", { enabled: true, distance: 25, page }), true);
  assert.deepEqual(elements.map(({ id, x, y }) => ({ id, x, y })), [
    { id: "second", x: 145, y: 40 },
    { id: "first", x: 40, y: 40 },
    { id: "third", x: 210, y: 40 },
  ]);

  const beforeOverflow = structuredClone(elements);
  assert.equal(canAlignElements(elements, ids, "left", { enabled: true, distance: 200, page }), false);
  assert.equal(alignElements(elements, ids, "left", { enabled: true, distance: 200, page }), false);
  assert.deepEqual(elements, beforeOverflow);
});

test("spacing supports zero gap, vertical distribution, deterministic ties and rejects invalid settings", async () => {
  const { alignElements, canAlignElements } = await load("layout.js");
  const page = { baseWidth: 500, baseHeight: 400 };
  const elements = [
    { id: "b", x: 100, y: 20, width: 20, height: 40 },
    { id: "a", x: 30, y: 20, width: 50, height: 30 },
  ];
  const ids = ["b", "a"];

  assert.equal(alignElements(elements, ids, "left", { enabled: true, distance: 0, page }), true);
  assert.deepEqual(elements.map(({ id, x, y }) => ({ id, x, y })), [
    { id: "b", x: 30, y: 50 },
    { id: "a", x: 30, y: 20 },
  ]);
  assert.equal(canAlignElements(elements, ids, "left", { enabled: true, distance: 201, page }), false);
  assert.equal(canAlignElements(elements, ids, "left", { enabled: true, distance: 1.5, page }), false);
  assert.equal(alignElements(elements, ["a"], "left", { enabled: true, distance: 0, page }), false);

  const noSpacing = [
    { id: "one", x: 10, y: 80, width: 20, height: 20 },
    { id: "two", x: 40, y: 10, width: 20, height: 20 },
  ];
  assert.equal(alignElements(noSpacing, ["one", "two"], "top"), true);
  assert.deepEqual(noSpacing.map(({ x, y }) => ({ x, y })), [{ x: 10, y: 10 }, { x: 40, y: 10 }]);
});

test("spacing applies the perpendicular distribution for all six alignment modes", async () => {
  const { alignElements } = await load("layout.js");
  const page = { baseWidth: 500, baseHeight: 400 };
  const horizontalCases = {
    top: [20, 20],
    bottom: [70, 80],
    "center-vertical": [48, 53],
  };
  for (const [mode, expectedY] of Object.entries(horizontalCases)) {
    const elements = [{ id: "a", x: 10, y: 20, width: 30, height: 40 }, { id: "b", x: 100, y: 80, width: 50, height: 30 }];
    assert.equal(alignElements(elements, ["a", "b"], mode, { enabled: true, distance: 7, page }), true);
    assert.deepEqual(elements.map((element) => element.x), [10, 47]);
    assert.deepEqual(elements.map((element) => element.y), expectedY);
  }
  const verticalCases = {
    left: [10, 10],
    right: [120, 100],
    "center-horizontal": [60, 50],
  };
  for (const [mode, expectedX] of Object.entries(verticalCases)) {
    const elements = [{ id: "a", x: 10, y: 20, width: 30, height: 40 }, { id: "b", x: 100, y: 80, width: 50, height: 30 }];
    assert.equal(alignElements(elements, ["a", "b"], mode, { enabled: true, distance: 7, page }), true);
    assert.deepEqual(elements.map((element) => element.x), expectedX);
    assert.deepEqual(elements.map((element) => element.y), [20, 67]);
  }
});

test("spacing control declares the requested logical-pixel bounds and inactive default", () => {
  const editorHtml = fs.readFileSync(path.join(__dirname, "..", "tools", "editor", "index.html"), "utf8");
  assert.match(editorHtml, /id="alignmentSpacingEnabled" type="checkbox"/);
  assert.match(editorHtml, /id="alignmentSpacingDistance" type="range" min="0" max="200" step="1" value="0"/);
  assert.match(editorHtml, /id="alignmentSpacingValue"[^>]*>0 px<\/output>/);
  assert.match(editorHtml, /Le réglage seul ne déplace rien\./);
});
