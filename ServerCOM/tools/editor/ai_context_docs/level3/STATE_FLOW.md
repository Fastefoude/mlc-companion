# STATE_FLOW.md

## Source de vérité

`src/state.js` expose :

```js
export let state = defaultState();
export function setState(nextState) { state = nextState; }
export function resetState() { state = defaultState(); }
```

`state` est un binding vivant ES module. Les autres modules lisent l'état via des getters injectés depuis `main.js`.

## Forme de `defaultState()`

```js
{
  meta: { name: "Salle", version: 1 },
  surface: { cols: 7, rows: 4 },
  keyStateKey: 0,
  page,
  pages: [page],
  currentPageId: page.id
}
```

## Forme de `defaultPage()`

```js
{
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
  elements: []
}
```

## Flux de mutation recommandé

```text
User input/click
  ↓
binding/controller
  ↓
pushHistory()
  ↓
mutation sur state/page/element
  ↓
renderAll() ou renderer.updatePageTransform()
```

## Points critiques

- `state.page` pointe vers la page courante.
- `state.pages` contient toutes les pages.
- Quand l'id d'une page change, vérifier `state.currentPageId`.
- Lors de l'import, `projectIO.importFromJsonObject()` reconstruit `meta`, `surface`, `pages`, `page`, `currentPageId`.
