# Installateur

## Installation principale — Pi neuf depuis la Release v0.0.3

Sur un Pi neuf, la méthode principale ne requiert ni `git` ni `npm`. Depuis la
Release GitHub, télécharger le bundle, vérifier son empreinte, l’extraire, puis
lancer **une seule commande** :

```bash
TAG=v0.0.3
URL=https://github.com/Fastefoude/mlc-companion/releases/download/$TAG
curl -fsSL -O $URL/servercom-bundle-$TAG.tar.gz
curl -fsSL -O $URL/servercom-bundle-$TAG.tar.gz.sha256
sha256sum -c servercom-bundle-$TAG.tar.gz.sha256
sudo mkdir -p /opt/mlc-staging
sudo tar xzf servercom-bundle-$TAG.tar.gz -C /opt/mlc-staging
cd /opt/mlc-staging/ServerCOM
sudo sh installateur/install-pi5-lite.sh
```

Prérequis du parcours Pi seul : `curl`, `tar` et `sha256sum` (présents sur
l’image Raspberry Pi OS Lite). La procédure détaillée est dans
[`../docs/INSTALLATION-PI-NEUF.md`](../docs/INSTALLATION-PI-NEUF.md).

## Orchestrateur Pi5 OS Lite — install-pi5-lite.sh

Installation complète depuis l'artefact bundle de la Release v0.0.3
(préparation validée pour publication, 2026-12-13) :

```bash
sudo sh installateur/install-pi5-lite.sh [--lan-address 192.168.0.50/24]
                                         [--kiosk-rotation 270]
                                         [--security-login admin] [--security-password-stdin]
                                         [--skip-mlc-agent] [--skip-reboot]
                                         [--dry-run]
```

