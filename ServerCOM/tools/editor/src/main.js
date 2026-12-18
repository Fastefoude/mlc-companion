import { pickHex, snapToGrid, clamp } from "./utils.js";
import { state, setState, resetState, defaultPage } from "./state.js";
import { createRenderer } from "./render.js";
import { getDom } from "./dom.js";
import { createHistory } from "./history.js";
import { createDragController } from "./drag.js";
import { createPagesController } from "./pages.js";
import { createProjectIO } from "./projectIO.js";
import { createPageBindings } from "./bindingsPage.js";
import { createElementBindings } from "./bindingsElement.js";
import { createSelectionController } from "./selection.js";
import { createElementsFactory } from "./elementsFactory.js";
import { createGridZoomController } from "./gridZoom.js";
import { createAutosaveController } from "./autosave.js";
import { createAssetsGallery } from "./assetsGallery.js";
import { normalizeCompanionViewport } from "./companionViewport.js";
import { createFractionShortcutHandler } from "./layout.js";
import { alignElements, canAlignElements } from "./layout.js";
import { createEditorLiveFeedbackReceiver, normalizeEditorLiveFeedback } from "./editorLiveFeedback.js";

const SATKEY_MIN = 0;

function getSatKeyMax() {
  // nombre max de boutons possibles = surface.cols * surface.rows - 1
  const surface = state.surface || { cols: 7, rows: 4 };
  return Math.max(0, surface.cols * surface.rows - 1);
}

let gridEnabled = false;
let gridSize = 20;
let gridLineWidth = 1;
let gridColor = "#2a3340";

const lockedButtons = new Set();
let zoomLevel = 1;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
const ZOOM_STEP = 0.1;

let pageScale = 1;
let autosave = null;
const liveFeedbackByKey = new Map();
let liveFeedbackConnected = false;
let liveFeedbackReceiver = null;

const dom = getDom();
const {
  pageEl,
  canvasWrapper,
  canvasInfo,
  newProjectBtn,
  importBtn,
  undoBtn,
  redoBtn,
  addButtonBtn,
  addTitleBtn,
  addLogoBtn,
  duplicateButtonBtn,
  toggleGridBtn,
  gridSizeSelect,
  gridLineWidthSelect,
  gridColorInput,
  zoomOutBtn,
  zoomInBtn,
  deleteButtonBtn,
  exportBtn,
  localImportBtn,
  localExportBtn,
  galleryBtn,
  uploadImgInput,
  fileInput,
  pageSelect,
  addPageBtn,
  duplicatePageBtn,
  deletePageBtn,
  surfaceColsInput,
  surfaceRowsInput,
  metaNameInput,
  pageIdInput,
  pageNameInput,
  baseWidthInput,
  baseHeightInput,
  keyStateKeyInput,
  pageSyncColorInput,
  backgroundColorInput,
  backgroundImageInput,
  chooseBackgroundImageBtn,
  pageFrameEnabledInput,
  pageFrameWidthInput,
  pageFrameColorInput,
  pageFrameRadiusInput,
  noSelectionLabel,
  buttonFields,
  btnTypeInput,
  btnIdInput,
  btnLabelInput,
  btnSatKeyInput,
  btnCompanionViewportEnabledInput,
  btnXInput,
  btnYInput,
  btnWidthInput,
  btnHeightInput,
  sendToBackBtn,
  sendBackwardBtn,
  bringForwardBtn,
  bringToFrontBtn,
  btnBgColorInput,
  btnBgOpacityInput,
  btnTextColorInput,
  btnRadiusInput,
  btnFontSizeInput,
  elShadowEnabledInput,
  elShadowXInput,
  elShadowYInput,
  elShadowBlurInput,
  elShadowColorInput,
  elShadowOpacityInput,
  btnImageSrcInput,
  chooseLogoImageBtn,
  btnLockedInput,
  btnInvisibleInput,
  btnNavEnabledInput,
  btnNavTargetSelect,
  elBorderEnabledInput,
  elBorderWidthInput,
  elBorderColorInput,
  validationContent,
  elementsList,
  assetGalleryModal,
  assetGalleryTitle,
  assetGalleryGrid,
  assetGalleryEmpty,
  assetGalleryCloseBtn,
  assetGalleryUploadBtn,
  assetGalleryRefreshBtn,
  assetGallerySearchInput,
  alignmentButtons,
  alignmentSpacingEnabledInput,
  alignmentSpacingDistanceInput,
  alignmentSpacingValue,
  fractionButtons,
  editorLiveFeedbackEnabledInput,
  editorLiveFeedbackStatus,
  inspectorPanel,
  inspectorToggle,
} = dom;

