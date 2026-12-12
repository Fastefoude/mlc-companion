# Installation Pi neuf — de zéro à la mise en service

> Recette complète validée sur le terrain le 2026-12-09 (Pi 5 neuf, OS Lite 64-bit, v0.0.2),
> **mise à jour pour l'installateur bootstrap** (v0.0.3-dev, décision administrateur
> 2026-12-09 : une seule commande installe aussi les pré-requis, Companion et le réseau).
> Elle couvre **tout ordinateur de préparation** disposant de Git, Node 22 et SSH :
> rien ne suppose un poste particulier — tout se reconstruit depuis le dépôt.

## 0. Pré-requis

- **Pi 5** avec **Raspberry Pi OS Lite 64-bit** flasé (Raspberry Pi Imager) :
  - compte utilisateur créé dans Imager, **SSH activé** (clé publique) ;
  - **écran tactile branché sur DSI** avant l'installation ;
  - le Pi joignable en SSH depuis l'ordinateur de préparation.
- **Ordinateur de préparation** : `git`, `node` ≥22 <23, `npm`, `scp`, `sha256sum` (ou équivalent).
- **Accès au dépôt GitHub** : le dépôt est **public** (décision administrateur
  2026-12-10) — aucun compte, clé SSH ni token GitHub n'est requis pour cloner.
- Si l'ordi n'a pas de clé SSH vers le Pi : ajouter sa **clé publique** dans le
  `~/.ssh/authorized_keys` du Pi (compte créé dans Imager).

## 1. Récupérer le dépôt (depuis n'importe quel ordi)

> **Parcours « Pi seul » (nominal, v0.0.3)** : si une Release GitHub existe pour
> le tag voulu, le bundle s'en télécharge **directement sur le Pi** — pas d'ordi
> de préparation du tout (voir §1b). Les étapes 1-3 ne servent que pour (re)publier
> une release. Voir `ServerCOM/scripts/release-servercom.sh`.

```bash
git clone --branch v0.0.2 --depth 1 https://github.com/Fastefoude/mlc-companion.git
cd mlc-companion/ServerCOM
```

> Alternatives : la dernière version figée (`main`) sans `--branch`, ou un tag
> de travail plus récent (`dev` pour les recettes en cours).

## 1b. Parcours « Pi seul » — bundle depuis la Release GitHub (nominal)

Sur le Pi neuf, directement (aucun ordi intermédiaire, aucun `npm`, aucun git) :

```bash
TAG=v0.0.3          # tag figé dont la release existe
URL=https://github.com/Fastefoude/mlc-companion/releases/download/$TAG
curl -fsSL -O $URL/servercom-bundle-$TAG.tar.gz
curl -fsSL -O $URL/servercom-bundle-$TAG.tar.gz.sha256
sha256sum -c servercom-bundle-$TAG.tar.gz.sha256      # doit répondre "OK"
sudo mkdir -p /opt/mlc-staging
sudo tar xzf servercom-bundle-$TAG.tar.gz -C /opt/mlc-staging
cd /opt/mlc-staging/ServerCOM
sudo sh installateur/install-pi5-lite.sh --dry-run --lan-address 192.168.0.50/24
sudo sh installateur/install-pi5-lite.sh --lan-address 192.168.0.50/24
```

La publication d'une release (depuis un poste outillé) :

```bash
sh scripts/release-servercom.sh v0.0.3
```

Elle bundle depuis le tag (clone propre), publie `servercom-bundle-<tag>.tar.gz`
+ `.sha256` en assets de la release, puis **re-télécharge l'asset public et
vérifie l'empreinte** contre le fichier local avant de déclarer succès.

## 2. Préparer l'ordinateur (une seule fois)

```bash
npm ci
```

> C'est la **seule** étape où npm travaille : sur l'ordi de préparation, **jamais sur le Pi**.

## 3. Produire le bundle (archive + dépendances)

```bash
npm run bundle          # équivalent: sh scripts/bundle-servercom.sh v0.0.2
```

Résultat : `dist/servercom-bundle-v0.0.2-<horodatage>.tar.gz` + `.sha256`.
Le script clone **propre** le tag indiqué depuis GitHub (jamais l'arbre local),
installe les dépendances du poste, préflight l'artefact (index.js, installateurs,
mlc-agent + ses node_modules) et produit l'archive + empreinte.

## 4. Transférer vers le Pi

```bash
cd dist
scp servercom-bundle-v0.0.2-*.tar.gz  mlcomp@<IP-du-Pi>:/tmp/
scp servercom-bundle-v0.0.2-*.sha256  mlcomp@<IP-du-Pi>:/tmp/
```

Remplacer `<IP-du-Pi>` par l'adresse réelle du Pi neuf (ex. `192.168.1.68`).

## 5. Sur le Pi — déployer l'archive

```bash
ssh mlcomp@<IP-du-Pi>
cd /tmp
sha256sum -c servercom-bundle-v0.0.2-*.sha256      # doit répondre "OK"
sudo mkdir -p /opt/mlc-staging
sudo tar xzf servercom-bundle-v0.0.2-*.tar.gz -C /opt/mlc-staging
```

## 6. Installation — UNE SEULE COMMANDE (bootstrap complet)

> Depuis l'installateur bootstrap (v0.0.3-dev), **tout est automatisé** :
> pré-requis système, Bitfocus Companion, réseau Ethernet, installation MLC Companion.
> Les anciennes étapes manuelles (pré-requis, installation Companion, réseau) de la
> v0.0.2 sont remplacées par les étapes 0a/0b/0c du script.

