const AUTOSAVE_KEY = "editor_autosave_current_project";
const AUTOSAVE_VERSION = 1;
const DEFAULT_DEBOUNCE_MS = 1000;

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isStorageAvailable() {
  try {
    return typeof window !== "undefined" && !!window.localStorage;
  } catch (err) {
    console.warn("[autosave] localStorage indisponible.", err);
    return false;
  }
}

export function saveAutosave(payload) {
  if (!isStorageAvailable()) return false;

  try {
    window.localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn("[autosave] Sauvegarde locale impossible.", err);
    return false;
  }
}

export function loadAutosave() {
  if (!isStorageAvailable()) return null;

  try {
    const raw = window.localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (err) {
    console.warn("[autosave] Lecture autosave impossible.", err);
    return null;
  }
}

export function clearAutosave() {
  if (!isStorageAvailable()) return false;

  try {
    window.localStorage.removeItem(AUTOSAVE_KEY);
    return true;
  } catch (err) {
    console.warn("[autosave] Suppression autosave impossible.", err);
    return false;
  }
}

export function hasAutosave() {
  return !!loadAutosave();
}

function isValidAutosave(payload) {
  if (!payload || payload.version !== AUTOSAVE_VERSION) return false;
  if (!payload.savedAt || Number.isNaN(Date.parse(payload.savedAt))) {
    return false;
  }

  const project = payload.project;
  if (!project || typeof project !== "object") return false;
  if (!project.meta || typeof project.meta !== "object") return false;

  const hasPages = Array.isArray(project.pages) && project.pages.length > 0;
  return hasPages || !!project.page;
}

export function scheduleAutosave(saveNow, delay = DEFAULT_DEBOUNCE_MS) {
  let timer = null;

  return function schedule() {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      saveNow();
    }, delay);
  };
}

export function createAutosaveController(deps) {
  const {
    getProject,
    restoreProject,
    renderAll,
    debounceMs = DEFAULT_DEBOUNCE_MS,
  } = deps;

  let hasUnsavedChanges = false;
  let lastSavedAt = null;

  function buildPayload() {
    return {
      version: AUTOSAVE_VERSION,
      savedAt: new Date().toISOString(),
      project: cloneJson(getProject()),
      currentPageId: getProject().currentPageId || "",
      meta: {
        source: "autosave",
        appVersion: "offline-editor",
      },
    };
  }

  function saveNow() {
    let payload;
    try {
      payload = buildPayload();
    } catch (err) {
      console.warn("[autosave] Etat projet non serializable.", err);
      return false;
    }

    const ok = saveAutosave(payload);
    if (ok) lastSavedAt = payload.savedAt;
    return ok;
  }

  const schedule = scheduleAutosave(saveNow, debounceMs);

  function markChanged() {
    hasUnsavedChanges = true;
    schedule();
  }

  function markSaved({ clear = true } = {}) {
    hasUnsavedChanges = false;
    if (clear) clearAutosave();
  }

  function getHasUnsavedChanges() {
    return hasUnsavedChanges;
  }

  function getLastSavedAt() {
    return lastSavedAt;
  }

  function loadValidAutosave() {
    const payload = loadAutosave();
    if (!isValidAutosave(payload)) return null;
    return payload;
  }

  function createRestoreBanner(payload) {
    const existing = document.getElementById("autosaveRestoreBanner");
    if (existing) existing.remove();

    const banner = document.createElement("div");
    banner.id = "autosaveRestoreBanner";
    banner.className = "autosave-banner";

    const savedDate = new Date(payload.savedAt);
    const label = Number.isNaN(savedDate.getTime())
      ? "un travail local"
      : savedDate.toLocaleString();

    banner.innerHTML = `
      <div>
        <strong>Travail non exporté détecté</strong>
        <span>Dernière sauvegarde locale : ${label}</span>
      </div>
      <div class="autosave-banner-actions">
        <button class="btn" type="button" data-autosave-restore>Restaurer</button>
        <button class="btn" type="button" data-autosave-ignore>Ignorer</button>
      </div>
    `;

    banner
      .querySelector("[data-autosave-restore]")
      ?.addEventListener("click", async () => {
        try {
          const ok = await restoreProject(payload.project);
          if (ok === false) return;
          hasUnsavedChanges = true;
          saveNow();
          renderAll?.();
          banner.remove();
        } catch (err) {
          console.warn("[autosave] Restauration autosave impossible.", err);
        }
      });

    banner
      .querySelector("[data-autosave-ignore]")
      ?.addEventListener("click", () => {
        clearAutosave();
        banner.remove();
      });

    document.body.prepend(banner);
  }

  function promptRestoreIfNeeded() {
    const payload = loadValidAutosave();
    if (!payload) return false;

    createRestoreBanner(payload);
    return true;
  }

  function mountBeforeUnload() {
    window.addEventListener("beforeunload", (event) => {
      if (!hasUnsavedChanges) return;
      saveNow();
      event.preventDefault();
      event.returnValue = "";
    });

    window.addEventListener("pagehide", () => {
      if (hasUnsavedChanges) saveNow();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && hasUnsavedChanges) {
        saveNow();
      }
    });
  }

  function mount() {
    mountBeforeUnload();
    promptRestoreIfNeeded();
  }

  return {
    mount,
    markChanged,
    markSaved,
    saveNow,
    loadValidAutosave,
    promptRestoreIfNeeded,
    getHasUnsavedChanges,
    getLastSavedAt,
    clearAutosave,
  };
}
