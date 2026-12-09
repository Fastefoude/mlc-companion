# CALL_GRAPH.md

## Bootstrap

```text
init()
  ├─ history.push()
  ├─ drag.mount()
  ├─ pagesCtrl.mount()
  ├─ projectIO.mount()
  ├─ pageBindings.mount()
  ├─ elementBindings.mount()
  ├─ gridZoom.mount()
  ├─ boutons toolbar → factory / selection / pages / history
  └─ renderAll()
```

## Rendu

```text
renderAll()
  ├─ renderer.renderPage()
  │   ├─ updatePageTransform()
  │   ├─ applyGridStyles()
  │   ├─ render elements
  │   ├─ renderValidation()
  │   ├─ renderElementsList()
  │   └─ renderPagesPanel()
  └─ renderer.updateSidebar()
```

## Historique

```text
pushHistory()
  └─ history.push()
      └─ captureSnapshot()
          ├─ JSON clone state
          ├─ locked buttons
          ├─ zoom
          └─ selectedId
```

```text
undo()/redo()
  └─ applySnapshot()
      ├─ setState(snapshot.state)
      ├─ restore locked buttons
      ├─ restore zoom
      ├─ restore selectedId
      └─ renderAll()
```

## Sélection

```text
selectElement(id)
  ├─ selectedElementId = id
  ├─ updateSidebarOnly()
  └─ renderAll() selon hook
```

## Drag

```text
mousedown
  ├─ detect data-id
  ├─ ignore locked
  ├─ selectElementNoRender(id)
  ├─ history.push()
  └─ init dragState

mousemove
  ├─ compute dx/dy with pageScale
  ├─ snapToGrid()
  └─ onDuringDrag() patch DOM léger

mouseup
  └─ renderAll()
```
