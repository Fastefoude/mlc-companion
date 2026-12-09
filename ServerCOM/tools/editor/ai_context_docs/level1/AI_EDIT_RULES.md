# AI_EDIT_RULES.md

## Règles de modification

1. Ne jamais modifier le DOM directement depuis plusieurs modules si `render.js` peut le faire.

2. Préférer :
state -> render

et éviter :
DOM -> patch manuel dispersé

3. Toute modification persistante doit considérer :
- undo
- redo
- sauvegarde projet

4. Lors d'ajout d'une propriété élément :

Checklist :

- state compatible
- render compatible
- bindingsElement compatible
- import/export compatible
- history préservé

5. Lors d'ajout d'une fonctionnalité UI :

Checklist :

- dom.js
- main.js injection
- binding/controller concerné
- render si visuel

6. Toujours limiter les effets de bord.

Préférer :
- fonctions petites
- responsabilités uniques
- injection dépendances

## Workflow conseillé IA

Avant modification :

1 analyser module concerné
2 identifier dépendances dans main.js
3 vérifier impact :
- render
- history
- bindings
- projectIO

Puis modifier.
