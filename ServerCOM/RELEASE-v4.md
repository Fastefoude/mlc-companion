# ServerCOM v4

Date de gel : 2026-07-13
Statut : validé sur le Pi MLC Companion

## Fonctionnalités gelées

- runtime HTTP/WebSocket sur le port 3000 ;
- bridge Companion 5 / Satellite API 1.12 ;
- surfaces `150 × 150`, WebP prioritaire ;
- activation graphique explicite par bouton avec `companionViewport.enabled === true` ;
- filtrage des bitmaps par `satKey` ;
- rendu kiosk `object-fit: contain` ;
- bitmap uniquement en mémoire ;
- interaction coupée immédiatement hors ligne ;
- dernier bitmap affiché cinq secondes, puis fallback local ;
- retour au live uniquement après un bitmap frais ;
- Éditeur compatible avec les projets historiques ;
- rechargement de la surface après export du projet ;
- heartbeat Satellite `PING client` / `PONG client` ;
- Network Manager, Server Log, Surface Plus et Companion Module Manager lancés comme tools natifs.

## Validation

- **baseline historique de gel (2026-07-13)** : 62 tests attendus après ajout du test de version ;
- **constat local ultérieur (audit 2026-07-17)** : `npm run test` → 151 pass, 0 fail. Ce total couvre les ajouts postérieurs au gel et ne réécrit pas la baseline historique.
- QA Chrome/CDP : WebP, press/release, coupure, fallback et reconnexion validés ;
- terrain Pi : service `serverCOM.service` actif ;
- Satellite connecté sans avertissement heartbeat ;
- export Éditeur validé après correction de propriété de `project.json` ;
- persistance et rendu kiosk validés après reboot ;
- bouton Companion réel visible et fonctionnel.

## Déploiement retenu

Le workflow terrain retenu consiste à transférer le dossier ServerCOM complet vers `/opt/ServerCOM`.

Avant remplacement, sauvegarder au minimum :

- `project.json` ;
- `config.json` ;
- les assets machine sous `public/img` si le dossier source n’en contient pas la version courante.

Après transfert :

1. contrôler qu’il n’existe pas de niveau imbriqué `/opt/ServerCOM/ServerCOM` ;
2. restaurer les fichiers machine si nécessaire ;
3. appliquer `mlcomp:mlcomp 0644` à `project.json` ;
4. exécuter `npm test` ;
5. redémarrer `serverCOM.service` ;
6. valider plusieurs heartbeats ;
7. rebooter le Pi pour recharger proprement le Chromium kiosk après une mise à niveau complète.

## Limite connue de la v4

Après le remplacement du dossier et le redémarrage isolé de ServerCOM, un kiosk Chromium déjà ouvert peut conserver l’ancien code ou perdre son WebSocket interne. Le déploiement v4 se clôt donc par un reboot du Pi. Une reconnexion automatique du WebSocket navigateur pourra être traitée dans une version ultérieure.
