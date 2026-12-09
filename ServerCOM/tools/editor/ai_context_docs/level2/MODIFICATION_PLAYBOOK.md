# MODIFICATION_PLAYBOOK.md

## Procédure standard IA

Toujours suivre cet ordre.

---

## Étape 1 — Identifier

Déterminer :

- visuel ?
- logique ?
- persistence ?
- interaction ?

---

## Étape 2 — Cartographier

Chercher :

- main.js
- render.js
- state.js
- history.js

Puis dépendances.

---

## Étape 3 — Modifier minimalement

Éviter :

- refactor massif
- changement multi-module inutile
- duplication

Préférer :

- patch local
- compatibilité ascendante

---

## Étape 4 — Vérifier propagation

Toute mutation persistante :

- history
- render
- projectIO

Toute mutation UI :

- dom
- bindings
- render

---

## Étape 5 — Validation mentale

Se demander :

- undo fonctionne ?
- reload projet fonctionne ?
- sidebar synchronisée ?
- sélection préservée ?
