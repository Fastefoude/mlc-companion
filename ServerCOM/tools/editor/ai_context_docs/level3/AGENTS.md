# AGENTS.md

## Rôle de l'agent

Tu modifies un éditeur JavaScript vanilla modulaire.

Objectif : produire des changements sûrs, minimaux, faciles à relire.

## Règles obligatoires

1. Lire d'abord :
   - `AI_CONTEXT_OVERVIEW.md`
   - `CODE_INDEX.md`
   - `STATE_FLOW.md`
   - `ELEMENT_MODEL.md`
   - `PATCH_RECIPES.md`

2. Identifier le type de changement :
   - UI
   - state
   - rendu
   - import/export
   - interaction

3. Toujours préserver :
   - undo/redo
   - import/export JSON
   - sélection
   - rendu sidebar

4. Ne pas faire de refactor global sauf demande explicite.

5. Après modification, produire un résumé :
   - fichiers modifiés
   - comportement ajouté/changé
   - risques
   - tests manuels recommandés

## Commandements projet

- `main.js` est le hub d'injection.
- `state.js` est la source de vérité.
- `render.js` possède le rendu.
- `bindings*.js` connectent l'UI au state.
- `projectIO.js` gère les fichiers et assets.
- `history.js` snapshot tout ce qui est JSON-serializable plus locks/zoom/sélection.
