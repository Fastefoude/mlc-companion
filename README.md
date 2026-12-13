# MLC Companion

Système de contrôle temps réel pour streamer (matériel, modules Companion, réseau),
pensé pour tourner sur **Raspberry Pi 5 / OS Lite 64-bit**, administré à distance
depuis la Centrale (MLC Centrale) via `mlc-agent`.

## Démarrer

| Je veux… | Où |
|---|---|
| **installer un Pi neuf de zéro** depuis le bundle de la Release | [`ServerCOM/docs/INSTALLATION-PI-NEUF.md`](ServerCOM/docs/INSTALLATION-PI-NEUF.md) |
| comprendre la structure du dépôt, les conventions de commit, le remote | [`README-GIT.md`](README-GIT.md) |
| l'installateur ServerCOM (usage, options, dry-run) | [`ServerCOM/installateur/README.md`](ServerCOM/installateur/README.md) |

## Contenu du dépôt

| Chemin | Contenu |
|---|---|
| `MLC Centrale/` | cœur Central (PostgreSQL, mTLS, API admin) |
| `ServerCOM/` | runtime local ServerCOM **et** artefact de déploiement complet |
| `ServerCOM/mlc-agent/` | agent MLC — **source de vérité unique** de l'agent |

## Versions

- **v0.0.3 (2026-12-13, à publier)** — chantier 4 d’observabilité agent
  complet (**I1–I6**) : fondation InfluxDB privée à rétention limitée, relais
  d’événements, flux de configuration et variables temps réel, et consultation
  dans la Centrale. L’installateur rend le Wi-Fi prêt à l’activation opérateur,
  installe ou aligne Bitfocus Companion sur l’épingle SEMVER du manifeste, et le
  manager affiche son origine de redémarrage à titre informatif. Pour un Pi neuf,
  le parcours principal télécharge le bundle de la Release, vérifie son empreinte,
  l’extrait, puis lance l’**installation — UNE SEULE COMMANDE** sans `git` ni
  `npm` sur le Pi.
- **v0.0.2** (2026-12-09) — installateur Pi5 OS Lite complet depuis git :
  kiosk adaptatif (connecteur DSI détecté, rotation paramétrable), double
  validation du mot de passe Security, reprobe Goodix, Wi-Fi désactivé par
  défaut (activation opérateur dans l'UI), bundle avec empreinte.
- **v0.0.1** (2026-12-09) — premier push fonctionnel, base historique.

### En cours (dev)

- **Publication v0.0.3** : à la publication, geler `main`, créer et pousser le
  tag `v0.0.3`, puis publier la Release GitHub et ses assets bundle après accord
  explicite de l’administrateur.
- Objectifs proposés pour la **v0.0.4** :
  `Pilotage/Global/Objectifs v0.0.4 - propositions.md` (vault).

## Conventions

- `main` = versions **figées** (taggées) — jamais de travail direct ;
- `dev` = branche de **travail courant** — commit libre, fusion vers `main`
  à la validation de l'administrateur ;
- **bundle toujours construit depuis un tag explicite**
  (`sh scripts/bundle-servercom.sh v0.0.3` ou `npm run bundle -- v0.0.3`),
  jamais depuis un arbre de travail — l'archive (avec `node_modules`) est
  vérifiée par empreinte sha256 et déployée telle quelle sur le Pi,
  **aucun `npm install` après transfert** ;
- détails des commits : [`README-GIT.md`](README-GIT.md).