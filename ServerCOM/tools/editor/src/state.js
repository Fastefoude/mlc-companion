// src/state.js

export const defaultPage = () => ({
  id: "page_1",
  name: "Page 1",
  baseWidth: 1920,
  baseHeight: 1080,
  backgroundColor: "#20252b",
  syncColor: "#000000",
  backgroundImage: "",
  frameEnabled: false,
  frameWidth: 8,
  frameColor: "#ffffff",
  frameRadius: 24,
  elements: [],
});

export const defaultState = () => {
  const page = defaultPage();
  return {
    meta: { name: "Salle", version: 1 },
    surface: { cols: 7, rows: 4 },
    keyStateKey: 0,
    page,
    pages: [page],
    currentPageId: page.id,
  };
};

// ⚠️ export "let" => binding vivante (les lectures se mettent à jour)
export let state = defaultState();

// Pour pouvoir remplacer l'objet state (car un import est read-only côté main.js)
export function setState(nextState) {
  state = nextState;
}

export function resetState() {
  state = defaultState();
}
