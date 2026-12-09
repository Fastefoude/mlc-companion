# ARCHITECTURE_GRAPH.md

## Graphe d'architecture réel

```text
index.html
    │
    ▼
dom.js
    │
    ▼
main.js
    │
    ├── state.js
    ├── render.js
    ├── history.js
    ├── selection.js
    ├── drag.js
    ├── pages.js
    ├── projectIO.js
    ├── bindingsPage.js
    ├── bindingsElement.js
    ├── gridZoom.js
    ├── elementsFactory.js
    ├── assetsGallery.js
    └── utils.js
```

## Flux principal

```text
User Action
    ↓
Binding / Controller
    ↓
Mutation State
    ↓
pushHistory()
    ↓
renderAll()
    ↓
Renderer + Sidebar
```

## Couplages importants

### main.js
Hub principal.

Injecte :
- renderer
- history
- selection
- drag
- pages
- bindings
- projectIO

Toujours vérifier ici lorsqu'un module a besoin d'une nouvelle dépendance.

---

### render.js
Dépend de :
- state
- selection
- zoom/grid
- DOM
- sidebar

Très central.
Les changements ici ont un impact global.
