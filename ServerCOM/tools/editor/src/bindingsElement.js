// src/bindingsElement.js
import { setCompanionViewportEnabled } from "./companionViewport.js";

export function createElementBindings(deps) {
  const {
    // state
    getCurrentPage,
    getSelectedElement,
    getSelectedElementId,
    setSelectedElementId,

    // locks
    isLocked,
    setLocked,

    // history
    pushHistory,

    // render
    renderAll,
    renderer,

    // helpers
    clampSatKey,
    getSatKeyMax,

    // DOM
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
  } = deps;

  function numberOr(value, fallback) {
    const v = Number(value);
    return Number.isFinite(v) ? v : fallback;
  }

  function intOr(value, fallback) {
    const v = parseInt(value, 10);
    return Number.isFinite(v) ? v : fallback;
  }

  function withSelected(mutator) {
    const page = getCurrentPage();
    const el = getSelectedElement();
    if (!el) return;
    pushHistory();
    mutator(el, page);
    renderAll();
  }

  function mountElementsListClick() {
    if (!elementsList) return;

    elementsList.addEventListener("click", (e) => {
      const row = e.target.closest?.(".element-row");
      if (!row) return;
      const id = row.getAttribute("data-id");
      if (!id || id === "(sans id)") return;
      setSelectedElementId(id);
      renderAll();
    });
  }

  function mount() {
    // liste éléments (clic)
    mountElementsListClick();

    // type (si tu l’autorises)
    if (btnTypeInput) {
      btnTypeInput.addEventListener("change", () => {
        withSelected((el) => {
          el.type = btnTypeInput.value || "button";
        });
      });
    }

    // id
    if (btnIdInput) {
      btnIdInput.addEventListener("input", () => {
        withSelected((el, page) => {
          const oldId = el.id;
          const newId = btnIdInput.value.trim() || oldId;

          // éviter collisions
          if (page.elements.some((x) => x !== el && x.id === newId)) {
            return;
          }

          el.id = newId;

          // si locked
          if (isLocked(oldId)) {
            setLocked(oldId, false);
            setLocked(newId, true);
          }

          // selected id
          if (getSelectedElementId() === oldId) setSelectedElementId(newId);
        });
      });
    }

    // label
    if (btnLabelInput) {
      btnLabelInput.addEventListener("input", () => {
        withSelected((el) => {
          el.label = btnLabelInput.value;
        });
      });
    }

    // satKey (button uniquement)
    if (btnSatKeyInput) {
      btnSatKeyInput.addEventListener("input", () => {
        withSelected((el) => {
          if ((el.type || "button") !== "button") return;
          const v = intOr(btnSatKeyInput.value, 0);
          el.satKey = clampSatKey(v);
        });
      });
    }

    if (btnCompanionViewportEnabledInput) {
      btnCompanionViewportEnabledInput.addEventListener("change", () => {
        withSelected((el) => {
          if ((el.type || "button") !== "button") return;
          setCompanionViewportEnabled(
            el,
            btnCompanionViewportEnabledInput.checked
          );
        });
      });
    }

    // pos/size
    if (btnXInput) {
      btnXInput.addEventListener("input", () => {
        withSelected((el) => (el.x = intOr(btnXInput.value, 0)));
      });
    }
    if (btnYInput) {
      btnYInput.addEventListener("input", () => {
        withSelected((el) => (el.y = intOr(btnYInput.value, 0)));
      });
    }
    if (btnWidthInput) {
      btnWidthInput.addEventListener("input", () => {
        withSelected(
          (el) => (el.width = Math.max(20, intOr(btnWidthInput.value, 200)))
        );
      });
    }
    if (btnHeightInput) {
      btnHeightInput.addEventListener("input", () => {
        withSelected(
          (el) => (el.height = Math.max(20, intOr(btnHeightInput.value, 100)))
        );
      });
    }

    // style helpers
    function ensureStyle(el) {
      if (!el.style) el.style = {};
      return el.style;
    }

    if (btnBgColorInput) {
      btnBgColorInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.bgColor = btnBgColorInput.value;
        });
      });
    }

    if (btnBgOpacityInput) {
      btnBgOpacityInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.bgOpacity = Math.max(
            0,
            Math.min(1, numberOr(btnBgOpacityInput.value, 1))
          );
        });
      });
    }

    if (btnTextColorInput) {
      btnTextColorInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.textColor = btnTextColorInput.value;
        });
      });
    }

    if (btnRadiusInput) {
      btnRadiusInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.radius = Math.max(0, numberOr(btnRadiusInput.value, 16));
        });
      });
    }

    if (btnFontSizeInput) {
      btnFontSizeInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.fontSize = Math.max(1, numberOr(btnFontSizeInput.value, 18));
        });
      });
    }

    if (elShadowEnabledInput) {
      elShadowEnabledInput.addEventListener("change", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.shadowEnabled = !!elShadowEnabledInput.checked;
        });
      });
    }

    if (elShadowXInput) {
      elShadowXInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.shadowX = numberOr(elShadowXInput.value, 0);
        });
      });
    }

    if (elShadowYInput) {
      elShadowYInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.shadowY = numberOr(elShadowYInput.value, 4);
        });
      });
    }

    if (elShadowBlurInput) {
      elShadowBlurInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.shadowBlur = Math.max(0, numberOr(elShadowBlurInput.value, 10));
        });
      });
    }

    if (elShadowColorInput) {
      elShadowColorInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.shadowColor = elShadowColorInput.value || "#000000";
        });
      });
    }

    if (elShadowOpacityInput) {
      elShadowOpacityInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.shadowOpacity = Math.max(
            0,
            Math.min(1, numberOr(elShadowOpacityInput.value, 0.6))
          );
        });
      });
    }

    // invisible
    if (btnInvisibleInput) {
      btnInvisibleInput.addEventListener("change", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.invisible = !!btnInvisibleInput.checked;
        });
      });
    }

    // logo imageSrc
    if (btnImageSrcInput) {
      btnImageSrcInput.addEventListener("input", () => {
        withSelected((el) => {
          if ((el.type || "button") !== "logo") return;
          el.imageSrc = btnImageSrcInput.value.trim();
        });
      });
    }

    // locked
    if (btnLockedInput) {
      btnLockedInput.addEventListener("change", () => {
        const el = getSelectedElement();
        if (!el || !el.id) return;
        pushHistory();
        setLocked(el.id, !!btnLockedInput.checked);
        renderAll();
      });
    }

    // navigation
    if (btnNavEnabledInput) {
      btnNavEnabledInput.addEventListener("change", () => {
        withSelected((el) => {
          el.navEnabled = !!btnNavEnabledInput.checked;
        });
      });
    }

    if (btnNavTargetSelect) {
      btnNavTargetSelect.addEventListener("change", () => {
        withSelected((el) => {
          el.navTargetPageId = btnNavTargetSelect.value || "";
        });
      });
    }

    // border
    if (elBorderEnabledInput) {
      elBorderEnabledInput.addEventListener("change", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.borderEnabled = !!elBorderEnabledInput.checked;
        });
      });
    }

    if (elBorderWidthInput) {
      elBorderWidthInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.borderWidth = Math.max(0, intOr(elBorderWidthInput.value, 0));
        });
      });
    }

    if (elBorderColorInput) {
      elBorderColorInput.addEventListener("input", () => {
        withSelected((el) => {
          const s = ensureStyle(el);
          s.borderColor = elBorderColorInput.value;
        });
      });
    }
  }

  return { mount };
}

