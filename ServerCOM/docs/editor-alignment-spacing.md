# Espacement lors de l’alignement dans l’Éditeur

## Réglage

La section **Alignement de sélection** contient une case **Espacement** et une distance de `0` à `200` pixels logiques, par pas de `1`. La case est décochée et la valeur initiale est `0`.

La modification de la case ou du curseur ne déplace aucun élément et ne crée aucun historique. Le réglage est lu uniquement à la prochaine commande d’alignement.

## Règle de placement

L’alignement conserve sa coordonnée habituelle sur un axe :

- Haut, Bas et Centres V (axe Y) alignent `Y` puis répartissent les éléments horizontalement (`X`).
- Gauche, Droite et Centres H (axe X) alignent `X` puis répartissent les éléments verticalement (`Y`).

Avec Espacement actif, l’ordre est spatial sur l’axe réparti, puis sur l’autre axe, puis par identifiant. Le premier élément de cet ordre conserve sa position sur l’axe réparti. Chaque élément suivant commence après la taille réelle de l’élément précédent, plus la distance demandée. L’écart est donc bord-à-bord.

## Limites

Si ce plan ferait sortir au moins un élément du canevas sur l’axe réparti, la commande entière est refusée avant mutation : aucun déplacement partiel et aucune entrée Undo ne sont créés. L’utilisateur doit réduire l’espacement ou déplacer la sélection. La fonctionnalité ne recadre pas et ne déplace pas implicitement la sélection pour résoudre un débordement.

Avec Espacement désactivé, le comportement d’alignement existant est inchangé.
