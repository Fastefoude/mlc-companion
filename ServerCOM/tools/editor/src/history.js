// src/history.js
export function createHistory(deps) {
  const {
    getState,
    setState,
    getLockedButtons,
    setLockedButtonsFromArray,
    getZoomLevel,
    setZoomLevel,
    getSelectedElementId,
    setSelectedElementId,
    onAfterApply, // render, sidebar...
  } = deps;

  let undoStack = [];
  let redoStack = [];
  const LIMIT = 100;

  function captureSnapshot() {
    return {
      state: JSON.parse(JSON.stringify(getState())),
      locked: Array.from(getLockedButtons()),
      zoom: getZoomLevel(),
      selectedId: getSelectedElementId(),
    };
  }

  function applySnapshot(snapshot) {
    setState(snapshot.state);

    // locked
    setLockedButtonsFromArray(snapshot.locked || []);

    // zoom + selection
    setZoomLevel(snapshot.zoom ?? 1);
    setSelectedElementId(snapshot.selectedId ?? null);

    onAfterApply?.();
  }

  function push() {
    undoStack.push(captureSnapshot());
    if (undoStack.length > LIMIT) undoStack.shift();
    redoStack = [];
  }

  function undo() {
    if (!undoStack.length) return;
    const snap = undoStack.pop();
    redoStack.push(captureSnapshot());
    applySnapshot(snap);
  }

  function redo() {
    if (!redoStack.length) return;
    const snap = redoStack.pop();
    undoStack.push(captureSnapshot());
    applySnapshot(snap);
  }

  return { push, undo, redo };
}
