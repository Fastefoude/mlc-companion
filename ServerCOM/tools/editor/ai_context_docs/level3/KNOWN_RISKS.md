# KNOWN_RISKS.md

## Validation dupliquée

`computeValidation()` existe dans `main.js` et `render.js`.

Risque : une règle ajoutée dans un seul fichier crée des incohérences entre affichage et export.

Recommandation : créer à terme `validation.js` partagé.

## `state` injecté directement dans bindingsPage

`createPageBindings()` reçoit `state` directement, pas `getState()`.

Risque : après `setState(nextState)`, l'objet importé peut devenir obsolète si une ancienne référence est conservée.

Observation : grâce au binding vivant côté import dans `main.js`, vérifier soigneusement si `state` passé comme valeur reste synchronisé après import. Une amélioration robuste serait de passer `getState()`.

## IDs page modifiés

Modifier `page.id` peut impacter :

- `currentPageId`
- IDs globaux d'éléments `pageId__localId`
- navigation `navTargetPageId`

## Rendu pendant drag

Le drag fait un patch DOM léger pendant `mousemove`. Ne pas remplacer par `renderAll()` à chaque mouvement sauf nécessité forte.

## Champs DOM optionnels

Beaucoup de bindings testent `if (input)`. Préserver ce style permet une UI tolérante.
