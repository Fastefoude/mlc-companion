// src/render.js
export function createRenderer(deps) {
  const {
    // getters
    getState,
    getCurrentPage,
    getSelectedElement,
    getSelectedElementId,
    getSelectedElementIds = () => [getSelectedElementId()],
    isLocked,
    getZoomLevel,
    getGridEnabled,
    getGridSize,
    getGridLineWidth,
    getGridColor,
    getSatKeyMax,
    clampSatKey,
    getEditorLiveFeedback = () => null,

    // setters / actions
    setPageScale,
    selectElement,

    // DOM
    pageEl,
    canvasWrapper,
    canvasInfo,
    pageSelect,
    elementsList,
    validationContent,

    // sidebar inputs
    ui,

    // helpers
    hexToRgba,
  } = deps;

  function hexToRgbaAlpha(hex, alpha = 0.18) {
    if (typeof hex !== "string" || !hex.startsWith("#")) {
      return `rgba(255,255,255,${alpha})`;
    }
    const h = hex.slice(1);
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function applyGridStyles() {
    const gridEnabled = getGridEnabled();
    const gridSize = getGridSize();
    const gridLineWidth = getGridLineWidth ? getGridLineWidth() : 1;
    const gridColor = getGridColor();

    const sizePx = (gridSize || 20) + "px";
    const lineWidthPx = Math.max(1, gridLineWidth || 1) + "px";
    const color = hexToRgbaAlpha(gridColor, 0.35);

    pageEl.classList.toggle("grid-active", gridEnabled);
    pageEl.style.setProperty("--grid-size", sizePx);
    pageEl.style.setProperty("--grid-line-width", lineWidthPx);
    pageEl.style.setProperty("--grid-color", color);
  }

  function updatePageTransform() {
    const page = getCurrentPage();
    const zoomLevel = getZoomLevel();

    const bw = page.baseWidth || 1920;
    const bh = page.baseHeight || 1080;
    const wrapRect = canvasWrapper.getBoundingClientRect();

    const baseScale = Math.min(wrapRect.width / bw, wrapRect.height / bh);
    const scale = baseScale * zoomLevel;

    setPageScale(scale);

    pageEl.style.width = bw + "px";
    pageEl.style.height = bh + "px";
    pageEl.style.position = "absolute";

    const visualW = bw * scale;
    const visualH = bh * scale;

    const left = Math.max(0, Math.round((wrapRect.width - visualW) / 2));
    const top = Math.max(0, Math.round((wrapRect.height - visualH) / 2));

    pageEl.style.left = left + "px";
    pageEl.style.top = top + "px";

    pageEl.style.transformOrigin = "top left";
    pageEl.style.transform = `scale(${scale})`;

    if (canvasInfo) {
      canvasInfo.textContent = `baseWidth: ${bw}  baseHeight: ${bh}  |  scale: ${scale.toFixed(
        2
      )}  |  zoom: ${(zoomLevel * 100).toFixed(0)}%`;
    }
  }

  function computeValidation() {
    const state = getState();
    const issues = [];
    const maxK = getSatKeyMax();
    const ks = state.keyStateKey;

    if (
      typeof ks !== "number" ||
      !Number.isInteger(ks) ||
      ks < 0 ||
      ks > maxK
    ) {
      issues.push(`keyStateKey ${ks} hors plage (0–${maxK}).`);
    }

    const pages =
      Array.isArray(state.pages) && state.pages.length
        ? state.pages
        : [state.page];

    // unicité syncColor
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

    // unicité satKey sur la page courante
    const satKeyMap = new Map();
    const page = getCurrentPage();
    const SATKEY_MAX = getSatKeyMax();

    page.elements.forEach((el) => {
      if (el.type !== "button") return;
      const id = el.id || "(sans id)";

      if (!el.id) issues.push("Un bouton a un id vide.");

      if (typeof el.satKey !== "number") {
        issues.push(`Bouton ${id} : satKey manquant.`);
      } else {
        const k = el.satKey;
        if (k < 0 || k > SATKEY_MAX) {
          issues.push(
            `Bouton ${id} : satKey ${k} hors plage (0–${SATKEY_MAX}).`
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

  function renderValidation() {
    if (!validationContent) return;
    const issues = computeValidation();
    if (issues.length === 0) {
      validationContent.innerHTML =
        '<span class="validation-ok">Tout est OK ✔</span>';
    } else {
      validationContent.innerHTML = issues
        .map((msg) => `<div class="validation-error">• ${msg}</div>`)
        .join("");
    }
  }

  function renderElementsList() {
    if (!elementsList) return;

    const elems = getCurrentPage().elements;
    if (!elems.length) {
      elementsList.innerHTML =
        '<div class="element-list-empty">Aucun élément.</div>';
      return;
    }

    const selectedId = getSelectedElementId();

    elementsList.innerHTML = elems
      .map((el, index) => {
        const id = el.id || "(sans id)";
        const type = el.type || "button";
        const sk =
          type === "button" && typeof el.satKey === "number"
            ? clampSatKey(el.satKey)
            : "–";
        const label = el.label || "";
        const stackLabel =
          index === 0
            ? "arriere-plan"
            : index === elems.length - 1
            ? "premier plan"
            : `pile ${index + 1}/${elems.length}`;
        const selectedClass = el.id && el.id === selectedId ? " selected" : "";
        return `
          <div class="element-row${selectedClass}" data-id="${id}">
            <div class="element-row-main">${id} <span style="font-size:10px; color:#9ca3af;">[${type}]</span></div>
            <div class="element-row-sub">${stackLabel} • satKey: ${sk}${
          label ? " • " + label : ""
        }</div>
          </div>
        `;
      })
      .join("");
  }

  function renderPagesPanel() {
    if (!pageSelect) return;
    const state = getState();

    const pages =
      Array.isArray(state.pages) && state.pages.length
        ? state.pages
        : [state.page];

    const currentId = state.currentPageId || state.page.id;

    pageSelect.innerHTML = pages
      .map((p) => `<option value="${p.id}">${p.name || p.id}</option>`)
      .join("");

    pageSelect.value = currentId;
  }

  function renderPage() {
    const page = getCurrentPage();
    const selectedId = getSelectedElementId();
    const selectedIds = new Set(getSelectedElementIds());

    // Fond
    pageEl.style.backgroundColor = page.backgroundColor || "#20252b";

    // Cadre
    if (page.frameEnabled) {
      const w = typeof page.frameWidth === "number" ? page.frameWidth : 8;
      const c =
        typeof page.frameColor === "string" && page.frameColor.startsWith("#")
          ? page.frameColor
          : "#ffffff";
      const r = typeof page.frameRadius === "number" ? page.frameRadius : 24;

      pageEl.style.boxShadow = `inset 0 0 0 ${w}px ${c}`;
      pageEl.style.borderRadius = `${r}px`;
      pageEl.style.overflow = "hidden";
    } else {
      pageEl.style.boxShadow = "";
      pageEl.style.borderRadius = "";
      pageEl.style.overflow = "";
    }

    applyGridStyles();

    // Image de fond : elle gagne toujours sur la grille.
    if (page.backgroundImage && page.backgroundImage.trim() !== "") {
      const imageUrl = page.backgroundImage.replace(/"/g, "%22");
      pageEl.style.backgroundImage = `url("${imageUrl}")`;
      pageEl.style.backgroundSize = "cover";
      pageEl.style.backgroundPosition = "center center";
      pageEl.style.backgroundRepeat = "no-repeat";
    } else {
      pageEl.style.backgroundImage = "";
      pageEl.style.backgroundSize = "";
      pageEl.style.backgroundPosition = "";
      pageEl.style.backgroundRepeat = "";
    }

    // Rendu éléments
    pageEl.innerHTML = "";

    page.elements.forEach((el) => {
      const type = el.type || "button";
      const btn = document.createElement("div");
      btn.className = "button-elem";
      btn.dataset.id = el.id;

      if (selectedIds.has(el.id)) btn.classList.add("selected");
      if (isLocked(el.id)) btn.classList.add("locked");

      const style = el.style || {};
      btn.style.left = (el.x || 0) + "px";
      btn.style.top = (el.y || 0) + "px";
      btn.style.width = (el.width || 200) + "px";
      btn.style.height = (el.height || 100) + "px";

      btn.style.borderRadius =
        type === "logo" ? "0px" : (style.radius ?? 16) + "px";
      btn.style.fontSize = (style.fontSize ?? 18) + "px";

      btn.style.position = "absolute";
      btn.style.display = "flex";
      btn.style.alignItems = "center";
      btn.style.justifyContent = "center";
      btn.style.userSelect = "none";
      btn.style.boxSizing = "border-box";
      btn.style.cursor = isLocked(el.id) ? "default" : "move";

      if (type === "logo") {
        btn.style.background = "transparent";
        btn.textContent = "";

        const img = document.createElement("img");
        img.src = el.imageSrc || "";
        img.alt = "";
        img.draggable = false;
        img.style.width = "100%";
        img.style.height = "100%";
        img.style.objectFit = "contain";
        img.style.pointerEvents = "none";
        img.style.opacity = String(style.bgOpacity ?? 1);

        btn.appendChild(img);
      } else {
        const bgHex = (style.bgColor || "#444444").toLowerCase();
        const bgOpacity =
          typeof style.bgOpacity === "number" ? style.bgOpacity : 1;
        const isInvisibleButton = type === "button" && !!style.invisible;

        if (isInvisibleButton && bgHex === "#ffffff") {
          btn.style.background = "rgba(255,255,255,0)";
        } else {
          btn.style.background = hexToRgba(bgHex, bgOpacity);
        }

        btn.style.color = style.textColor || "#ffffff";
        const liveFeedback = type === "button" ? getEditorLiveFeedback(el.satKey) : null;
        if (liveFeedback?.color) btn.style.background = String(liveFeedback.color);
        if (liveFeedback?.textColor) btn.style.color = String(liveFeedback.textColor);
        if (liveFeedback?.textBase64) {
          try { btn.textContent = atob(liveFeedback.textBase64); } catch { btn.textContent = liveFeedback.textBase64; }
        }
        btn.textContent = btn.textContent || el.label || (type === "label" ? "Titre" : "");
        if (type === "button" && el.companionViewport?.enabled === true) {
          const badge = document.createElement("span");
          badge.textContent = "LIVE COMPANION";
          badge.style.position = "absolute";
          badge.style.right = "8px";
          badge.style.bottom = "8px";
          badge.style.padding = "3px 6px";
          badge.style.borderRadius = "999px";
          badge.style.background = "#16a34a";
          badge.style.color = "#ffffff";
          badge.style.fontSize = "10px";
          badge.style.fontWeight = "700";
          badge.style.pointerEvents = "none";
          btn.appendChild(badge);
        }
      }

      const borderAllowed = type === "button" || type === "label";
      if (borderAllowed && style.borderEnabled) {
        const bw =
          typeof style.borderWidth === "number" ? style.borderWidth : 2;
        const bc =
          typeof style.borderColor === "string" ? style.borderColor : "#ffffff";
        btn.style.border = `${bw}px solid ${bc}`;
      } else {
        btn.style.border = "none";
      }

      const shadowEnabled =
        style.shadowEnabled !== false &&
        !(type === "button" && !!style.invisible);
      if (shadowEnabled) {
        const shadowX = typeof style.shadowX === "number" ? style.shadowX : 0;
        const shadowY = typeof style.shadowY === "number" ? style.shadowY : 4;
        const shadowBlur =
          typeof style.shadowBlur === "number" ? style.shadowBlur : 10;
        const shadowColor = style.shadowColor || "#000000";
        const shadowOpacity =
          typeof style.shadowOpacity === "number" ? style.shadowOpacity : 0.6;
        btn.style.boxShadow = `${shadowX}px ${shadowY}px ${shadowBlur}px ${hexToRgba(
          shadowColor,
          shadowOpacity
        )}`;
      } else {
        btn.style.boxShadow = "none";
      }

      const resizeHandle = document.createElement("span");
      resizeHandle.className = "resize-handle";
      resizeHandle.setAttribute("aria-hidden", "true");
      btn.appendChild(resizeHandle);

      // La sélection est gérée au mousedown par le contrôleur de glisser-déposer.
      // Aucun handler click : un Ctrl-clic ne doit pas annuler la multi-sélection.

      pageEl.appendChild(btn);
    });

    pageEl.addEventListener("mousedown", (e) => {
      if (e.target === pageEl) selectElement(null);
    });

    renderPagesPanel();
    updatePageTransform();
    renderValidation();
    renderElementsList();
  }

  function updateSidebar() {
    const state = getState();
    const page = getCurrentPage();
    const el = getSelectedElement();

    // ---- Affichage des panels (CSS .element-panel.active) ----
    if (ui.buttonFields) {
      ui.buttonFields.classList.remove(
        "element-type-button",
        "element-type-label",
        "element-type-logo"
      );

      const panels = ui.buttonFields.querySelectorAll(".element-panel");
      panels.forEach((p) => p.classList.remove("active"));

      if (!el) {
        // aucun élément sélectionné
        const nonePanel = ui.buttonFields.querySelector('[data-panel="none"]');
        if (nonePanel) nonePanel.classList.add("active");
      } else {
        // commun
        const commonPanel = ui.buttonFields.querySelector(
          '[data-panel="common"]'
        );
        if (commonPanel) commonPanel.classList.add("active");

        // spécifique au type
        const t = el.type || "button";
        ui.buttonFields.classList.add(`element-type-${t}`);
        const typePanel = ui.buttonFields.querySelector(`[data-panel="${t}"]`);
        if (typePanel) typePanel.classList.add("active");
      }
    }

    // Project
    if (ui.keyStateKeyInput)
      ui.keyStateKeyInput.value = String(state.keyStateKey ?? 0);
    if (ui.surfaceColsInput)
      ui.surfaceColsInput.value = state.surface?.cols ?? 7;
    if (ui.surfaceRowsInput)
      ui.surfaceRowsInput.value = state.surface?.rows ?? 4;
    if (ui.metaNameInput) ui.metaNameInput.value = state.meta?.name || "";

    // Page
    if (ui.pageIdInput) ui.pageIdInput.value = page.id || "";
    if (ui.pageNameInput) ui.pageNameInput.value = page.name || "";
    if (ui.baseWidthInput) ui.baseWidthInput.value = page.baseWidth || 1920;
    if (ui.baseHeightInput) ui.baseHeightInput.value = page.baseHeight || 1080;
    if (ui.pageSyncColorInput)
      ui.pageSyncColorInput.value = page.syncColor || "#000000";
    if (ui.backgroundColorInput)
      ui.backgroundColorInput.value = page.backgroundColor || "#20252b";
    if (ui.backgroundImageInput)
      ui.backgroundImageInput.value = page.backgroundImage || "";

    // ---- Element config ----
    if (ui.buttonFields) ui.buttonFields.style.display = "";

    if (ui.noSelectionLabel) {
      ui.noSelectionLabel.textContent = el ? el.id : "Aucun";
    }

    if (!el) {
      // reset champs élément (optionnel mais évite valeurs fantômes)
      if (ui.btnTypeInput) ui.btnTypeInput.value = "";
      if (ui.btnIdInput) ui.btnIdInput.value = "";
      if (ui.btnLabelInput) ui.btnLabelInput.value = "";
      if (ui.btnSatKeyInput) ui.btnSatKeyInput.value = "";
      if (ui.btnCompanionViewportEnabledInput)
        ui.btnCompanionViewportEnabledInput.checked = false;
      if (ui.btnXInput) ui.btnXInput.value = "";
      if (ui.btnYInput) ui.btnYInput.value = "";
      if (ui.btnWidthInput) ui.btnWidthInput.value = "";
      if (ui.btnHeightInput) ui.btnHeightInput.value = "";
      if (ui.btnBgColorInput) ui.btnBgColorInput.value = "#444444";
      if (ui.btnBgOpacityInput) ui.btnBgOpacityInput.value = "1";
      if (ui.btnTextColorInput) ui.btnTextColorInput.value = "#ffffff";
      if (ui.btnRadiusInput) ui.btnRadiusInput.value = "";
      if (ui.btnFontSizeInput) ui.btnFontSizeInput.value = "";
      if (ui.elShadowEnabledInput) ui.elShadowEnabledInput.checked = false;
      if (ui.elShadowXInput) ui.elShadowXInput.value = "0";
      if (ui.elShadowYInput) ui.elShadowYInput.value = "4";
      if (ui.elShadowBlurInput) ui.elShadowBlurInput.value = "10";
      if (ui.elShadowColorInput) ui.elShadowColorInput.value = "#000000";
      if (ui.elShadowOpacityInput) ui.elShadowOpacityInput.value = "0.6";
      if (ui.btnImageSrcInput) ui.btnImageSrcInput.value = "";
      if (ui.btnLockedInput) ui.btnLockedInput.checked = false;
      if (ui.btnInvisibleInput) ui.btnInvisibleInput.checked = false;
      if (ui.btnNavEnabledInput) ui.btnNavEnabledInput.checked = false;
      if (ui.btnNavTargetSelect)
        ui.btnNavTargetSelect.innerHTML = '<option value="">(aucune)</option>';
      if (ui.elBorderEnabledInput) ui.elBorderEnabledInput.checked = false;
      if (ui.elBorderWidthInput) ui.elBorderWidthInput.value = "0";
      if (ui.elBorderColorInput) ui.elBorderColorInput.value = "#ffffff";
      return;
    }

    // valeurs élément
    const type = el.type || "button";
    const s = el.style || {};

    if (ui.btnTypeInput) ui.btnTypeInput.value = type;
    if (ui.btnIdInput) ui.btnIdInput.value = el.id || "";
    if (ui.btnLabelInput) ui.btnLabelInput.value = el.label || "";
    if (ui.btnXInput) ui.btnXInput.value = String(el.x ?? 0);
    if (ui.btnYInput) ui.btnYInput.value = String(el.y ?? 0);
    if (ui.btnWidthInput) ui.btnWidthInput.value = String(el.width ?? 200);
    if (ui.btnHeightInput) ui.btnHeightInput.value = String(el.height ?? 100);

    // bouton uniquement
    if (ui.btnSatKeyInput) {
      ui.btnSatKeyInput.value =
        type === "button" && typeof el.satKey === "number"
          ? String(clampSatKey(el.satKey))
          : "";
    }

    if (ui.btnCompanionViewportEnabledInput) {
      ui.btnCompanionViewportEnabledInput.checked =
        type === "button" && el.companionViewport?.enabled === true;
    }

    if (ui.btnBgColorInput) ui.btnBgColorInput.value = s.bgColor || "#444444";
    if (ui.btnBgOpacityInput)
      ui.btnBgOpacityInput.value = String(s.bgOpacity ?? 1);
    if (ui.btnTextColorInput)
      ui.btnTextColorInput.value = s.textColor || "#ffffff";
    if (ui.btnRadiusInput)
      ui.btnRadiusInput.value = String(s.radius ?? (type === "label" ? 0 : 16));
    if (ui.btnFontSizeInput)
      ui.btnFontSizeInput.value = String(
        s.fontSize ?? (type === "label" ? 32 : 20)
      );
    if (ui.elShadowEnabledInput)
      ui.elShadowEnabledInput.checked = s.shadowEnabled !== false;
    if (ui.elShadowXInput)
      ui.elShadowXInput.value = String(
        typeof s.shadowX === "number" ? s.shadowX : 0
      );
    if (ui.elShadowYInput)
      ui.elShadowYInput.value = String(
        typeof s.shadowY === "number" ? s.shadowY : 4
      );
    if (ui.elShadowBlurInput)
      ui.elShadowBlurInput.value = String(
        typeof s.shadowBlur === "number" ? s.shadowBlur : 10
      );
    if (ui.elShadowColorInput)
      ui.elShadowColorInput.value = s.shadowColor || "#000000";
    if (ui.elShadowOpacityInput)
      ui.elShadowOpacityInput.value = String(
        typeof s.shadowOpacity === "number" ? s.shadowOpacity : 0.6
      );

    if (ui.btnInvisibleInput) ui.btnInvisibleInput.checked = !!s.invisible;

    // logo: imageSrc
    if (ui.btnImageSrcInput) {
      ui.btnImageSrcInput.value = type === "logo" ? el.imageSrc || "" : "";
    }

    // locked
    if (ui.btnLockedInput) ui.btnLockedInput.checked = isLocked(el.id);

    // nav
    if (ui.btnNavEnabledInput) ui.btnNavEnabledInput.checked = !!el.navEnabled;

    // nav targets
    if (ui.btnNavTargetSelect) {
      const state = getState();
      const pages =
        Array.isArray(state.pages) && state.pages.length
          ? state.pages
          : [state.page];

      ui.btnNavTargetSelect.innerHTML =
        '<option value="">(aucune)</option>' +
        pages
          .map((p) => `<option value="${p.id}">${p.name || p.id}</option>`)
          .join("");

      ui.btnNavTargetSelect.value = el.navTargetPageId || "";
    }

    // border (button/label uniquement)
    const borderAllowed = type === "button" || type === "label";
    if (ui.elBorderEnabledInput)
      ui.elBorderEnabledInput.checked = borderAllowed
        ? !!s.borderEnabled
        : false;
    if (ui.elBorderWidthInput)
      ui.elBorderWidthInput.value = String(
        borderAllowed ? s.borderWidth ?? 0 : 0
      );
    if (ui.elBorderColorInput)
      ui.elBorderColorInput.value = borderAllowed
        ? s.borderColor || "#ffffff"
        : "#ffffff";

    // Selection label
    if (ui.noSelectionLabel)
      ui.noSelectionLabel.textContent = el ? el.id : "Aucun";
    // (le reste des champs “element panels” on le gardera dans main.js pour l’instant si tu veux faire étape 3 light)
  }

  return {
    renderPage,
    updateSidebar,
    renderValidation,
    renderElementsList,
    renderPagesPanel,
    updatePageTransform,
    applyGridStyles,
  };
}
