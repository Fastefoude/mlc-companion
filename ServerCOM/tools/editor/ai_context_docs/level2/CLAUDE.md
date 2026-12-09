# CLAUDE.md

Tu travailles sur un éditeur modulaire JS vanilla.

## Mission

Modifier le projet avec un minimum d'effets de bord.

## Architecture

Source de vérité :
- state.js

Rendu :
- render.js

Composition :
- main.js

Historique :
- history.js

Sélection :
- selection.js

## Règles

1.
Toujours identifier :

- état
- rendu
- persistence
- bindings

2.
Éviter :

- DOM patch dispersé
- logique dupliquée
- refactor inutile

3.
Toute fonctionnalité persistante :

- history
- projectIO
- render

4.
Toujours modifier le plus petit nombre de fichiers possible.

5.
Documenter les changements.