Enchaîne : **0a** pré-requis système (NodeSource 22 si absent, paquets apt
manquants, SPI/I2C/pays WLAN — idempotent) → **0b** Companion si absent
(companion-pi + enable) → **0c** réseau (WAN **reste en DHCP**, jamais de
bascule fixe automatique ; LAN fixe sur l'interface détectée ≠ session SSH) →
**0d** désactivation des `*-wait-online` (le kiosk démarre **sans Internet**,
reprise v4 §6.1) → préflight (root, Node ≥22 <23, artefact complet) → détection
DSI via DRM (`MLC_DRM_CLASS_DIR` surchargeable pour tests) → compte `kiosk` +
autologin TTY1 → `install-servercom-complete.sh` (Security avec **double
validation du mot de passe à la création**) → mlc-agent → kiosk adaptatif
(`kiosk.sh`, `.profile`, autostart et `rc.xml` **templétés par le connecteur
détecté**, politique Chromium) → recette locale : **agent démarré**
(`enable --now`), `serverCOM.service` **redémarré** et contrôlé, puis
**reboot automatique** (`--skip-reboot` pour garder la main ; dry-run et mode
test ne rebootent jamais).

`--dry-run` est **informatif sur un Pi neuf** : les commandes absentes
(node, chromium…) sont listées, pas bloquantes — 0a les installe à
l'exécution réelle.

**Wi-Fi désactivé par défaut** : aucun fichier hostapd/dnsmasq n'est écrit ici ;
l'activation se fait par l'opérateur dans l'UI ServerCOM (helpers existants).

Sans connecteur DSI connecté, le kiosk est quand même configuré avec le connecteur de repli
`DSI-1` (valeur relevée en v4 §4) et la rotation/tactile sont annoncés **« à valider »**.
`--kiosk-output <nom>` force un autre connecteur.

Tests locaux (aucune mutation système) : `MLC_PI5_TEST_MODE=1`, `MLC_PI5_ROOT=<sandbox>`
(marqueur `.pi5-install-harness`), `MLC_DRM_CLASS_DIR=<fixture>`.

## Bundle git — scripts/bundle-servercom.sh

```bash
sh scripts/bundle-servercom.sh v0.0.3
# équivalent depuis ServerCOM/ : npm run bundle -- v0.0.3
```

Le tag est **toujours explicite** : ne pas utiliser `npm run bundle` sans
argument. Clone **propre** du tag depuis le dépôt distant (jamais l'arbre local),
`npm ci` sur le poste de préparation uniquement, préflight de l'artefact,
archive `tar.gz` + empreinte SHA-256 dans `dist/` (ignoré par git).
Échec explicite si le tag est absent du dépôt distant ou si l'arbre cloné n'est
pas propre. La vérification d'empreinte de commit historique ne concerne que
`v0.0.1`; le tag `v0.0.3` est validé par son existence sur le distant.
Variables : `SERVERCOM_BUNDLE_REPO`, `SERVERCOM_BUNDLE_EXPECT_COMMIT`, `SERVERCOM_BUNDLE_OUT`.
Transfert Pi : `tar -xzf servercom-bundle-<tag>-<horodatage>.tar.gz` puis vérification
`sha256sum -c`. Le bundle reste une préparation locale : il ne vaut pas validation Pi.

## Objectif

Après transfert du **dossier ServerCOM complet** vers le Pi, ce script déploie ou normalise le runtime sous `/opt/ServerCOM`, préserve l’état machine, installe les helpers privilégiés livrés avec le dossier, écrit `serverCOM.service` puis contrôle son démarrage.

## Commande Pi

```bash
cd /chemin/du/ServerCOM-transféré
sudo sh installateur/install-servercom.sh
```

Pour visualiser le parcours sans modifier le Pi :

```bash
cd /chemin/du/ServerCOM-transféré
sudo sh installateur/install-servercom.sh --dry-run
```

## Ce que le script exige

- utilisateur `mlcomp` ;
- `companion.service` présent ;
- `node`, `npm`, `python3`, `systemctl`, `visudo`, `tar`, `curl` et `ss` ;
- un transfert complet incluant `node_modules/`, `index.js`, `src/`, `tools/`, `config.json` et `project.json`.

Le script **n’installe aucun package** : il ne lance ni gestionnaire de dépendances Node/Python, ni gestionnaire de paquets système. Un prérequis absent provoque un arrêt explicite avant toute mutation.

## Actions réalisées

1. vérifie les prérequis avant toute modification ;
2. arrête `serverCOM.service` s’il est actif ;
3. sauvegarde l’état machine de l’ancienne version (`project.json`, `config.json`, `public/img`) ;
4. déploie le contenu transféré sans créer `/opt/ServerCOM/ServerCOM/` ;
5. restaure l’état machine et applique les propriétaires `mlcomp:mlcomp` ;
6. crée une sauvegarde dans `/opt/ServerCOM/backups/full-folder-<horodatage>/` ;
7. écrit l’unité `serverCOM.service` sans toucher au drop-in de credentials Security ;
8. installe les helpers Network Manager, Module Manager, Security et reboot contrôlé ;
9. active et contrôle ServerCOM, Companion, `/status` et les ports observés.

## Limites délibérées

- les credentials Security restent gérés par leur procédure dédiée ;
- le script ne modifie aucune politique Firewall ;
- le compte de service reste `mlcomp` ;
- une validation locale ne vaut pas validation Pi ;
- après une mise à niveau complète, le reboot du Pi reste nécessaire pour valider le kiosk Chromium et le tactile.

## Retour arrière

Lorsqu’une ancienne installation existait, le script conserve son dossier sous :

```text
/opt/ServerCOM.rollback-<horodatage>
```

La sauvegarde des données machine restaurables se trouve dans :

```text
/opt/ServerCOM/backups/full-folder-<horodatage>/
```

Pour revenir en arrière : arrêter `serverCOM.service`, remettre l’ancien dossier à la place de `/opt/ServerCOM`, réappliquer `mlcomp:mlcomp`, puis lancer `systemctl daemon-reload` et `systemctl start serverCOM.service`. Toujours lire le journal du service après un retour arrière.

## Parcours ServerCOM complet

`install-servercom-complete.sh` ajoute au déploiement canonique les étapes ServerCOM qui restaient manuelles :

- création du stockage externe des credentials Security ;
- préservation par défaut des credentials déjà présents ;
- remplacement uniquement avec `--reset-security-credentials` ;
- mot de passe lu sans écho sur le TTY ou par stdin, jamais en argument ; à la création initiale, une **double validation** est exigée (mode TTY : les deux saisies sont redemandées en boucle en cas d’écart ; mode `--security-password-stdin` : **deux lignes** sur stdin, échec explicite en cas d’écart ou de confirmation absente) ;
- drop-ins `MLC_SECURITY_CREDENTIALS_FILE` et `NETCFG_HOST` ;
- redémarrage puis validation du service, des quatre helpers, des sudoers, des permissions, des endpoints HTTP, des sept ports ServerCOM et d’un login réel via `:3000` ;
- aucune modification de la politique UFW.

Depuis le dossier ServerCOM complet transféré :

```bash
cd /home/mlcomp/ServerCOM
sudo sh installateur/install-servercom-complete.sh --dry-run
sudo sh installateur/install-servercom-complete.sh --security-login admin
```

Le mot de passe demandé est :

- un nouveau mot de passe lors d’une installation neuve ;
- le mot de passe courant lorsque les credentials existent et sont préservés ;
- un nouveau mot de passe si `--reset-security-credentials` est explicitement ajouté.

Pour une automatisation où stdin est maîtrisé, la **création initiale** attend **deux lignes** : le mot de passe puis sa confirmation. Un écart, ou une seconde ligne absente, fait échouer le script explicitement (code 1) — un pipe ne peut pas re-demander une saisie :

```bash
printf '%s\n' "$MLC_SECURITY_PASSWORD" "$MLC_SECURITY_PASSWORD" | \
  sudo sh installateur/install-servercom-complete.sh \
  --security-login admin \
  --security-password-stdin
```

Lorsqu’un mot de passe existe déjà et est seulement validé (credentials préservés), **une seule ligne** suffit : elle sert à tester réellement la connexion via `:3000`, sans confirmation.

Le script lie Network Manager à `127.0.0.1` par défaut, conformément au contrat du point d’entrée unique `:3000`. Un bind `0.0.0.0` reste une dérogation explicite ; il est incompatible avec la validation v4 des ports internes :

```bash
sudo sh installateur/install-servercom-complete.sh --netcfg-host 0.0.0.0
```

La réussite du script valide le parcours ServerCOM sur la machine courante. Un reboot reste obligatoire pour qualifier le kiosk, l’écran et le tactile ; ce script ne remplace pas la procédure d’installation complète du Pi.

## Références

- Vault : `Procédures/ServerCOM/Plan - Installateur ServerCOM.md`
- Vault : `Procédures/ServerCOM/Plan - Installateur complet ServerCOM.md`
- Vault : `Procédures/ServerCOM/Procédure - Mise en place de l’installateur ServerCOM.md`
- Procédure canonique : `Procédures/Installation/Procédure d'installation v2.md`
