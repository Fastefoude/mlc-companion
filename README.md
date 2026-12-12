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

- **v0.0.3-dev** (2026-12-12) — installateur bootstrap **validé terrain** (recette
  complète rejouée depuis git) : 0a pré-requis système (NodeSource 22, paquets apt,
  SPI/I2C/pays WLAN, idempotent), 0b Companion si absent **+ pin strict de version**
  (manifeste `installateur/compat.json` → Companion `5.1.4`, épinglage non interactif
  `companion-update stable <version>`, refus explicite si divergence), 0c réseau
  (WAN **reste en DHCP**, LAN fixe `--lan-address`), **0d wait-online désactivés**
  (le kiosk démarre sans Internet), dry-run informatif sur Pi neuf, agent démarré +
  runtime redémarré en fin, **reboot automatique** (`--skip-reboot` pour garder la
  main). **Releases GitHub** : `scripts/release-servercom.sh` publie le bundle d'un
  tag (assets stables, vérification d'empreinte) — parcours « Pi seul » documenté
  (`docs/INSTALLATION-PI-NEUF.md` §1b).
- **v0.0.2** (2026-12-09) — installateur Pi5 OS Lite complet depuis git :
  kiosk adaptatif (connecteur DSI détecté, rotation paramétrable), double
  validation du mot de passe Security, reprobe Goodix, Wi-Fi désactivé par
  défaut (activation opérateur dans l'UI), bundle avec empreinte.
- **v0.0.1** (2026-12-09) — premier push fonctionnel, base historique.

### En cours (dev)

- **Chantier 4 — observabilité agent** (carte `haef-global` `t_564c6ae7`,
  débloquée 2026-12-12) : 3 vitesses (push événements mTLS, pull config
  quotidien, pull variables temps réel) + relais long terme InfluxDB dans le
  compose de la Centrale ; seuils actés ; 6 lots ; validation locale puis
  terrain à l'accord de l'administrateur.
- **v0.0.3 finalisation** : gel `main` + tag `v0.0.3` + Release GitHub après
  recette « installation Pi depuis le début » (point 2 du programme
  administrateur du 2026-12-12).
- Objectifs proposés pour la **v0.0.4** :
  `Pilotage/Global/Objectifs v0.0.4 - propositions.md` (vault).

## Conventions

- `main` = versions **figées** (taggées) — jamais de travail direct ;
- `dev` = branche de **travail courant** — commit libre, fusion vers `main`
  à la validation de l'administrateur ;
- **bundle toujours construit depuis un tag** (`scripts/bundle-servercom.sh`),
  jamais depuis un arbre de travail — l'archive (avec `node_modules`) est
  vérifiée par empreinte sha256 et déployée telle quelle sur le Pi,
  **aucun `npm install` après transfert** ;
- détails des commits : [`README-GIT.md`](README-GIT.md).