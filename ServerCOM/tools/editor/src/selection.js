// src/selection.js

export function createSelectionController(deps) {
  const { getCurrentPage, lockedButtons } = deps;

  // hooks “patchables”
  let renderAll = deps.renderAll;
  let updateSidebarOnly = deps.updateSidebarOnly;
  let pushHistory = deps.pushHistory;

  let selectedElementId = null;

  function getSelectedElementId() {
    return selectedElementId;
  }

  function setSelectedElementId(id) {
    selectedElementId = id;
  }

  function getSelectedElement() {
    const page = getCurrentPage();
    if (!page || !Array.isArray(page.elements)) return null;
    return page.elements.find((x) => x.id === selectedElementId) || null;
  }

  function selectElement(id) {
    selectedElementId = id;
    renderAll();
  }

  function selectElementNoRender(id) {
    selectedElementId = id;
    updateSidebarOnly();
  }

  function clearSelection() {
    selectedElementId = null;
    renderAll();
  }

  function deleteSelectedElement() {
    const page = getCurrentPage();
    const el = getSelectedElement();
    if (!page || !el) return;

    pushHistory();

    page.elements = page.elements.filter((x) => x !== el);

    // cleanup lock
    if (el.id) lockedButtons.delete(el.id);

    selectedElementId = null;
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
    let i = 1;
    while (page.elements.some((x) => x.id === newId)) {
      newId = `${base}${i}`;
      i++;
    }
    clone.id = newId;

    clone.x = (clone.x || 0) + 20;
    clone.y = (clone.y || 0) + 20;

    page.elements.push(clone);

    selectedElementId = newId; // ✅ IMPORTANT : interne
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
    if (mode === "forward")
      nextIndex = Math.min(page.elements.length - 1, index + 1);
    if (mode === "front") nextIndex = page.elements.length - 1;

    if (nextIndex === index) return;

    pushHistory();

    page.elements.splice(index, 1);
    page.elements.splice(nextIndex, 0, el);
    selectedElementId = el.id || selectedElementId;
    renderAll();
  }

  function setHooks(hooks) {
    if (hooks?.renderAll) renderAll = hooks.renderAll;
    if (hooks?.updateSidebarOnly) updateSidebarOnly = hooks.updateSidebarOnly;
    if (hooks?.pushHistory) pushHistory = hooks.pushHistory;
  }

  return {
    getSelectedElementId,
    setSelectedElementId,
    getSelectedElement,
    selectElement,
    selectElementNoRender,
    clearSelection,
    deleteSelectedElement,
    duplicateSelectedElement,
    moveSelectedElementInStack,
    setHooks,
  };
}
