// src/elementsFactory.js
import { pickHex, clamp } from "./utils.js";

export function createElementsFactory(deps) {
  const {
    getState,
    getCurrentPage,
    pushHistory,
    renderAll,
    selectId, // (id) => selection.setSelectedElementId(id)
    getCanvasCenterPosition, // (w,h) => {x,y}
    SATKEY_MIN,
    clampSatKey,
    getSatKeyMax,
  } = deps;

  // ================================
  // IDs uniques global projet : pageId__localId
  // ================================
  function makeGlobalElementId(pageId, localId) {
    const pid =
      typeof pageId === "string" && pageId.trim() ? pageId.trim() : "page";
    const lid =
      typeof localId === "string" && localId.trim() ? localId.trim() : "el";
    return `${pid}__${lid}`;
  }

  function isGlobalElementId(id) {
    return typeof id === "string" && id.includes("__");
  }

  function ensureGlobalElementId(pageId, elId) {
    if (typeof elId !== "string" || !elId.trim())
      return makeGlobalElementId(pageId, "el");
    return isGlobalElementId(elId) ? elId : makeGlobalElementId(pageId, elId);
  }

  function getNextFreeSatKey() {
    const page = getCurrentPage();
    const used = new Set(
      page.elements
        .filter((el) => el.type === "button")
        .map((el) =>
          typeof el.satKey === "number" ? clampSatKey(el.satKey) : null
        )
        .filter((v) => v !== null)
    );

    const maxK = getSatKeyMax();
    for (let k = SATKEY_MIN; k <= maxK; k++) {
      if (!used.has(k)) return k;
    }
    return null;
  }

  function addButton() {
    const freeKey = getNextFreeSatKey();
    if (freeKey === null) {
      const maxK = getSatKeyMax();
      alert(
        "Impossible d'ajouter un bouton : tous les satKey de " +
          SATKEY_MIN +
          " à " +
          maxK +
          " sont déjà utilisés (pour cette page)."
      );
      return;
    }

    pushHistory();

    const page = getCurrentPage();
    const idx = page.elements.length;
    const newId = makeGlobalElementId(page.id, "btn_" + (idx + 1));
    const pos = getCanvasCenterPosition(200, 100);

    const btn = {
      id: newId,
      type: "button",
      label: "Bouton " + (idx + 1),
      satKey: freeKey,
      x: pos.x + idx * 20,
      y: pos.y + idx * 20,
      width: 200,
      height: 100,
      navEnabled: false,
      navTargetPageId: "",
      imageSrc: "",
      style: {
        bgColor: "#444444",
        textColor: "#ffffff",
        invisible: false,
        radius: 16,
        fontSize: 20,
        bgOpacity: 1,
        shadowEnabled: true,
        shadowX: 0,
        shadowY: 4,
        shadowBlur: 10,
        shadowColor: "#000000",
        shadowOpacity: 0.6,
        borderEnabled: false,
        borderWidth: 0,
        borderColor: "#ffffff",
      },
    };

    page.elements.push(btn);
    selectId(newId);
    renderAll();
  }

  function addTitle() {
    pushHistory();

    const page = getCurrentPage();
    const idx = page.elements.length;
    const newId = makeGlobalElementId(page.id, "title_" + (idx + 1));

    const title = {
      id: newId,
      type: "label",
      label: "Titre",
      width: 400,
      height: 60,
      ...getCanvasCenterPosition(400, 60),
      imageSrc: "",
      style: {
        bgColor: "#0f172a",
        bgOpacity: 1,
        textColor: "#ffffff",
        radius: 0,
        fontSize: 32,
        shadowEnabled: true,
        shadowX: 0,
        shadowY: 4,
        shadowBlur: 10,
        shadowColor: "#000000",
        shadowOpacity: 0.6,
        borderEnabled: false,
        borderWidth: 0,
        borderColor: "#ffffff",
      },
    };

    page.elements.push(title);
    selectId(newId);
    renderAll();
  }

  function addLogo() {
    pushHistory();

    const page = getCurrentPage();
    const idx = page.elements.length;
    const newId = makeGlobalElementId(page.id, "logo_" + (idx + 1));

    const pos = getCanvasCenterPosition(150, 80);

    const logo = {
      id: newId,
      type: "logo",
      label: "",
      imageSrc: "/img/logo.png",
      x: pos.x,
      y: pos.y,
      width: 150,
      height: 80,
      navEnabled: false,
      navTargetPageId: "",
      style: {
        bgOpacity: 1,
        shadowEnabled: true,
        shadowX: 0,
        shadowY: 4,
        shadowBlur: 10,
        shadowColor: "#000000",
        shadowOpacity: 0.6,
      },
    };

    page.elements.push(logo);
    selectId(newId);
    renderAll();
  }

  return {
    // exposed for normalizePage usage
    makeGlobalElementId,
    ensureGlobalElementId,
    isGlobalElementId,

    // element creation
    addButton,
    addTitle,
    addLogo,
  };
}
