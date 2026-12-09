# IMPORT_GRAPH.md

## Graphe imports ES modules

```text
elementsFactory.js --> utils.js   { pickHex, clamp }
main.js --> utils.js   { pickHex, snapToGrid, clamp }
main.js --> state.js   { state, setState, resetState, defaultPage }
main.js --> render.js   { createRenderer }
main.js --> dom.js   { getDom }
main.js --> history.js   { createHistory }
main.js --> drag.js   { createDragController }
main.js --> pages.js   { createPagesController }
main.js --> projectIO.js   { createProjectIO }
main.js --> bindingsPage.js   { createPageBindings }
main.js --> bindingsElement.js   { createElementBindings }
main.js --> selection.js   { createSelectionController }
main.js --> elementsFactory.js   { createElementsFactory }
main.js --> gridZoom.js   { createGridZoomController }
main.js --> assetsGallery.js   { createAssetsGallery }
projectIO.js --> utils.js   { normalizeAssetPath }
```

## Module hub

`main.js` importe presque tous les modules et injecte les dépendances. Pour ajouter un nouveau comportement transversal, commencer par vérifier `main.js`.
