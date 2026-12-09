const { getAllPages } = require("./projectUtils");

function validateProject(obj) {
  if (!obj || typeof obj !== "object") {
    throw new Error("Le projet n’est pas un objet JSON valide");
  }

  const pages = getAllPages(obj);

  if (obj.keyStateKey !== undefined) {
    if (
      typeof obj.keyStateKey !== "number" ||
      !Number.isInteger(obj.keyStateKey) ||
      obj.keyStateKey < 0
    ) {
      throw new Error("keyStateKey doit être un entier >= 0");
    }
  }

  if (pages.length === 0) {
    throw new Error("Aucune page trouvée dans project.json (attendu: pages[])");
  }

  for (const page of pages) {
    if (!Array.isArray(page.elements)) {
      throw new Error(
        `page "${page.id || "?"}": elements doit être un tableau`
      );
    }

    const buttons = page.elements.filter((e) => e.type === "button");
    if (buttons.length === 0) {
      console.warn(
        `[PROJECT] Avertissement: page "${page.id || "?"}" sans bouton`
      );
      continue;
    }

    for (const b of buttons) {
      if (typeof b.id !== "string" || !b.id.trim()) {
        throw new Error("Un bouton est sans id string valide");
      }
      if (
        typeof b.satKey !== "number" ||
        !Number.isInteger(b.satKey) ||
        b.satKey < 0
      ) {
        throw new Error(`Bouton ${b.id}: satKey doit être un entier >= 0`);
      }
      if (b.companionViewport !== undefined) {
        if (
          !b.companionViewport ||
          typeof b.companionViewport !== "object" ||
          Array.isArray(b.companionViewport)
        ) {
          throw new Error(`Bouton ${b.id}: companionViewport doit être un objet`);
        }
        if (typeof b.companionViewport.enabled !== "boolean") {
          throw new Error(
            `Bouton ${b.id}: companionViewport.enabled doit être un booléen`
          );
        }
      }
    }
  }
}

module.exports = { validateProject };
