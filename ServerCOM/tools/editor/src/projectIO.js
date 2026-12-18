import { normalizeAssetPath } from "./utils.js";
import { normalizeEditorLiveFeedback } from "./editorLiveFeedback.js";

export function normalizeAssetsInProject(json) {
  // pages (nouveau + ancien format)
  const pages = Array.isArray(json.pages)
    ? json.pages
    : json.page
    ? [json.page]
    : [];
  for (const p of pages) {
    if (p && typeof p.backgroundImage === "string") {
      p.backgroundImage = normalizeAssetPath(p.backgroundImage);
    }
    if (Array.isArray(p?.elements)) {
      for (const el of p.elements) {
        if (el?.type === "logo" && typeof el.imageSrc === "string") {
          el.imageSrc = normalizeAssetPath(el.imageSrc);
        }
        if (el?.type === "button" && typeof el?.style?.imageSrc === "string") {
          el.style.imageSrc = normalizeAssetPath(el.style.imageSrc);
        }
      }
    }
  }
  return json;
}

export function createProjectIO(deps) {
  const {
    // DOM
    fileInput,
    importBtn,
    exportBtn,
    localImportBtn,
    localExportBtn,

    // state + helpers
    getState,
    setState,
    defaultPage,
    normalizePage,
    computeValidation,

    // UI state reset
    clearSelectionAndLocksAndZoom, // () => { selectedElementId=null; lockedButtons.clear(); zoomLevel=1; }

    // render
    renderAll,

    // history
    pushHistory,

    // autosave / dirty state hooks
    onAfterImportSuccess,
    onAfterExportSuccess,
    onAfterLoad,
  } = deps;

  async function importFromJsonObject(
    json,
    {
      normalizeAssets = false,
      successMsg = "",
      pushToHistory = true,
      notifyAutosave = true,
    } = {}
  ) {
    if (!json?.meta) {
      alert(
        "Ce fichier ne semble pas être un project.json compatible (meta manquant)."
      );
      return false;
    }

    try {
      if (pushToHistory) pushHistory();

      if (normalizeAssets) normalizeAssetsInProject(json);

      const meta = {
        name: json.meta.name || "Projet",
        version: json.meta.version ?? 1,
      };

      let pages = [];
      if (Array.isArray(json.pages) && json.pages.length > 0) {
        pages = json.pages.map((p, idx) => normalizePage(p, idx));
      } else if (json.page) {
        pages = [normalizePage(json.page, 0)];
      } else {
        pages = [defaultPage()];
      }

      const currentIdFromJson =
        json.currentPageId || (json.page && json.page.id);
      const currentPage =
        pages.find((p) => p.id === currentIdFromJson) || pages[0];

      setState({
        meta,
        surface: json.surface || { cols: 7, rows: 4 },
        keyStateKey:
          typeof json.keyStateKey === "number" &&
          Number.isInteger(json.keyStateKey) &&
          json.keyStateKey >= 0
            ? json.keyStateKey
            : 0,
        editorLiveFeedback: normalizeEditorLiveFeedback(json.editorLiveFeedback),
        page: currentPage,
        pages,
        currentPageId: currentPage.id,
      });

      clearSelectionAndLocksAndZoom();
      renderAll();
      onAfterLoad?.();

      if (notifyAutosave) onAfterImportSuccess?.();
      if (successMsg) alert(successMsg);
      return true;
    } catch (err) {
      console.warn("[projectIO] Import projet impossible.", err);
      alert("Import projet impossible : " + err.message);
      return false;
    }
  }

  function mountImportExport() {
    // bouton "Import"
    if (importBtn && fileInput) {
      importBtn.addEventListener("click", () => {
        fileInput.value = "";
        fileInput.click();
      });
    }

    // import via FileReader
    if (fileInput) {
      fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (e) => {
          try {
            const json = JSON.parse(String(e.target.result));
            importFromJsonObject(json, {
              normalizeAssets: false,
              successMsg: "project.json importé avec succès 👍",
            });
          } catch (err) {
            console.error(err);
            alert("Erreur lors de la lecture du fichier JSON : " + err.message);
          }
        };
        reader.readAsText(file, "utf-8");
      });
    }

    // import local ServerCOM
    if (localImportBtn) {
      localImportBtn.addEventListener("click", async () => {
        try {
          const r = await fetch("/project.json", { cache: "no-store" });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const json = await r.json();
          await importFromJsonObject(json, {
            normalizeAssets: true,
            successMsg: "✅ Projet local (ServerCOM) importé",
          });
        } catch (e) {
          alert("❌ Import local échoué : " + e.message);
        }
      });
    }

    // export (download)
    if (exportBtn) {
      exportBtn.addEventListener("click", () => {
        const issues = computeValidation();
        if (issues.length > 0) {
          const proceed = confirm(
            "Attention : il y a des problèmes dans la page active.\n\nContinuer l'export ?"
          );
          if (!proceed) return;
        }

        const s = getState();
        const exportData = {
          meta: s.meta,
          surface: s.surface,
          keyStateKey:
            typeof s.keyStateKey === "number" &&
            Number.isInteger(s.keyStateKey) &&
            s.keyStateKey >= 0
              ? s.keyStateKey
              : 0,
          editorLiveFeedback: normalizeEditorLiveFeedback(s.editorLiveFeedback),
          pages: (Array.isArray(s.pages) ? s.pages : [s.page]).map((p, idx) =>
            normalizePage(p, idx)
          ),
          currentPageId: s.currentPageId,
        };

        const dataStr = JSON.stringify(exportData, null, 2);
        const blob = new Blob([dataStr], { type: "application/json" });
        const url = URL.createObjectURL(blob);

        const a = document.createElement("a");
        a.href = url;
        a.download = "project.json";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        onAfterExportSuccess?.();
      });
    }

    // export local ServerCOM
    if (localExportBtn) {
      localExportBtn.addEventListener("click", async () => {
        const issues = computeValidation();
        if (issues.length > 0) {
          const proceed = confirm(
            "Attention : il y a des problèmes dans la page active.\n\nContinuer l'export local ?"
          );
          if (!proceed) return;
        }

        const s = getState();
        const exportData = {
          meta: s.meta,
          surface: s.surface,
          keyStateKey:
            typeof s.keyStateKey === "number" &&
            Number.isInteger(s.keyStateKey) &&
            s.keyStateKey >= 0
              ? s.keyStateKey
              : 0,
          editorLiveFeedback: normalizeEditorLiveFeedback(s.editorLiveFeedback),
          pages: (Array.isArray(s.pages) ? s.pages : [s.page]).map((p, idx) =>
            normalizePage(p, idx)
          ),
          currentPageId: s.currentPageId,
        };

        // force chemins assets vers /img/...
        normalizeAssetsInProject(exportData);

        try {
          const r = await fetch("/editor/save-project", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(exportData),
          });
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || "save failed");
          onAfterExportSuccess?.();
          alert("✅ Export local OK : project.json sauvegardé dans ServerCOM");
        } catch (e) {
          alert("❌ Export local échoué : " + e.message);
        }
      });
    }
  }

  function mount() {
    mountImportExport();
  }

  return { mount, importFromJsonObject };
}