const selection = createSelectionController({
  getCurrentPage,
  renderAll: () => {}, // patché plus bas
  updateSidebarOnly: () => {}, // patché plus bas
  pushHistory: () => {}, // patché plus bas
  lockedButtons,
});

const renderer = createRenderer({
  // getters
  getState: () => state,
  getCurrentPage,
  getSelectedElement: () => selection.getSelectedElement(),
  getSelectedElementId: () => selection.getSelectedElementId(),
  getSelectedElementIds: () => selection.getSelectedElementIds(),
  selectElement: (id, options) => selection.selectElement(id, options),
  isLocked: (id) => lockedButtons.has(id),
  getZoomLevel: () => zoomLevel,
  getGridEnabled: () => gridEnabled,
  getGridSize: () => gridSize,
  getGridLineWidth: () => gridLineWidth,
  getGridColor: () => gridColor,
  getSatKeyMax,
  clampSatKey,
  getEditorLiveFeedback: (satKey) => state.editorLiveFeedback?.enabled === true ? liveFeedbackByKey.get(satKey) || null : null,

  // setters / actions
  setPageScale: (v) => (pageScale = v),

  // DOM
  pageEl,
  canvasWrapper,
  canvasInfo,
  pageSelect,
  elementsList,
  validationContent,

  // sidebar inputs (minimum pour étape 3 “light”)
  ui: {
    // Project/Page (déjà)
    keyStateKeyInput,
    surfaceColsInput,
    surfaceRowsInput,
    metaNameInput,
    pageIdInput,
    pageNameInput,
    baseWidthInput,
    baseHeightInput,
    pageSyncColorInput,
    backgroundColorInput,
    backgroundImageInput,
    noSelectionLabel,

    // Element panel (à AJOUTER)
    buttonFields,
    btnTypeInput,
    btnIdInput,
    btnLabelInput,
    btnSatKeyInput,
    btnCompanionViewportEnabledInput,
    btnXInput,
    btnYInput,
    btnWidthInput,
    btnHeightInput,
    btnBgColorInput,
    btnBgOpacityInput,
    btnTextColorInput,
    btnRadiusInput,
    btnFontSizeInput,
    elShadowEnabledInput,
    elShadowXInput,
    elShadowYInput,
    elShadowBlurInput,
    elShadowColorInput,
    elShadowOpacityInput,
    btnImageSrcInput,
    btnLockedInput,
    btnInvisibleInput,
    btnNavEnabledInput,
    btnNavTargetSelect,
    elBorderEnabledInput,
    elBorderWidthInput,
    elBorderColorInput,
  },

  // helper déjà existant dans main.js
  hexToRgba,
});

const history = createHistory({
  getState: () => state,
  setState,
  getLockedButtons: () => lockedButtons,
  setLockedButtonsFromArray: (arr) => {
    lockedButtons.clear();
    (arr || []).forEach((id) => lockedButtons.add(id));
  },
  getZoomLevel: () => zoomLevel,
  setZoomLevel: (z) => {
    zoomLevel = z;
    renderer.updatePageTransform();
  },
  getSelectedElementId: () => selection.getSelectedElementId(),
  setSelectedElementId: (id) => selection.setSelectedElementId(id),
  onAfterApply: () => {
    renderAll();
    markProjectChanged();
  },
});

selection.setHooks({
  renderAll,
  updateSidebarOnly: () => renderer.updateSidebar(),
  pushHistory: () => pushPersistentHistory(),
});

function pushPersistentHistory() {
  history.push();
  markProjectChanged();
}

