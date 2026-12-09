// src/bindingsPage.js

export function createPageBindings(deps) {
  const {
    // state + helpers
    state,
    getState,
    getCurrentPage,

    // history
    pushHistory, // () => history.push()

    // renderer
    renderer,
    renderAll,

    // DOM inputs
    metaNameInput,
    pageIdInput,
    pageNameInput,
    baseWidthInput,
    baseHeightInput,
    surfaceColsInput,
    surfaceRowsInput,
    backgroundColorInput,
    backgroundImageInput,
    keyStateKeyInput,
    pageSyncColorInput,

    // frame inputs (optionnels)
    pageFrameEnabledInput,
    pageFrameWidthInput,
    pageFrameColorInput,
    pageFrameRadiusInput,
  } = deps;

  function currentState() {
    return getState ? getState() : state;
  }

  function mount() {
    // --- Projet ---
    if (metaNameInput) {
      metaNameInput.addEventListener("input", () => {
        pushHistory();
        currentState().meta.name = metaNameInput.value;
        renderAll();
      });
    }

    // --- Page id / nom ---
    if (pageIdInput) {
      pageIdInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        const s = currentState();
        const oldId = page.id;
        const newId = pageIdInput.value || oldId;

        page.id = newId;
        if (s.currentPageId === oldId) s.currentPageId = newId;

        renderer.renderPagesPanel();
        renderAll();
      });
    }

    if (pageNameInput) {
      pageNameInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        page.name = pageNameInput.value;

        renderer.renderPagesPanel();
        renderAll();
      });
    }

    // --- Dimensions base ---
    if (baseWidthInput) {
      baseWidthInput.addEventListener("input", () => {
        const v = parseInt(baseWidthInput.value, 10);
        if (!Number.isNaN(v) && v > 0) {
          pushHistory();
          const page = getCurrentPage();
          page.baseWidth = v;
          renderer.updatePageTransform();
        }
      });
    }

    if (baseHeightInput) {
      baseHeightInput.addEventListener("input", () => {
        const v = parseInt(baseHeightInput.value, 10);
        if (!Number.isNaN(v) && v > 0) {
          pushHistory();
          const page = getCurrentPage();
          page.baseHeight = v;
          renderer.updatePageTransform();
        }
      });
    }

    // --- Surface cols/rows ---
    if (surfaceColsInput) {
      surfaceColsInput.addEventListener("input", () => {
        const v = parseInt(surfaceColsInput.value, 10);
        if (!Number.isNaN(v) && v > 0) {
          pushHistory();
          const s = currentState();
          s.surface = s.surface || { cols: 7, rows: 4 };
          s.surface.cols = v;
          renderAll();
        }
      });
    }

    if (surfaceRowsInput) {
      surfaceRowsInput.addEventListener("input", () => {
        const v = parseInt(surfaceRowsInput.value, 10);
        if (!Number.isNaN(v) && v > 0) {
          pushHistory();
          const s = currentState();
          s.surface = s.surface || { cols: 7, rows: 4 };
          s.surface.rows = v;
          renderAll();
        }
      });
    }

    // --- Background ---
    if (backgroundColorInput) {
      backgroundColorInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        page.backgroundColor = backgroundColorInput.value;
        renderAll();
      });
    }

    if (backgroundImageInput) {
      backgroundImageInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        page.backgroundImage = backgroundImageInput.value.trim();
        renderAll();
      });
    }

    // --- keyStateKey ---
    if (keyStateKeyInput) {
      keyStateKeyInput.addEventListener("input", () => {
        pushHistory();
        const v = parseInt(keyStateKeyInput.value, 10);
        currentState().keyStateKey = Number.isNaN(v) ? 0 : Math.max(0, v);
        renderAll();
      });
    }

    // --- syncColor (page) ---
    if (pageSyncColorInput) {
      pageSyncColorInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        page.syncColor = pageSyncColorInput.value || "#000000";
        renderAll();
      });
    }

    // --- Cadre de page ---
    if (pageFrameEnabledInput) {
      pageFrameEnabledInput.addEventListener("change", () => {
        pushHistory();
        const page = getCurrentPage();
        page.frameEnabled = !!pageFrameEnabledInput.checked;
        renderAll();
      });
    }

    if (pageFrameWidthInput) {
      pageFrameWidthInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        const v = parseInt(pageFrameWidthInput.value, 10);
        if (!Number.isNaN(v)) page.frameWidth = Math.max(0, v);
        renderAll();
      });
    }

    if (pageFrameColorInput) {
      pageFrameColorInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        page.frameColor = pageFrameColorInput.value;
        renderAll();
      });
    }

    if (pageFrameRadiusInput) {
      pageFrameRadiusInput.addEventListener("input", () => {
        pushHistory();
        const page = getCurrentPage();
        const v = parseInt(pageFrameRadiusInput.value, 10);
        if (!Number.isNaN(v)) page.frameRadius = Math.max(0, v);
        renderAll();
      });
    }
  }

  return { mount };
}
