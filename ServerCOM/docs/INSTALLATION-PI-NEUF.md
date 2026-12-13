# Installation Pi neuf — de zéro à la mise en service

> Procédure v0.0.3 préparée pour publication. Sur un Pi 5 neuf sous Raspberry Pi
> OS Lite 64-bit, le parcours nominal est **Pi seul** : bundle de la Release,
> empreinte SHA-256, extraction puis **une seule commande**. Il ne nécessite ni
> ordinateur de préparation, ni `git`, ni `npm` sur le Pi.

## 0. Pré-requis

- **Pi 5** avec **Raspberry Pi OS Lite 64-bit** flasé (Raspberry Pi Imager) :
  - compte utilisateur créé dans Imager, **SSH activé** (clé publique) ;
  - **écran tactile branché sur DSI** avant l'installation.
- Pour le parcours nominal **Pi seul** : `curl`, `tar` et `sha256sum`, déjà
  présents sur l’image Lite. **`git` n’est pas requis.**
- Accès Internet du Pi à la Release GitHub publique : aucun compte, clé SSH ni
  token GitHub n'est requis pour télécharger les assets.

## 1. Parcours nominal — Pi seul

Sur le Pi neuf, télécharger le bundle de la Release v0.0.3, vérifier son
empreinte, l’extraire, puis installer. Aucun ordinateur intermédiaire, `npm` ou
`git` n’est nécessaire.

```bash
TAG=v0.0.3
URL=https://github.com/Fastefoude/mlc-companion/releases/download/$TAG
curl -fsSL -O $URL/servercom-bundle-$TAG.tar.gz
curl -fsSL -O $URL/servercom-bundle-$TAG.tar.gz.sha256
sha256sum -c servercom-bundle-$TAG.tar.gz.sha256      # doit répondre "OK"
sudo mkdir -p /opt/mlc-staging
sudo tar xzf servercom-bundle-$TAG.tar.gz -C /opt/mlc-staging
cd /opt/mlc-staging/ServerCOM
```

### Installation — UNE SEULE COMMANDE

```bash
sudo sh installateur/install-pi5-lite.sh
```

`--dry-run` peut être ajouté pour afficher le plan avant l’exécution. Le script
installe les pré-requis système, Bitfocus Companion, le réseau et MLC Companion.
Il reboote automatiquement en fin ; ajouter `--skip-reboot` pour garder la main.

## 2. Republifier une release (poste outillé)

Ce parcours ne sert qu’à reconstruire et publier une release depuis un poste
outillé, avec `git`, Node ≥22 <23 et `npm`. Le bundle est toujours construit
avec un tag explicite :

```bash
git clone --branch v0.0.3 --depth 1 https://github.com/Fastefoude/mlc-companion.git
cd mlc-companion/ServerCOM
npm ci
npm run bundle -- v0.0.3
sh scripts/release-servercom.sh v0.0.3
```

Le script de publication bundle depuis un clone propre du tag, publie
`servercom-bundle-v0.0.3.tar.gz` et son `.sha256`, puis re-télécharge l’asset
public pour comparer l’empreinte.

Si un opérateur choisit malgré tout de cloner depuis le Pi, l’image Lite ne
contient pas `git` par défaut : installer d’abord ce prérequis, puis cloner le
tag explicite. Ce n’est pas le parcours nominal.

```bash
sudo apt-get install git
git clone --branch v0.0.3 --depth 1 https://github.com/Fastefoude/mlc-companion.git
```

## 3. Détails de l’installation bootstrap

Options utiles :
- `--lan-address 192.168.0.50/24` : adresse IPv4 fixe du LAN (défaut `192.168.0.50/24`) ;
  l'interface LAN est **détectée** (≠ interface de la session SSH, jamais touchée) ;
- `--kiosk-rotation 90|180|270` (défaut 270), `--kiosk-output DSI-0` (sinon détection) ;
- `--skip-mlc-agent`, `--security-login`, `--security-password-stdin`,
  `--skip-reboot` (sinon l'installateur **reboote automatiquement** en fin).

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
  l'activation se fait par l'opérateur dans l'UI (voir §5).

## 4. Recette avant reboot

```bash
systemctl is-active serverCOM.service companion.service
curl -fsS http://127.0.0.1:3000/api/ready        # {"ok":true,...}
```

## 5. Reboot, validation à l'écran, Wi-Fi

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

## 6. Dépannage (terrain)

| Symptôme | Diagnostic | Réponse |
|---|---|---|
| `companion.service introuvable` à l'installe | Companion non installé | l'installateur v0.0.3 l'installe seul (0b) ; sinon installer Bitfocus Companion puis relancer |
| tactile absent (`Goodix ... -121` dans `dmesg`) | connectique nappe / timing de probe | débrancher/rebrancher la nappe ; sinon attendre `goodix-reprobe.service` (~10 s après boot) |
| LAN ne change pas dans l'UI | version déployée inadaptée | redéployer l'archive de la bonne Release |
| Wi-Fi activation échoue (`networkctl reload` exit 1) | NetworkManager ne relit pas sa règle unmanaged-wlan0 / hostapd masqué | déployer v0.0.3 puis activer depuis l’UI Réseau |
| SSH perdu après config réseau fixe | interface SSH mise en fixe ou mauvaise IP | rebrancher sur l'autre port, vérifier `ip -br address` |

## Résumé des commandes clés

| Où | Action | Commande |
|---|---|---|
| Pi | parcours nominal | `TAG=v0.0.3` puis `curl`, `sha256sum -c` et `tar xzf` depuis la Release |
| Pi | **installation complète** | `sudo sh installateur/install-pi5-lite.sh` (une seule commande : pré-requis, Companion, réseau et MLC) |
| Poste outillé | republifier | `npm run bundle -- v0.0.3` puis `sh scripts/release-servercom.sh v0.0.3` |
| Pi | clone alternatif | `sudo apt-get install git` puis `git clone --branch v0.0.3 ...` |
| Pi | Wi-Fi | UI Réseau uniquement |

---

*Note d'installation v0.0.3 préparée avant publication de la Release. Toute
évolution de l'installateur ou du réseau suit la procédure de version du dépôt
(main figé, dev en travail, bundle toujours depuis un tag explicite).*