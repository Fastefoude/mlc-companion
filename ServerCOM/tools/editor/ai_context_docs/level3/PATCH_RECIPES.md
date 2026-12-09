# PATCH_RECIPES.md

## Recette : ajouter une propriété visuelle à un élément

Exemple : `shadowBlur`.

1. Ajouter la valeur par défaut dans `elementsFactory.js` pour chaque type concerné.
2. Ajouter le champ HTML dans `index.html`.
3. Ajouter l'entrée dans `dom.js`.
4. Ajouter l'injection dans `main.js` : destructuring DOM + `ui` du renderer + deps de `createElementBindings`.
5. Dans `bindingsElement.js`, lire/écrire la propriété avec `pushHistory()` puis `renderAll()`.
6. Dans `render.js`, appliquer la propriété au noeud DOM rendu.
7. Dans la normalisation (`normalizePage()` dans `main.js`), prévoir une valeur fallback pour les anciens projets.

## Recette : ajouter un type d'élément

1. Ajouter une fonction factory dans `elementsFactory.js`.
2. Ajouter un bouton UI dans `index.html`.
3. Ajouter l'id dans `dom.js`.
4. Ajouter le bouton au destructuring dans `main.js`.
5. Brancher l'event listener dans `init()`.
6. Ajouter le rendu du type dans `render.js`.
7. Ajouter les champs éditables dans `bindingsElement.js`.
8. Ajouter la normalisation d'import dans `normalizePage()`.

## Recette : modifier le drag

Fichiers principaux :

- `drag.js`
- `main.js` callback `onDuringDrag`
- éventuellement `render.js` si les styles de sélection changent

Règles :

- Garder `history.push()` avant le début du drag.
- Éviter `renderAll()` à chaque `mousemove`.
- Utiliser `onDuringDrag` pour patch visuel léger.
- Appeler `renderAll()` à la fin.

## Recette : modifier import/export

Fichiers principaux :

- `projectIO.js`
- `main.js` pour `normalizePage()`
- `state.js` si le modèle par défaut change

Règles :

- Toujours conserver la rétrocompatibilité avec les projets sans le nouveau champ.
- Utiliser des fallbacks explicites.
- Ne pas casser le support `json.page` legacy vs `json.pages`.

## Recette : ajouter une validation

Deux lieux contiennent une validation similaire :

- `main.js` → `computeValidation()` utilisé notamment par export/import.
- `render.js` → `computeValidation()` utilisé pour panneau validation.

Si une règle doit apparaître dans l'UI et bloquer/avertir à l'export, synchroniser les deux ou refactoriser vers une fonction partagée.
