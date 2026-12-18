// src/drag.js
export function createDragController(deps) {
  const {
    pageEl,
    canvasWrapper,
    getCurrentPage,
    getPageScale,
    isLocked,
    snapToGrid,
    getGridEnabled,
    getGridSize,
    onSelect, // selectElement(id)
    onBeforeDrag, // history.push()
    onDragEnd, // rerender final + sidebar
    onDuringDrag, // optionnel (mise à jour visuelle légère)
  } = deps;

  let dragState = null;

  function findButtonElemFromEventTarget(target) {
    return target?.closest?.(".button-elem");
  }

  function onMouseDown(e) {
    const node = findButtonElemFromEventTarget(e.target);
    if (!node) return;

    e.preventDefault();
    e.stopPropagation();

    const id = node.dataset.id;
    if (!id) return;

    const page = getCurrentPage();
    const el = page.elements.find((x) => x.id === id);
    if (!el) return;

    if (e.ctrlKey || e.metaKey) {
      onSelect?.(id, { toggle: true });
      return;
    }
    onSelect?.(id);

    if (isLocked?.(id)) return;

    onBeforeDrag?.();

    const startW = el.width || 200;
    const startH = el.height || 100;
    const rect = node.getBoundingClientRect();
    const renderedW = rect.width ?? rect.right - rect.left;
    const renderedH = rect.height ?? rect.bottom - rect.top;
    // The corner affordance is 12 logical pixels. Convert it to the node's
    // actual rendered dimensions so a scaled page does not turn its body into
    // a resize zone.
    const resizeZoneW = Math.min(renderedW, 12 * (renderedW / startW));
    const resizeZoneH = Math.min(renderedH, 12 * (renderedH / startH));
    const isResizeZone =
      e.clientX > rect.right - resizeZoneW &&
      e.clientY > rect.bottom - resizeZoneH;

    dragState = {
      id,
      mode: isResizeZone ? "resize" : "move",
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      startX: el.x || 0,
      startY: el.y || 0,
      startW,
      startH,
    };

    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  }

  function onMouseMove(e) {
    if (!dragState) return;

    const page = getCurrentPage();
    const el = page.elements.find((x) => x.id === dragState.id);
    if (!el) return;

    const dxScreen = e.clientX - dragState.startMouseX;
    const dyScreen = e.clientY - dragState.startMouseY;

    const scale = getPageScale();
    const dx = dxScreen / scale;
    const dy = dyScreen / scale;

    const gridEnabled = getGridEnabled();
    const gridSize = getGridSize();

    if (dragState.mode === "move") {
      const newX = Math.round(dragState.startX + dx);
      const newY = Math.round(dragState.startY + dy);
      el.x = snapToGrid(newX, gridEnabled, gridSize);
      el.y = snapToGrid(newY, gridEnabled, gridSize);
    } else {
      const newW = Math.round(dragState.startW + dx);
      const newH = Math.round(dragState.startH + dy);
      el.width = Math.max(20, snapToGrid(newW, gridEnabled, gridSize));
      el.height = Math.max(20, snapToGrid(newH, gridEnabled, gridSize));
    }

    onDuringDrag?.(dragState.id, el);
  }

  function onMouseUp() {
    dragState = null;
    document.removeEventListener("mousemove", onMouseMove);
    document.removeEventListener("mouseup", onMouseUp);
    onDragEnd?.();
  }

  function mount() {
    // Un seul listener, jamais besoin de rebind
    pageEl.addEventListener("mousedown", onMouseDown);
  }

  function unmount() {
    pageEl.removeEventListener("mousedown", onMouseDown);
  }

  return { mount, unmount };
}
