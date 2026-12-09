# CODE_INDEX.md

Index généré depuis `editor/src/*.js`.

## src/assetsGallery.js

### Imports
- aucun

### Exports
- `createAssetsGallery`

### Fonctions détectées
- `escapeHtml()`
- `fileToDataUrl()`
- `assetPathFromFile()`
- `createAssetsGallery()`
- `close()`
- `filteredFiles()`
- `render()`
- `refresh()`
- `open()`
- `openManage()`
- `openChooseBackground()`
- `openChooseLogo()`
- `uploadSelectedFiles()`
- `deleteAsset()`
- `copyAssetPath()`
- `mount()`

## src/bindingsElement.js

### Imports
- aucun

### Exports
- `createElementBindings`

### Fonctions détectées
- `createElementBindings()`
- `numberOr()`
- `intOr()`
- `withSelected()`
- `mountElementsListClick()`
- `mount()`
- `ensureStyle()`

## src/bindingsPage.js

### Imports
- aucun

### Exports
- `createPageBindings`

### Fonctions détectées
- `createPageBindings()`
- `mount()`

## src/dom.js

### Imports
- aucun

### Exports
- `getDom`

### Fonctions détectées
- `getDom()`

## src/drag.js

### Imports
- aucun

### Exports
- `createDragController`

### Fonctions détectées
- `createDragController()`
- `findButtonElemFromEventTarget()`
- `onMouseDown()`
- `onMouseMove()`
- `onMouseUp()`
- `mount()`
- `unmount()`

## src/elementsFactory.js

### Imports
- `./utils.js` → `{ pickHex, clamp }`

### Exports
- `createElementsFactory`

### Fonctions détectées
- `createElementsFactory()`
- `makeGlobalElementId()`
- `isGlobalElementId()`
- `ensureGlobalElementId()`
- `getNextFreeSatKey()`
- `addButton()`
- `addTitle()`
- `addLogo()`

## src/gridZoom.js

### Imports
- aucun

### Exports
- `createGridZoomController`

### Fonctions détectées
- `createGridZoomController()`
- `clampZoom()`
- `setZoom()`
- `renderCanvasInfo()`
- `mountGridUI()`
- `mountZoomUI()`
- `mount()`

## src/history.js

### Imports
- aucun

### Exports
- `createHistory`

### Fonctions détectées
- `createHistory()`
- `captureSnapshot()`
- `applySnapshot()`
- `push()`
- `undo()`
- `redo()`

## src/main.js

### Imports
- `./utils.js` → `{ pickHex, snapToGrid, clamp }`
- `./state.js` → `{ state, setState, resetState, defaultPage }`
- `./render.js` → `{ createRenderer }`
- `./dom.js` → `{ getDom }`
- `./history.js` → `{ createHistory }`
- `./drag.js` → `{ createDragController }`
- `./pages.js` → `{ createPagesController }`
- `./projectIO.js` → `{ createProjectIO }`
- `./bindingsPage.js` → `{ createPageBindings }`
- `./bindingsElement.js` → `{ createElementBindings }`
- `./selection.js` → `{ createSelectionController }`
- `./elementsFactory.js` → `{ createElementsFactory }`
- `./gridZoom.js` → `{ createGridZoomController }`
- `./assetsGallery.js` → `{ createAssetsGallery }`

### Exports
- aucun

### Fonctions détectées
- `getSatKeyMax()`
- `getCurrentPage()`
- `renderAll()`
- `clampSatKey()`
- `computeValidation()`
- `getCanvasCenterPosition()`
- `normalizePage()`
- `hexToRgba()`
- `init()`

## src/menu.js

### Imports
- aucun

### Exports
- aucun

### Fonctions détectées
- `closeAllMenus()`

## src/pages.js

### Imports
- aucun

### Exports
- `createPagesController`

### Fonctions détectées
- `createPagesController()`
- `getPages()`
- `setCurrentPageById()`
- `addPage()`
- `duplicatePage()`
- `deletePage()`
- `mount()`

## src/projectIO.js

### Imports
- `./utils.js` → `{ normalizeAssetPath }`

### Exports
- `normalizeAssetsInProject`
- `createProjectIO`

### Fonctions détectées
- `normalizeAssetsInProject()`
- `createProjectIO()`
- `mountImportExport()`
- `mountAssets()`
- `mount()`

## src/render.js

### Imports
- aucun

### Exports
- `createRenderer`

### Fonctions détectées
- `createRenderer()`
- `hexToRgbaAlpha()`
- `applyGridStyles()`
- `updatePageTransform()`
- `computeValidation()`
- `renderValidation()`
- `renderElementsList()`
- `renderPagesPanel()`
- `renderPage()`
- `updateSidebar()`

## src/selection.js

### Imports
- aucun

### Exports
- `createSelectionController`

### Fonctions détectées
- `createSelectionController()`
- `getSelectedElementId()`
- `setSelectedElementId()`
- `getSelectedElement()`
- `selectElement()`
- `selectElementNoRender()`
- `clearSelection()`
- `deleteSelectedElement()`
- `duplicateSelectedElement()`
- `setHooks()`

## src/state.js

### Imports
- aucun

### Exports
- `defaultPage`
- `defaultState`
- `state`
- `setState`
- `resetState`

### Fonctions détectées
- `setState()`
- `resetState()`

## src/utils.js

### Imports
- aucun

### Exports
- `pickHex`
- `normalizeAssetPath`
- `snapToGrid`
- `clamp`

### Fonctions détectées
- `pickHex()`
- `normalizeAssetPath()`
- `snapToGrid()`
- `clamp()`
