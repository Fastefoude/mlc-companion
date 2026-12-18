// src/selection.js
export function createSelectionController(deps) {
  const { getCurrentPage, lockedButtons } = deps;
  let renderAll = deps.renderAll;
  let updateSidebarOnly = deps.updateSidebarOnly;
  let pushHistory = deps.pushHistory;
  let selectedElementId = null;
  const selectedElementIds = new Set();

  function getSelectedElementId() { return selectedElementId; }
  function getSelectedElementIds() { return Array.from(selectedElementIds); }
  function setSelectedElementId(id) {
    selectedElementId = id;
    selectedElementIds.clear();
    if (id) selectedElementIds.add(id);
  }
  function getSelectedElement() {
    const page = getCurrentPage();
    if (!page || !Array.isArray(page.elements)) return null;
    return page.elements.find((element) => element.id === selectedElementId) || null;
  }
  function getSelectedElements() {
    const page = getCurrentPage();
    if (!page || !Array.isArray(page.elements)) return [];
    return page.elements.filter((element) => selectedElementIds.has(element.id));
  }
  function selectElement(id, { toggle = false } = {}) {
    if (!toggle) {
      setSelectedElementId(id);
    } else if (selectedElementIds.has(id)) {
      selectedElementIds.delete(id);
      if (selectedElementId === id) selectedElementId = selectedElementIds.values().next().value || null;
    } else if (id) {
      selectedElementIds.add(id);
      selectedElementId = id;
    }
    renderAll();
  }
  function selectElementNoRender(id, options) {
    selectElement(id, options);
    updateSidebarOnly();
  }
  function clearSelection() { setSelectedElementId(null); renderAll(); }
  function deleteSelectedElement() {
    const page = getCurrentPage();
    const targets = getSelectedElements();
    if (!page || !targets.length) return;
    pushHistory();
    const ids = new Set(targets.map((element) => element.id));
    page.elements = page.elements.filter((element) => !ids.has(element.id));
    ids.forEach((id) => lockedButtons.delete(id));
    setSelectedElementId(null);
    renderAll();
  }
  function duplicateSelectedElement() {
    const page = getCurrentPage();
    const el = getSelectedElement();
    if (!page || !el) return;
    pushHistory();
    const clone = JSON.parse(JSON.stringify(el));
    const base = (el.id || "element") + "_copy";
    let newId = base;
    let index = 1;
    while (page.elements.some((element) => element.id === newId)) newId = `${base}${index++}`;
    clone.id = newId;
    clone.x = (clone.x || 0) + 20;
    clone.y = (clone.y || 0) + 20;
    page.elements.push(clone);
    setSelectedElementId(newId);
    renderAll();
  }
  function moveSelectedElementInStack(mode) {
    const page = getCurrentPage();
    const el = getSelectedElement();
    if (!page || !el || !Array.isArray(page.elements)) return;
    const index = page.elements.indexOf(el);
    if (index < 0) return;
    let nextIndex = index;
    if (mode === "back") nextIndex = 0;
    if (mode === "backward") nextIndex = Math.max(0, index - 1);
    if (mode === "forward") nextIndex = Math.min(page.elements.length - 1, index + 1);
    if (mode === "front") nextIndex = page.elements.length - 1;
    if (nextIndex === index) return;
    pushHistory();
    page.elements.splice(index, 1);
    page.elements.splice(nextIndex, 0, el);
    renderAll();
  }
  function setHooks(hooks) {
    if (hooks?.renderAll) renderAll = hooks.renderAll;
    if (hooks?.updateSidebarOnly) updateSidebarOnly = hooks.updateSidebarOnly;
    if (hooks?.pushHistory) pushHistory = hooks.pushHistory;
  }
  return { getSelectedElementId, getSelectedElementIds, getSelectedElement, getSelectedElements, setSelectedElementId, selectElement, selectElementNoRender, clearSelection, deleteSelectedElement, duplicateSelectedElement, moveSelectedElementInStack, setHooks };
}