```bash
cd /opt/mlc-staging/ServerCOM
sudo sh installateur/install-pi5-lite.sh --dry-run   # optionnel: voir le plan
sudo sh installateur/install-pi5-lite.sh
```

Options utiles :
- `--lan-address 192.168.0.50/24` : adresse IPv4 fixe du LAN (défaut `192.168.0.50/24`) ;
  l'interface LAN est **détectée** (≠ interface de la session SSH, jamais touchée) ;
- `--kiosk-rotation 90|180|270` (défaut 270), `--kiosk-output DSI-0` (sinon détection) ;
- `--skip-mlc-agent`, `--security-login`, `--security-password-stdin`,
  `--skip-reboot` (sinon l'installateur **reboote automatiquement** en fin :
  décision administrateur 2026-12-12).

Ce que fait le bootstrap, dans l'ordre :
- **0a pré-requis système** : NodeSource 22 si Node absent/inadapté, paquets apt
  manquants (ufw, hostapd, dnsmasq, chromium, labwc, wlr-randr…), SPI/I2C actifs,
  pays WLAN — **idempotent**, relancer ne casse rien ;
- **0b Companion** : si `companion.service` absent → installation companion-pi
  + `enable --now` ;
- **0c réseau** : WAN reste **en DHCP** (jamais de bascule fixe automatique —
  c'est le seul geste qui coupe l'accès SSH), LAN configuré en fixe sur
  l'interface détectée ≠ session SSH ;
- préflight (root, Node ≥22 <23, artefact complet) ;
- détection de l'écran via DRM (`card*-DSI-*`, ex. `DSI-2`) — connecteur **détecté**, jamais codé en dur ;
- compte `kiosk` + autologin TTY1 (idempotent) ;
- ServerCOM + Security — **le mot de passe est demandé deux fois, sans écho**
  (à la création ; écart entre les deux saisies → les deux sont redemandées) ;
- helpers + sudoers, mlc-agent (avec ses node_modules déjà dans l'archive) ;
- kiosk adaptatif : rotation, matrice tactile dans `rc.xml`, autostart (`wlr-randr` + `swayidle`) ;
- **reprobe différé Goodix** (`goodix-reprobe.service`) : prévention de la panne
  connue de connectique au boot (I2C -121) — si le tactile manque après un
  reboot, vérifier `dmesg | grep -i goodix` puis brancher/lancer le reprobe ;
- **Wi-Fi laissé désactivé** : aucune écriture hostapd/dnsmasq ici —
  l'activation se fait par l'opérateur dans l'UI (§11).

## 10. Recette avant reboot

```bash
systemctl is-active serverCOM.service companion.service
curl -fsS http://127.0.0.1:3000/api/ready        # {"ok":true,...}
```

## 11. Reboot, validation à l'écran, Wi-Fi

```bash
sudo reboot
```

À l'écran, vérifier dans l'ordre :
1. **autologin kiosk** sur TTY1 (pas de prompt de login) ;
2. labwc démarre, **rotation 270** appliquée (image portrait) ;
3. Chromium kiosk en plein écran sur l'interface Companion ;
4. **le tactile pointe sous le doigt** (coins et bords compris) — sinon,
   signaler la direction de l'erreur : la matrice `rc.xml` sera ajustée.

Puis, quand tu le veux — **Wi-Fi** (aucune commande) :
UI Réseau → activer → saisir SSID + passphrase → services démarrent.
Rien n'est actif avant ta demande : c'est le comportement voulu.

## 12. Dépannage (terrain)

| Symptôme | Diagnostic | Réponse |
|---|---|---|
| `companion.service introuvable` à l'installe | Companion non installé | l'installateur ≥ v0.0.3-dev l'installe seul (0b) ; sinon installer Bitfocus Companion puis relancer |
| tactile absent (`Goodix ... -121` dans `dmesg`) | connectique nappe / timing de probe | débrancher/rebrancher la nappe ; sinon attendre `goodix-reprobe.service` (~10 s après boot) |
| LAN ne change pas dans l'UI | v0.0.2 corrige ce bug ; vérifier la version déployée | redéployer l'archive de la bonne version |
| Wi-Fi activation échoue (`networkctl reload` exit 1) | NetworkManager ne relit pas sa règle unmanaged-wlan0 / hostapd masqué | installateur ≥ v0.0.2 : les deux corrigés à l'étape 5/6 |
| SSH perdu après config réseau fixe | interface SSH mise en fixe ou mauvaise IP | rebrancher sur l'autre port, vérifier `ip -br address` |

## Résumé des commandes clés

| Où | Action | Commande |
|---|---|---|
| Ordi | cloner + bundle | `git clone --branch v0.0.2 … && npm ci && npm run bundle` |
| Ordi | transfert | `scp dist/servercom-bundle-…tar.gz …:/tmp/` |
| Pi | déployer | `sha256sum -c` puis `tar xzf -C /opt/mlc-staging` |
| Pi | **installation complète** | `sudo sh installateur/install-pi5-lite.sh` (pré-requis, Companion, réseau et MLC inclus) |
| Pi | Wi-Fi | UI Réseau uniquement |

---

*Note d'installation issue de la recette validée le 2026-12-09 (v0.0.2), étendue pour
l'installateur bootstrap (v0.0.3-dev, décision administrateur : une seule commande).
Toute évolution de l'installateur ou du réseau doit suivre la procédure de version
du dépôt (main figé, dev en travail, bundle toujours depuis un tag).*