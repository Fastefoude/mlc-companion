# AI_FILE_MAP.md

## main.js
Rôle :
- composition du système
- injection des dépendances
- bootstrap global

À modifier si :
- ajout d'un nouveau contrôleur
- nouvelle dépendance globale
- nouveau workflow transversal

---

## state.js
Source de vérité.

Contient :
- defaultPage()
- état projet
- setState()
- resetState()

Éviter :
- logique UI
- accès DOM

---

## render.js
Responsable du rendu visuel.

Contient :
- rendu canvas/page
- sidebar
- refresh UI
- gestion sélection visuelle

Modifier ici si :
- changement d'affichage
- rendu élément
- overlays/grille

---

## selection.js
Gestion de sélection.

Contient :
- selectedElementId
- sélection active
- hooks render/update

Modifier ici si :
- multi-select
- comportement sélection
- verrouillage lié sélection

---

## drag.js
Déplacement et drag.

Responsable :
- drag souris
- snap grid
- déplacement éléments

Modifier ici si :
- comportement drag
- collision
- snapping

---

## history.js
Undo / redo.

Contient :
- snapshots
- undoStack
- redoStack

Toute mutation importante doit préserver :
- captureSnapshot()
- pushHistory()

---

## pages.js
Gestion pages projet.

Responsable :
- page courante
- switch page
- ajout/suppression

---

## elementsFactory.js
Création d'éléments.

Responsable :
- factory boutons/images/etc
- placement initial
- valeurs par défaut

Ajouter un nouveau type d'élément ici.

---

## bindingsPage.js
Bindings sidebar/page.

Responsable :
- inputs page
- synchronisation UI → state

---

## bindingsElement.js
Bindings éléments.

Responsable :
- sidebar élément
- sync propriétés

Modifier ici lors d'ajout de propriétés.

---

## projectIO.js
Import/export projet.

Responsable :
- JSON projet
- normalisation assets
- compatibilité formats

Modifier ici si :
- nouveau champ sauvegardé
- migration format

---

## assetsGallery.js
Gestion galerie d'images.

Responsable :
- liste des images
- upload/suppression assets
- modale galerie
- choix image pour fond/logo

Modifier ici si :
- gestion images
- UI galerie
- endpoints assets

---

## gridZoom.js
Zoom + grille.

Responsable :
- zoom UI
- taille grille
- affichage grille

---

## dom.js
Centralisation DOM.

Toujours ajouter les nouveaux IDs ici.
