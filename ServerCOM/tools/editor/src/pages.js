// src/pages.js

export function createPagesController(deps) {
  const {
    // state
    getState,
    setState,

    // UI state
    setSelectedElementId,
    clearLockedButtons,

    // rendering
    renderAll, // () => { renderer.renderPage(); renderer.updateSidebar(); }

    // history
    pushHistory,

    // dom
    pageSelect,

    // helpers
    defaultPage,

    // optional hooks
    onAfterChange,
  } = deps;

  function getPages() {
    const s = getState();
    if (Array.isArray(s.pages) && s.pages.length) return s.pages;
    return s.page ? [s.page] : [];
  }

  function setCurrentPageById(id) {
    const s = getState();
    const pages = getPages();
    const page = pages.find((p) => p.id === id);
    if (!page) return;

    // ⚠️ on respecte ton modèle actuel (state.page pointe sur la page courante)
    s.page = page;
    s.currentPageId = page.id;

    setSelectedElementId(null);
    clearLockedButtons();
    renderAll();
    onAfterChange?.();
  }

  function addPage() {
    pushHistory();

    const s = getState();
    const pages = getPages();
    const current = s.page || pages[0] || defaultPage();

    const idx = pages.length;
    let newId = "page_" + (idx + 1);
    while (pages.some((p) => p.id === newId)) {
      newId = ("page_" + Math.random() * 1000000) | 0;
      newId = String(newId);
    }

    const newPage = {
      id: newId,
      name: "Page " + (idx + 1),
      baseWidth: current.baseWidth,
      baseHeight: current.baseHeight,
      backgroundColor: current.backgroundColor,
      backgroundImage: "",
      elements: [],
      // champs optionnels présents dans normalizePage/render
      syncColor: current.syncColor || "#000000",
      frameEnabled: !!current.frameEnabled,
      frameWidth:
        typeof current.frameWidth === "number" ? current.frameWidth : 8,
      frameColor: current.frameColor || "#ffffff",
      frameRadius:
        typeof current.frameRadius === "number" ? current.frameRadius : 24,
    };

    // s.pages existe déjà chez toi
    s.pages.push(newPage);
    s.page = newPage;
    s.currentPageId = newPage.id;

    setSelectedElementId(null);
    clearLockedButtons();
    renderAll();
    onAfterChange?.();
  }

  function duplicatePage() {
    const s = getState();
    const pages = getPages();
    const current = s.page;
    if (!current) return;

    pushHistory();

    let baseId = current.id || "page";
    let newId = baseId + "_copy";
    let counter = 1;
    while (pages.some((p) => p.id === newId)) {
      newId = baseId + "_copy" + counter;
      counter++;
    }

    const clone = JSON.parse(JSON.stringify(current));
    clone.id = newId;
    clone.name = (current.name || current.id || "Page") + " (copie)";

    s.pages.push(clone);
    s.page = clone;
    s.currentPageId = clone.id;

    setSelectedElementId(null);
    clearLockedButtons();
    renderAll();
    onAfterChange?.();
  }

  function deletePage() {
    const s = getState();
    const pages = getPages();
    if (!pages || pages.length <= 1) {
      alert("Impossible de supprimer : il doit rester au moins une page.");
      return;
    }

    const current = s.page;
    if (!current) return;

    const ok = confirm(
      `Supprimer la page "${
        current.name || current.id
      }" ? Cette action est définitive.`
    );
    if (!ok) return;

    pushHistory();

    s.pages = pages.filter((p) => p.id !== current.id);
    const newCurrent = s.pages[0];
    s.page = newCurrent;
    s.currentPageId = newCurrent.id;

    setSelectedElementId(null);
    clearLockedButtons();
    renderAll();
    onAfterChange?.();
  }

  function mount() {
    if (!pageSelect) return;
    pageSelect.addEventListener("change", () => {
      const id = pageSelect.value;
      setCurrentPageById(id);
    });
  }

  return {
    mount,
    setCurrentPageById,
    addPage,
    duplicatePage,
    deletePage,
  };
}