function markProjectChanged() {
  autosave?.markChanged();
}

const fractionShortcut = createFractionShortcutHandler({
  getSelectedElement: () => selection.getSelectedElement(),
  getCurrentPage,
  pushHistory: () => history.push(),
  markProjectChanged,
  renderAll,
});

const drag = createDragController({
  pageEl,
  canvasWrapper,
  getCurrentPage,
  getPageScale: () => pageScale,
  isLocked: (id) => lockedButtons.has(id),
  snapToGrid,
  getGridEnabled: () => gridEnabled,
  getGridSize: () => gridSize,
  getGridLineWidth: () => gridLineWidth,
  onSelect: (id, options) => selection.selectElementNoRender(id, options),
  onBeforeDrag: () => history.push(),
  onDuringDrag: (id, el) => {
    // update visuelle légère (pas de render complet pendant mousemove)
    const node = pageEl.querySelector(`.button-elem[data-id="${id}"]`);
    if (!node) return;
    node.style.left = (el.x || 0) + "px";
    node.style.top = (el.y || 0) + "px";
    node.style.width = (el.width || 200) + "px";
    node.style.height = (el.height || 100) + "px";
  },
  onDragEnd: () => {
    renderAll();
    markProjectChanged();
  },
});

const pagesCtrl = createPagesController({
  getState: () => state,
  setSelectedElementId: (id) => selection.setSelectedElementId(id),
  clearLockedButtons: () => lockedButtons.clear(),
  renderAll,
  pushHistory: () => pushPersistentHistory(),
  pageSelect,
  defaultPage,
  onAfterChange: () => markProjectChanged(),
});

const projectIO = createProjectIO({
  // DOM
  fileInput,
  importBtn,
  exportBtn,
  localImportBtn,
  localExportBtn,

  // state + helpers
  getState: () => state,
  setState,
  defaultPage,
  normalizePage,
  computeValidation,

  // reset UI state
  clearSelectionAndLocksAndZoom: () => {
    selection.setSelectedElementId(null);
    lockedButtons.clear();
    zoomLevel = 1;
  },

  // render
  renderAll,

  // history
  pushHistory: () => history.push(),

  // autosave / dirty state
  onAfterImportSuccess: () => markProjectChanged(),
  onAfterExportSuccess: () => autosave?.markSaved({ clear: true }),
  onAfterLoad: () => reconcileEditorLiveFeedback(),
});

const assetsGallery = createAssetsGallery({
  galleryBtn,
  uploadImgInput,
  chooseBackgroundImageBtn,
  chooseLogoImageBtn,
  assetGalleryModal,
  assetGalleryTitle,
  assetGalleryGrid,
  assetGalleryEmpty,
  assetGalleryCloseBtn,
  assetGalleryUploadBtn,
  assetGalleryRefreshBtn,
  assetGallerySearchInput,
  getCurrentPage,
  getSelectedElement: () => selection.getSelectedElement(),
  pushHistory: () => pushPersistentHistory(),
  renderAll,
});

autosave = createAutosaveController({
  getProject: () => getSerializableProject(),
  restoreProject: (project) =>
    projectIO.importFromJsonObject(project, {
      normalizeAssets: false,
      pushToHistory: false,
      notifyAutosave: false,
    }),
  renderAll,
  debounceMs: 1000,
});

const pageBindings = createPageBindings({
  state,
  getState: () => state,
  getCurrentPage,
  pushHistory: () => pushPersistentHistory(),
  renderer,
  renderAll,

  // DOM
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

  // frame
  pageFrameEnabledInput,
  pageFrameWidthInput,
  pageFrameColorInput,
  pageFrameRadiusInput,
});

