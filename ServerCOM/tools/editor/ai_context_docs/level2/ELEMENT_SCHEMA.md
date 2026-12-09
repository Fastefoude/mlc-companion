# ELEMENT_SCHEMA.md

## Structure générale d'un élément

Les éléments sont stockés dans :

```js
page.elements[]
```

Schéma logique :

```js
{
  id,
  type,
  x,
  y,
  width,
  height,
  ...
}
```

## Types détectés

### button
Utilisé pour boutons interactifs.

Propriétés typiques :
- label
- satKey
- colors
- radius
- text settings

---

### title
Texte / titre.

Propriétés :
- text
- font
- color
- alignment

---

### logo
Image/logo.

Propriétés :
- src/image
- dimensions
- position

## Ajout propriété

Exemple :

```js
shadowColor
```

Checklist :

1 state compatible
2 factory default
3 render support
4 sidebar binding
5 import/export
6 history intact
