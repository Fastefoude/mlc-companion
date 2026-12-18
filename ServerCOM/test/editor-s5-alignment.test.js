const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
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
