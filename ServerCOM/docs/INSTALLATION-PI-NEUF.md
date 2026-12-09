# Installation Pi neuf — de zéro à la mise en service

> Recette complète validée sur le terrain le 2026-12-09 (Pi 5 neuf, OS Lite 64-bit, v0.0.2).
> Elle couvre **tout ordinateur de préparation** disposant de Git, Node 22 et SSH :
> rien ne suppose un poste particulier — tout se reconstruit depuis le dépôt.

## 0. Pré-requis

- **Pi 5** avec **Raspberry Pi OS Lite 64-bit** flasé (Raspberry Pi Imager) :
  - compte utilisateur créé dans Imager, **SSH activé** (clé publique) ;
  - **écran tactile branché sur DSI** avant l'installation ;
  - le Pi joignable en SSH depuis l'ordinateur de préparation.
- **Ordinateur de préparation** : `git`, `node` ≥22 <23, `npm`, `scp`, `sha256sum` (ou équivalent).
- **Authentification GitHub** fonctionnelle (dépôt privé) : clé SSH enregistrée ou token.
- Si l'ordi n'a pas de clé SSH vers le Pi : ajouter sa **clé publique** dans le
  `~/.ssh/authorized_keys` du Pi (compte créé dans Imager).

## 1. Récupérer le dépôt (depuis n'importe quel ordi)

```bash
git clone --branch v0.0.2 --depth 1 git@github.com:Fastefoude/mlc-companion.git
cd mlc-companion/ServerCOM
```

> Alternatives : `https://github.com/Fastefoude/mlc-companion.git` (token), ou la
> dernière version (`main`) sans `--branch`.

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

## 6. Sur le Pi — pré-requis système (seul apt de la recette)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs ufw hostapd dnsmasq rfkill python3-serial \
  chromium labwc xwayland fonts-dejavu curl swaybg swayidle \
  libinput-tools evtest input-utils wlr-randr
sudo raspi-config nonint do_spi 0
sudo raspi-config nonint do_i2c 0
sudo raspi-config nonint do_wifi_country FR
```

> Adapter `FR` au pays si besoin. SPI et I2C sont requis pour l'écran/tactile.

## 7. Sur le Pi — Bitfocus Companion (AVANT l'installateur)

L'installateur ServerCOM exige `companion.service` (`Requires=`), Companion s'installe d'abord :

```bash
curl -fsSL https://raw.githubusercontent.com/bitfocus/companion-pi/main/install.sh | sudo bash
sudo systemctl enable --now companion.service
systemctl is-active companion.service      # attendu: active
```

## 8. Sur le Pi — réseau Ethernet (adapter eth0/eth1)

D'abord vérifier la topologie réelle : `ip -br link` — puis adapter.
**Ne pas mettre en fixe l'interface qui porte la liaison SSH en cours.**

```bash
sudo nmcli connection add type ethernet ifname eth1 con-name wan-eth1 \
  ipv4.method auto ipv6.method ignore                 # WAN (DHCP)
sudo nmcli connection add type ethernet ifname eth0 con-name lan-eth0 \
  ipv4.method manual ipv4.addresses 192.168.0.50/24 ipv6.method ignore   # LAN fixe
nmcli connection show --active
ip -br address show eth0 && ip -br address show eth1
```

## 9. Installation MLC Companion

```bash
cd /opt/mlc-staging/ServerCOM
sudo sh installateur/install-pi5-lite.sh --dry-run   # optionnel: voir le plan
sudo sh installateur/install-pi5-lite.sh
```

Ce qui se passe :
- préflight (root, Node ≥22 <23, artefact complet, `companion.service` présent) ;
- détection de l'écran via DRM (`card*-DSI-*`, ex. `DSI-2`) — connecteur **détecté**, jamais codé en dur ;
- compte `kiosk` + autologin TTY1 (idempotent) ;
- ServerCOM + Security — **le mot de passe est demandé deux fois, sans écho**
  (à la création ; écart entre les deux saisies → les deux sont redemandées) ;
- helpers + sudoers, mlc-agent (avec ses node_modules déjà dans l'archive) ;
- kiosk adaptatif : rotation (`--kiosk-rotation 270` par défaut, `0/90/180/270`),
  matrice tactile dans `rc.xml`, autostart (`wlr-randr` + `swayidle`) ;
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
| `companion.service introuvable` à l'installe | Companion non installé | §7 puis relancer |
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
| Pi | prérequis | NodeSource 22 + `apt install …` + `raspi-config` |
| Pi | Companion | `curl … install.sh \| sudo bash` |
| Pi | install | `sudo sh installateur/install-pi5-lite.sh` |
| Pi | Wi-Fi | UI Réseau uniquement |

---

*Note d'installation issue de la recette validée le 2026-12-09 (v0.0.2). Toute évolution de l'installateur ou du réseau doit suivre la procédure de version du dépôt (main figé, dev en travail, bundle toujours depuis un tag).*