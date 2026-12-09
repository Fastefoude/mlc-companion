# Installateur

## Orchestrateur Pi5 OS Lite — install-pi5-lite.sh

Installation complète depuis l'artefact bundle git (base v0.0.1) :

```bash
sudo sh installateur/install-pi5-lite.sh [--kiosk-rotation 270] [--skip-mlc-agent]
```

Enchaîne : préflight (root, Node >=22 <23, artefact complet) → détection DSI via
DRM (`MLC_DRM_CLASS_DIR` surchargeable pour tests) → compte `kiosk` + autologin
TTY1 → `install-servercom-complete.sh` (Security avec **double validation du
mot de passe à la création**) → kiosk adaptatif (autostart et `rc.xml` **templétés
par le connecteur détecté**, jamais `DSI-1` en dur) → recette locale.
**Wi-Fi désactivé par défaut** : aucun fichier hostapd/dnsmasq n'est écrit ici ;
l'activation se fait par l'opérateur dans l'UI ServerCOM (helpers existants).

## Bundle git — scripts/bundle-servercom.sh

```bash
sh scripts/bundle-servercom.sh [tag]   # défaut v0.0.1
```

Clone **propre** du tag depuis le dépôt distant (jamais l'arbre local),
`npm ci` sur le poste de préparation uniquement, préflight sans
`--ignore-missing`, zip + empreinte sha256 dans `dist/`.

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
- mot de passe lu sans écho sur le TTY ou par stdin, jamais en argument ;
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

Pour une automatisation où stdin est maîtrisé :

```bash
printf '%s' "$MLC_SECURITY_PASSWORD" | sudo sh installateur/install-servercom-complete.sh \
  --security-login admin \
  --security-password-stdin
```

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
