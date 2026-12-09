# MLC Companion

Système de contrôle temps réel pour streamer (matériel, modules Companion, réseau),
pensé pour tourner sur **Raspberry Pi 5 / OS Lite 64-bit**, administré à distance
depuis la Centrale (MLC Centrale) via `mlc-agent`.

## Démarrer

| Je veux… | Où |
|---|---|
| **installer un Pi neuf de zéro** (récupérer le dépôt → bundle → mise en service) | [`ServerCOM/docs/INSTALLATION-PI-NEUF.md`](ServerCOM/docs/INSTALLATION-PI-NEUF.md) |
| comprendre la structure du dépôt, les conventions de commit, le remote | [`README-GIT.md`](README-GIT.md) |
| l'installateur ServerCOM (usage, options, dry-run) | [`ServerCOM/installateur/README.md`](ServerCOM/installateur/README.md) |

## Contenu du dépôt

| Chemin | Contenu |
|---|---|
| `MLC Centrale/` | cœur Central (PostgreSQL, mTLS, API admin) |
| `ServerCOM/` | runtime local ServerCOM **et** artefact de déploiement complet |
| `ServerCOM/mlc-agent/` | agent MLC — **source de vérité unique** de l'agent |

## Versions

- **v0.0.2** (2026-12-09) — installateur Pi5 OS Lite complet depuis git :
  kiosk adaptatif (connecteur DSI détecté, rotation paramétrable), double
  validation du mot de passe Security, reprobe Goodix, Wi-Fi désactivé par
  défaut (activation opérateur dans l'UI), bundle avec empreinte.
- **v0.0.1** (2026-12-09) — premier push fonctionnel, base historique.

## Conventions

- `main` = versions **figées** (taggées) — jamais de travail direct ;
- `dev` = branche de **travail courant** — commit libre, fusion vers `main`
  à la validation de l'administrateur ;
- **bundle toujours construit depuis un tag** (`scripts/bundle-servercom.sh`),
  jamais depuis un arbre de travail — l'archive (avec `node_modules`) est
  vérifiée par empreinte sha256 et déployée telle quelle sur le Pi,
  **aucun `npm install` après transfert** ;
- détails des commits : [`README-GIT.md`](README-GIT.md).