const elementBindings = createElementBindings({
  getCurrentPage,
  getSelectedElement: () => selection.getSelectedElement(),
  getSelectedElementId: () => selection.getSelectedElementId(),
  setSelectedElementId: (id) => selection.setSelectedElementId(id),

  isLocked: (id) => lockedButtons.has(id),
  setLocked: (id, locked) => {
    if (!id) return;
    if (locked) lockedButtons.add(id);
    else lockedButtons.delete(id);
  },

  pushHistory: () => pushPersistentHistory(),
  renderAll,
  renderer,

  clampSatKey,
  getSatKeyMax,

  elementsList,

  // inputs
  btnTypeInput,
  btnIdInput,
  btnLabelInput,
  btnSatKeyInput,
  btnCompanionViewportEnabledInput,
  btnXInput,
  btnYInput,
  btnWidthInput,
  btnHeightInput,
  btnBgColorInput,
  btnBgOpacityInput,
  btnTextColorInput,
  btnRadiusInput,
  btnFontSizeInput,
  elShadowEnabledInput,
  elShadowXInput,
  elShadowYInput,
  elShadowBlurInput,
  elShadowColorInput,
  elShadowOpacityInput,
  btnImageSrcInput,
  btnInvisibleInput,
  btnLockedInput,
  btnNavEnabledInput,
  btnNavTargetSelect,
  elBorderEnabledInput,
  elBorderWidthInput,
  elBorderColorInput,
});

const gridZoom = createGridZoomController({
  // DOM
  canvasWrapper,
  canvasInfo,
  toggleGridBtn,
  gridSizeSelect,
  gridLineWidthSelect,
  gridColorInput,
  zoomOutBtn,
  zoomInBtn,

  // state
  getZoomLevel: () => zoomLevel,
  setZoomLevel: (z) => (zoomLevel = z),

  getGridEnabled: () => gridEnabled,
  setGridEnabled: (v) => (gridEnabled = v),

  getGridSize: () => gridSize,
  setGridSize: (v) => (gridSize = v),

  getGridLineWidth: () => gridLineWidth,
  setGridLineWidth: (v) => (gridLineWidth = v),

  getGridColor: () => gridColor,
  setGridColor: (v) => (gridColor = v),

  // renderer
  renderer,
  renderAll,

  // constants
  ZOOM_MIN,
  ZOOM_MAX,
  ZOOM_STEP,
});

function getCurrentPage() {
  return state.page;
}

function renderAll() {
  renderer.renderPage();
  renderer.updateSidebar();
}

function clampSatKey(value) {
  return clamp(value, SATKEY_MIN, getSatKeyMax());
}

function computeValidation() {
  const issues = [];
  // --- Validation keyStateKey ---
  const maxK = getSatKeyMax();
  const ks = state.keyStateKey;
  if (typeof ks !== "number" || !Number.isInteger(ks) || ks < 0 || ks > maxK) {
    issues.push(`keyStateKey ${ks} hors plage (0–${maxK}).`);
  }

  // --- Validation unicité syncColor ---
  const pages =
    Array.isArray(state.pages) && state.pages.length
      ? state.pages
      : [state.page];
  const colorMap = new Map();
  for (const p of pages) {
    const c = (p.syncColor || "#000000").toLowerCase();
    if (!colorMap.has(c)) colorMap.set(c, []);
    colorMap.get(c).push(p.id || "(sans id)");
  }
  for (const [c, ids] of colorMap.entries()) {
    if (ids.length > 1) {
      issues.push(
        `syncColor ${c} utilisée par plusieurs pages : ${ids.join(", ")}`
      );
    }
  }

  const satKeyMap = new Map();
  const page = getCurrentPage();
  const SATKEY_MAX = getSatKeyMax();

  page.elements.forEach((el) => {
    if (el.type !== "button") return;
    const id = el.id || "(sans id)";

    if (!el.id) {
      issues.push("Un bouton a un id vide.");
    }

    if (typeof el.satKey !== "number") {
      issues.push(`Bouton ${id} : satKey manquant.`);
    } else {
      const k = el.satKey;
      if (k < SATKEY_MIN || k > SATKEY_MAX) {
        issues.push(
          `Bouton ${id} : satKey ${k} hors plage (${SATKEY_MIN}–${SATKEY_MAX}).`
        );
      }
      if (!satKeyMap.has(k)) satKeyMap.set(k, []);
      satKeyMap.get(k).push(id);
    }
  });

  for (const [k, ids] of satKeyMap.entries()) {
    if (ids.length > 1) {
      issues.push(
        `satKey ${k} utilisé par plusieurs boutons (page ${
          page.id
        }) : ${ids.join(", ")}`
      );
    }
  }

  return issues;
}

