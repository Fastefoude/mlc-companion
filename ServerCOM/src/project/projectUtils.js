function getAllPages(obj) {
  const pages = [];
  if (obj?.page && typeof obj.page === "object") pages.push(obj.page);
  if (Array.isArray(obj?.pages)) {
    for (const p of obj.pages) if (p && typeof p === "object") pages.push(p);
  }
  return pages;
}

function getKeysTotal(p) {
  const pages = getAllPages(p);
  const allButtons = [];

  for (const page of pages) {
    const elements = Array.isArray(page.elements) ? page.elements : [];
    const buttons = elements.filter(
      (e) => e.type === "button" && typeof e.satKey === "number"
    );
    allButtons.push(...buttons);
  }

  const maxButtonKey = allButtons.length
    ? Math.max(...allButtons.map((b) => b.satKey))
    : 0;

  const ks =
    typeof p?.keyStateKey === "number" &&
    Number.isInteger(p.keyStateKey) &&
    p.keyStateKey >= 0
      ? p.keyStateKey
      : 0;

  return Math.max(maxButtonKey, ks) + 1;
}

function getSurfaceConfig(p) {
  const cols = Number(p?.surface?.cols ?? p?.grid?.cols ?? 8);
  const rows = Number(p?.surface?.rows ?? p?.grid?.rows ?? 4);

  const safeCols = Number.isInteger(cols) && cols > 0 ? cols : 8;
  const safeRows = Number.isInteger(rows) && rows > 0 ? rows : 4;

  return { cols: safeCols, rows: safeRows };
}

function isCompanionViewportEnabled(element) {
  return (
    element?.type === "button" &&
    element?.companionViewport?.enabled === true
  );
}

function getCompanionViewportKeys(project) {
  const keys = new Set();
  for (const page of getAllPages(project)) {
    for (const element of page.elements || []) {
      if (
        isCompanionViewportEnabled(element) &&
        Number.isInteger(element.satKey) &&
        element.satKey >= 0
      ) {
        keys.add(element.satKey);
      }
    }
  }
  return keys;
}

module.exports = {
  getAllPages,
  getKeysTotal,
  getSurfaceConfig,
  getCompanionViewportKeys,
  isCompanionViewportEnabled,
};
