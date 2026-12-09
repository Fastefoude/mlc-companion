function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(new Error("Lecture fichier échouée"));
    r.onload = () => resolve(String(r.result));
    r.readAsDataURL(file);
  });
}

function assetPathFromFile(file) {
  if (!file) return "";
  if (typeof file.path === "string" && file.path) return file.path;
  if (typeof file.url === "string" && file.url) return file.url;
  return file.name ? `/img/${file.name}` : "";
}

export function createAssetsGallery(deps) {
  const {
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
    getSelectedElement,
    pushHistory,
    renderAll,
  } = deps;

  let mode = "manage";
  let actionLabel = "Utiliser";
  let onChoose = null;
  let files = [];
  let filter = "";

  function close() {
    if (!assetGalleryModal) return;
    assetGalleryModal.hidden = true;
    mode = "manage";
    actionLabel = "Utiliser";
    onChoose = null;
  }

  function filteredFiles() {
    const q = filter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((file) => {
      const path = assetPathFromFile(file).toLowerCase();
      const name = String(file.name || "").toLowerCase();
      return name.includes(q) || path.includes(q);
    });
  }

  function render() {
    if (!assetGalleryGrid) return;
    const visibleFiles = filteredFiles();

    if (!visibleFiles.length) {
      assetGalleryGrid.innerHTML = "";
      if (assetGalleryEmpty) {
        assetGalleryEmpty.hidden = false;
        assetGalleryEmpty.textContent = files.length
          ? "Aucune image ne correspond à la recherche."
          : "Aucune image disponible.";
      }
      return;
    }

    if (assetGalleryEmpty) assetGalleryEmpty.hidden = true;

    assetGalleryGrid.innerHTML = visibleFiles
      .map((file) => {
        const path = assetPathFromFile(file);
        const name = file.name || path;
        const escapedPath = escapeHtml(path);
        const escapedName = escapeHtml(name);
        const primaryText =
          mode === "manage" ? "Copier chemin" : escapeHtml(actionLabel);

        return `
          <article class="asset-gallery-item" data-path="${escapedPath}" data-name="${escapedName}">
            <img class="asset-gallery-thumb" src="${escapedPath}" alt="">
            <div class="asset-gallery-name" title="${escapedName}">${escapedName}</div>
            <div class="asset-gallery-path" title="${escapedPath}">${escapedPath}</div>
            <div class="asset-gallery-actions">
              <button class="btn asset-gallery-use" type="button">${primaryText}</button>
              <button class="btn btn-danger asset-gallery-delete" type="button">Supprimer</button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  async function refresh() {
    if (!assetGalleryGrid) return;
    if (assetGalleryEmpty) assetGalleryEmpty.hidden = true;
    assetGalleryGrid.innerHTML = '<div class="hint">Chargement...</div>';

    try {
      const r = await fetch("/editor/list-img", { cache: "no-store" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "list failed");
      files = Array.isArray(j.files) ? j.files : [];
      render();
    } catch (e) {
      files = [];
      assetGalleryGrid.innerHTML = "";
      if (assetGalleryEmpty) {
        assetGalleryEmpty.hidden = false;
        assetGalleryEmpty.textContent =
          "Impossible de charger la galerie : " + e.message;
      }
    }
  }

  function open({ title, nextMode = "manage", nextActionLabel, nextOnChoose }) {
    if (!assetGalleryModal || !assetGalleryGrid) {
      alert("Galerie indisponible dans cette page.");
      return;
    }

    mode = nextMode;
    actionLabel = nextActionLabel || "Utiliser";
    onChoose = nextOnChoose || null;
    filter = "";
    if (assetGallerySearchInput) assetGallerySearchInput.value = "";
    if (assetGalleryTitle) assetGalleryTitle.textContent = title;
    assetGalleryModal.hidden = false;
    refresh();
  }

  function openManage() {
    open({
      title: "Gestion des images",
      nextMode: "manage",
      nextActionLabel: "Copier chemin",
    });
  }

  function openChooseBackground() {
    open({
      title: "Choisir une image de fond",
      nextMode: "choose",
      nextActionLabel: "Utiliser comme fond",
      nextOnChoose: (path) => {
        const page = getCurrentPage?.();
        if (!page) return;
        pushHistory();
        page.backgroundImage = path;
        renderAll();
        close();
      },
    });
  }

  function openChooseLogo() {
    const el = getSelectedElement?.();
    if (!el || (el.type || "button") !== "logo") {
      alert("Sélectionne un logo avant de choisir une image.");
      return;
    }

    open({
      title: "Choisir une image de logo",
      nextMode: "choose",
      nextActionLabel: "Utiliser comme logo",
      nextOnChoose: (path) => {
        pushHistory();
        el.imageSrc = path;
        renderAll();
        close();
      },
    });
  }

  async function uploadSelectedFiles() {
    const selectedFiles = Array.from(uploadImgInput?.files || []);
    if (!selectedFiles.length) return;

    try {
      for (const file of selectedFiles) {
        const dataUrl = await fileToDataUrl(file);
        const r = await fetch("/editor/upload-asset", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, dataUrl }),
        });
        const j = await r.json();
        if (!j.ok) throw new Error(j.error || "upload failed");
      }
      await refresh();
    } catch (e) {
      alert("Upload image échoué : " + e.message);
    } finally {
      if (uploadImgInput) uploadImgInput.value = "";
    }
  }

  async function deleteAsset(name) {
    if (!name) return;
    const ok = confirm(`Supprimer définitivement "${name}" ?`);
    if (!ok) return;

    try {
      const r = await fetch("/editor/delete-asset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "delete failed");
      await refresh();
    } catch (e) {
      alert("Suppression image échouée : " + e.message);
    }
  }

  async function copyAssetPath(path) {
    try {
      await navigator.clipboard.writeText(path);
    } catch (_) {
      window.prompt("Chemin de l'image :", path);
    }
  }

  function mount() {
    galleryBtn?.addEventListener("click", openManage);
    chooseBackgroundImageBtn?.addEventListener("click", openChooseBackground);
    chooseLogoImageBtn?.addEventListener("click", openChooseLogo);

    assetGalleryCloseBtn?.addEventListener("click", close);
    assetGalleryRefreshBtn?.addEventListener("click", refresh);
    assetGalleryUploadBtn?.addEventListener("click", () =>
      uploadImgInput?.click()
    );
    uploadImgInput?.addEventListener("change", uploadSelectedFiles);

    assetGallerySearchInput?.addEventListener("input", () => {
      filter = assetGallerySearchInput.value || "";
      render();
    });

    assetGalleryModal?.addEventListener("click", (e) => {
      if (e.target?.matches?.("[data-asset-gallery-close]")) close();
    });

    assetGalleryGrid?.addEventListener("click", (e) => {
      const item = e.target.closest?.(".asset-gallery-item");
      if (!item) return;

      const path = item.getAttribute("data-path") || "";
      const name = item.getAttribute("data-name") || "";

      if (e.target.closest?.(".asset-gallery-delete")) {
        deleteAsset(name);
        return;
      }

      if (e.target.closest?.(".asset-gallery-use")) {
        if (mode === "choose" && onChoose) onChoose(path);
        else copyAssetPath(path);
      }
    });
  }

  return { mount, openManage, openChooseBackground, openChooseLogo, refresh };
}