function getCanvasCenterPosition(w, h) {
  const page = getCurrentPage();
  const bw = page.baseWidth || 1920;
  const bh = page.baseHeight || 1080;

  const x = Math.round((bw - w) / 2);
  const y = Math.round((bh - h) / 2);

  return { x: Math.max(0, x), y: Math.max(0, y) };
}

function getSerializableProject() {
  const pages =
    Array.isArray(state.pages) && state.pages.length
      ? state.pages
      : [state.page];

  return {
    meta: state.meta || { name: "Projet", version: 1 },
    surface: state.surface || { cols: 7, rows: 4 },
    keyStateKey:
      typeof state.keyStateKey === "number" &&
      Number.isInteger(state.keyStateKey) &&
      state.keyStateKey >= 0
        ? state.keyStateKey
        : 0,
    editorLiveFeedback: normalizeEditorLiveFeedback(state.editorLiveFeedback),
    pages: pages.map((p, idx) => normalizePage(p, idx)),
    currentPageId: state.currentPageId || state.page?.id || "",
  };
}

const elementsFactory = createElementsFactory({
  getState: () => state,
  getCurrentPage,
  pushHistory: () => pushPersistentHistory(),
  renderAll,
  selectId: (id) => selection.setSelectedElementId(id),
  getCanvasCenterPosition,
  SATKEY_MIN,
  clampSatKey,
  getSatKeyMax,
});

function normalizeShadowStyle(style) {
  const s = style || {};
  return {
    shadowEnabled:
      typeof s.shadowEnabled === "boolean" ? s.shadowEnabled : true,
    shadowX: typeof s.shadowX === "number" ? s.shadowX : 0,
    shadowY: typeof s.shadowY === "number" ? s.shadowY : 4,
    shadowBlur: typeof s.shadowBlur === "number" ? s.shadowBlur : 10,
    shadowColor: pickHex(s.shadowColor, "#000000"),
    shadowOpacity:
      typeof s.shadowOpacity === "number"
        ? clamp(s.shadowOpacity, 0, 1)
        : 0.6,
  };
}

function normalizePage(jsonPage, idx = 0) {
  const p = jsonPage || {};

  return {
    id: p.id || "page_" + (idx + 1),
    name: p.name || "Page " + (idx + 1),
    baseWidth: p.baseWidth || 1920,
    baseHeight: p.baseHeight || 1080,
    backgroundColor: p.backgroundColor || "#20252b",
    syncColor: pickHex(p.syncColor, "#000000"),
    backgroundImage: p.backgroundImage || "",
    frameEnabled: !!p.frameEnabled,
    frameWidth: typeof p.frameWidth === "number" ? p.frameWidth : 8,
    frameColor:
      typeof p.frameColor === "string" && p.frameColor.startsWith("#")
        ? p.frameColor
        : "#ffffff",
    frameRadius: typeof p.frameRadius === "number" ? p.frameRadius : 24,

    elements: Array.isArray(p.elements)
      ? p.elements.map((el, i) => {
          const t = el.type || "button";
          const s = el.style || {};

          let style;
          if (t === "logo") {
            style = {
              bgOpacity: typeof s.bgOpacity === "number" ? s.bgOpacity : 1,
              ...normalizeShadowStyle(s),
            };
          } else if (t === "label") {
            style = {
              bgColor: pickHex(s.bgColor, "#0f172a"),
              textColor: pickHex(s.textColor, "#ffffff"),
              radius: typeof s.radius === "number" ? s.radius : 0,
              fontSize: typeof s.fontSize === "number" ? s.fontSize : 32,
              bgOpacity: typeof s.bgOpacity === "number" ? s.bgOpacity : 0.7,
              ...normalizeShadowStyle(s),
              borderEnabled: !!s.borderEnabled,
              borderWidth:
                typeof s.borderWidth === "number" ? s.borderWidth : 0,
              borderColor: pickHex(s.borderColor, "#ffffff"),
            };
          } else {
            style = {
              bgColor: pickHex(s.bgColor, "#444444"),
              textColor: pickHex(s.textColor, "#ffffff"),
              radius: typeof s.radius === "number" ? s.radius : 16,
              fontSize: typeof s.fontSize === "number" ? s.fontSize : 20,
              bgOpacity: typeof s.bgOpacity === "number" ? s.bgOpacity : 1,
              ...normalizeShadowStyle(s),
              borderEnabled: !!s.borderEnabled,
              borderWidth:
                typeof s.borderWidth === "number" ? s.borderWidth : 0,
              borderColor: pickHex(s.borderColor, "#ffffff"),
              invisible: !!s.invisible,
            };
          }

          return {
            id: elementsFactory.ensureGlobalElementId(
              // attention: utiliser l'id final de la page normalisée
              p.id || "page_" + (idx + 1),
              el.id || "btn_" + (i + 1)
            ),
            type: t,
            label: el.label || "",
            satKey:
              t === "button" && typeof el.satKey === "number"
                ? clampSatKey(el.satKey)
                : t === "button"
                ? clampSatKey(i)
                : undefined,
            companionViewport:
              t === "button" ? normalizeCompanionViewport(el) : undefined,
            x: el.x ?? 100,
            y: el.y ?? 100,
            width: el.width ?? 200,
            height: el.height ?? 100,
            imageSrc: el.imageSrc || "",
            navEnabled: !!el.navEnabled,
            navTargetPageId: el.navTargetPageId || "",
            style,
          };
        })
      : [],
  };
}

