# DEPENDENCY_NOTES.md

## Dépendances importantes

### renderAll()

Concept central.

Souvent :

```js
renderer.renderPage()
renderer.updateSidebar()
```

Ne pas casser.

---

### pushHistory()

Toute action utilisateur persistante doit le considérer.

Cas :

- drag
- resize
- propriété
- création
- suppression

---

### selectedElementId

Source de vérité de sélection.

Ne pas créer plusieurs sources concurrentes.

---

### lockedButtons

État transverse.

Impact :
- sélection
- drag
- render
- history
