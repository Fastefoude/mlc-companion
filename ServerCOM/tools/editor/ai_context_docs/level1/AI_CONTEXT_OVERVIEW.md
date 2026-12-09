# AI_CONTEXT_OVERVIEW.md

## Objectif
Ce dossier sert de contexte IA pour modifier efficacement l'éditeur offline.

L'idée est de fournir aux modèles :
- une carte rapide du projet
- les responsabilités des modules
- les conventions de modification
- les points d'entrée importants
- une stratégie de navigation

## Stack
- HTML/CSS/JavaScript vanilla (ES modules)
- Pas de framework
- Architecture modulaire

## Point d'entrée principal
`src/main.js`

`main.js` assemble tous les contrôleurs et dépendances.

## Architecture globale

UI → Bindings → Controllers → State → Renderer

Modules principaux :

- `state.js`
- `render.js`
- `selection.js`
- `drag.js`
- `history.js`
- `pages.js`
- `elementsFactory.js`
- `projectIO.js`
- `bindingsPage.js`
- `bindingsElement.js`
- `gridZoom.js`

## Flux typique

1. action utilisateur
2. binding/controller
3. modification du state
4. pushHistory()
5. renderAll()

Toujours préserver ce cycle.