function updateLiveFeedbackStatus() {
  if (!editorLiveFeedbackStatus) return;
  if (!state.editorLiveFeedback?.enabled) {
    editorLiveFeedbackStatus.textContent = "Désactivé. Les clics Éditeur restent sans action.";
  } else {
    editorLiveFeedbackStatus.textContent = liveFeedbackConnected
      ? "Feedbacks Companion en lecture seule."
      : "Companion hors ligne : derniers feedbacks non appliqués.";
  }
}

function setEditorLiveFeedbackEnabled(enabled) {
  state.editorLiveFeedback = enabled ? { enabled: true } : undefined;
  liveFeedbackReceiver?.stop();
  liveFeedbackReceiver = null;
  liveFeedbackByKey.clear();
  liveFeedbackConnected = false;
  if (enabled) {
    liveFeedbackReceiver = createEditorLiveFeedbackReceiver({
      createWebSocket: () => new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`),
      onState: (message) => {
        liveFeedbackByKey.set(message.key, message);
        renderAll();
      },
      onStatus: ({ connected }) => {
        liveFeedbackConnected = connected;
        updateLiveFeedbackStatus();
      },
    });
    liveFeedbackReceiver.start();
  }
  updateLiveFeedbackStatus();
  renderAll();
}

function reconcileEditorLiveFeedback() {
  const enabled = state.editorLiveFeedback?.enabled === true;
  if (editorLiveFeedbackEnabledInput) editorLiveFeedbackEnabledInput.checked = enabled;
  if (enabled && !liveFeedbackReceiver) {
    setEditorLiveFeedbackEnabled(true);
    return;
  }
  if (!enabled && liveFeedbackReceiver) {
    setEditorLiveFeedbackEnabled(false);
    return;
  }
  updateLiveFeedbackStatus();
}

editorLiveFeedbackEnabledInput?.addEventListener("change", () => {
  history.push();
  setEditorLiveFeedbackEnabled(editorLiveFeedbackEnabledInput.checked);
  markProjectChanged();
});

function updateAlignmentSpacingValue() {
  if (!alignmentSpacingDistanceInput || !alignmentSpacingValue) return;
  alignmentSpacingValue.textContent = `${alignmentSpacingDistanceInput.value} px`;
}

alignmentSpacingDistanceInput?.addEventListener("input", updateAlignmentSpacingValue);
updateAlignmentSpacingValue();

alignmentButtons?.forEach((button) => button.addEventListener("click", () => {
  const selectedIds = selection.getSelectedElementIds();
  if (selectedIds.length < 2) return;
  const spacing = {
    enabled: alignmentSpacingEnabledInput?.checked === true,
    distance: Number(alignmentSpacingDistanceInput?.value),
    page: getCurrentPage(),
  };
  if (!canAlignElements(getCurrentPage().elements, selectedIds, button.dataset.align, spacing)) {
    if (spacing.enabled) {
      alert("Espacement impossible : réduisez l’espacement ou déplacez la sélection dans le canevas.");
    }
    return;
  }
  history.push();
  if (alignElements(getCurrentPage().elements, selectedIds, button.dataset.align, spacing)) {
    markProjectChanged();
    renderAll();
  }
}));

addButtonBtn.addEventListener("click", () => elementsFactory.addButton());
addTitleBtn.addEventListener("click", () => elementsFactory.addTitle());
addLogoBtn.addEventListener("click", () => elementsFactory.addLogo());

deleteButtonBtn.addEventListener("click", () =>
  selection.deleteSelectedElement()
);

sendToBackBtn?.addEventListener("click", () =>
  selection.moveSelectedElementInStack("back")
);
sendBackwardBtn?.addEventListener("click", () =>
  selection.moveSelectedElementInStack("backward")
);
bringForwardBtn?.addEventListener("click", () =>
  selection.moveSelectedElementInStack("forward")
);
bringToFrontBtn?.addEventListener("click", () =>
  selection.moveSelectedElementInStack("front")
);

function hexToRgba(hex, alpha = 1) {
  if (!hex || hex === "transparent") return `rgba(0,0,0,${alpha})`;

  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);

  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

fractionButtons?.forEach((button) => button.addEventListener("click", () => {
  fractionShortcut({ axis: button.dataset.fractionAxis, fraction: button.dataset.fraction });
}));

duplicateButtonBtn.addEventListener("click", () => {
  selection.duplicateSelectedElement();
});

undoBtn.addEventListener("click", () => history.undo());

redoBtn.addEventListener("click", () => history.redo());

document.addEventListener("keydown", (e) => {
  const key = e.key.toLowerCase();

  if (e.ctrlKey && !e.shiftKey && key === "d") {
    e.preventDefault();
    selection.duplicateSelectedElement();
    return;
  }

  if (e.ctrlKey && !e.shiftKey && key === "z") {
    e.preventDefault();
    history.undo();
    return;
  }

  if ((e.ctrlKey && key === "y") || (e.ctrlKey && e.shiftKey && key === "z")) {
    e.preventDefault();
    history.redo();
    return;
  }
});

pagesCtrl.mount();
addPageBtn.addEventListener("click", () => pagesCtrl.addPage());
duplicatePageBtn.addEventListener("click", () => pagesCtrl.duplicatePage());
deletePageBtn.addEventListener("click", () => pagesCtrl.deletePage());

window.addEventListener("resize", () => {
  renderer.updatePageTransform();
});

function init() {
  projectIO.mount();
  assetsGallery.mount();
  pageBindings.mount();
  elementBindings.mount();
  gridZoom.mount();
  reconcileEditorLiveFeedback();
  renderAll();
  drag.mount();
  autosave.mount();
  
  // Sidebar toggle
  let asideCollapsed = false;
  const updateToggleIcon = () => {
    if (inspectorToggle) {
      inspectorToggle.textContent = asideCollapsed ? "▶" : "◀";
    }
  };
  
  const updateTogglePosition = () => {
    if (inspectorToggle) {
      const sidebarWidth = asideCollapsed 
        ? parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width-collapsed') || '40')
        : parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width') || '360');
      inspectorToggle.style.right = (sidebarWidth + 8) + 'px';
    }
  };
  
  if (inspectorToggle && inspectorPanel) {
    inspectorToggle.addEventListener("click", () => {
      asideCollapsed = !asideCollapsed;
      inspectorPanel.classList.toggle("aside-collapsed", asideCollapsed);
      inspectorToggle.classList.toggle("collapsed", asideCollapsed);
      updateToggleIcon();
      updateTogglePosition();
    });
    updateToggleIcon();
    updateTogglePosition();
  }
}

init();

