// src/gridZoom.js

export function createGridZoomController(deps) {
  const {
    // DOM
    canvasWrapper,
    canvasInfo,
    toggleGridBtn,
    gridSizeSelect,
    gridLineWidthSelect,
    gridColorInput,
    zoomOutBtn,
    zoomInBtn,

    // state getters/setters
    getZoomLevel,
    setZoomLevel,
    getGridEnabled,
    setGridEnabled,
    getGridSize,
    setGridSize,
    getGridLineWidth,
    setGridLineWidth,
    getGridColor,
    setGridColor,

    // renderer
    renderer,
    renderAll,

    // constants
    ZOOM_MIN,
    ZOOM_MAX,
    ZOOM_STEP,
  } = deps;

  function clampZoom(z) {
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  }

  function setZoom(z) {
    setZoomLevel(clampZoom(z));
    renderer.updatePageTransform();
    // pas besoin de renderAll pour un zoom (transform uniquement)
    renderCanvasInfo();
  }

  function renderCanvasInfo() {
    if (!canvasInfo) return;
    const z = getZoomLevel();
    canvasInfo.textContent = `Zoom: ${Math.round(z * 100)}%`;
  }

  function mountGridUI() {
    if (toggleGridBtn) {
      toggleGridBtn.addEventListener("click", () => {
        setGridEnabled(!getGridEnabled());
        renderAll();
      });
    }

    if (gridSizeSelect) {
      gridSizeSelect.addEventListener("change", () => {
        const v = parseInt(gridSizeSelect.value, 10);
        if (!Number.isNaN(v) && v > 0) {
          setGridSize(v);
          renderAll();
        }
      });
    }

    if (gridLineWidthSelect) {
      gridLineWidthSelect.addEventListener("change", () => {
        const v = parseInt(gridLineWidthSelect.value, 10);
        if (!Number.isNaN(v) && v > 0) {
          setGridLineWidth(v);
          renderAll();
        }
      });
    }

    if (gridColorInput) {
      gridColorInput.addEventListener("input", () => {
        setGridColor(gridColorInput.value || "#888888");
        renderAll();
      });
    }
  }

  function mountZoomUI() {
    if (zoomOutBtn)
      zoomOutBtn.addEventListener("click", () =>
        setZoom(getZoomLevel() - ZOOM_STEP)
      );
    if (zoomInBtn)
      zoomInBtn.addEventListener("click", () =>
        setZoom(getZoomLevel() + ZOOM_STEP)
      );

    // Wheel zoom
    if (canvasWrapper) {
      canvasWrapper.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
          setZoom(getZoomLevel() + delta);
        },
        { passive: false }
      );
    }
  }

  function mount() {
    mountGridUI();
    mountZoomUI();
    renderCanvasInfo();
  }

  return { mount, setZoom, renderCanvasInfo };
}
