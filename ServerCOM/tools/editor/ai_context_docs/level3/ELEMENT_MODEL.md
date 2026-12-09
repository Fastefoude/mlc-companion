# ELEMENT_MODEL.md

## Emplacement

Les éléments sont dans :

```js
state.page.elements
```

## ID global

`elementsFactory.js` utilise le format :

```text
pageId__localId
```

Fonctions liées :

- `makeGlobalElementId(pageId, localId)`
- `isGlobalElementId(id)`
- `ensureGlobalElementId(pageId, elId)`

## Type `button`

Créé par `addButton()` :

```js
{
  id,
  type: "button",
  label,
  satKey,
  x, y,
  width, height,
  navEnabled: false,
  navTargetPageId: "",
  imageSrc: "",
  style: {
    bgColor,
    textColor,
    invisible,
    radius,
    fontSize,
    bgOpacity,
    borderEnabled,
    borderWidth,
    borderColor
  }
}
```

## Type `label`

Créé par `addTitle()` :

```js
{
  id,
  type: "label",
  label,
  x, y,
  width, height,
  imageSrc: "",
  style: {
    bgColor,
    bgOpacity,
    textColor,
    radius,
    fontSize,
    borderEnabled,
    borderWidth,
    borderColor
  }
}
```

Attention : le type texte est `label`, pas `title`.

## Type `logo`

Créé par `addLogo()` :

```js
{
  id,
  type: "logo",
  label: "",
  imageSrc: "/img/logo.png",
  x, y,
  width, height,
  navEnabled: false,
  navTargetPageId: "",
  style: { bgOpacity: 1 }
}
```

## Checklist ajout de propriété élément

Modifier généralement :

1. `elementsFactory.js` pour la valeur par défaut.
2. `render.js` pour l'affichage.
3. `bindingsElement.js` pour l'édition sidebar.
4. `main.js` pour injecter les nouveaux inputs DOM si besoin.
5. `dom.js` si nouveau champ HTML.
6. `projectIO.js` / `normalizePage()` dans `main.js` si normalisation nécessaire.
7. `history.js` n'a pas besoin d'être modifié si la propriété est serializable JSON.
