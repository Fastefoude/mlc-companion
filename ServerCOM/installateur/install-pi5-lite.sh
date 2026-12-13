#!/bin/sh
# Orchestrateur — installation MLC Companion complète sur Raspberry Pi 5 / OS Lite 64-bit.
#
# Décisions administrateur 2026-12-09 (spécification installateur Pi5, base git v0.0.1) :
#   - l'artefact provient du bundle git (npm ci sur le poste de préparation uniquement) ;
#   - écran/tactile ADAPTATIFS : connecteur détecté via DRM (card*-DSI-*), rotation en paramètre ;
#   - mot de passe Security : double validation à la CRÉATION, gérée par
#     install-servercom-complete.sh (cet orchestrateur ne saisit aucun secret) ;
#   - Wi-Fi DÉSACTIVÉ : aucune écriture hostapd/dnsmasq, aucun démarrage d'AP ici ;
#     l'activation se fait par l'opérateur dans l'UI ServerCOM (helpers existants).
#
# Usage (root) :
#   sudo sh installateur/install-pi5-lite.sh [--kiosk-rotation 270] [--kiosk-output DSI-1]
#        [--security-login admin] [--security-password-stdin] [--skip-mlc-agent] [--dry-run]
#
# Cet orchestrateur APPELLE les scripts existants (install-servercom-complete.sh, qui appelle
# install-servercom.sh et install-mlc-agent.sh) : aucune logique d'installation n'est refondue ici.
set -eu

# Un CDPATH hérité fausserait les résolutions de chemins (cd dans les substitutions).
unset CDPATH

KIOSK_ROTATION=270
LAN_ADDRESS=192.168.0.50/24
KIOSK_OUTPUT=
# Repli documenté (procédure v4 §4 : DSI-1 observé sur le Pi) utilisé SEULEMENT si aucun
# connecteur DSI n'est exposé par DRM ; la rotation/tactile restent alors « à valider ».
KIOSK_DEFAULT_OUTPUT=DSI-1
DRM_CLASS_DIR=${MLC_DRM_CLASS_DIR:-/sys/class/drm}
PI5_ROOT=${MLC_PI5_ROOT:-}
TEST_MODE=${MLC_PI5_TEST_MODE:-0}
DRY_RUN=0
SKIP_MLC_AGENT=0
SKIP_REBOOT=0
PASSWORD_STDIN=0
SECURITY_LOGIN="admin"

log() { printf '[pi5-lite] %s\n' "$*"; }
warn() { printf '[pi5-lite] AVERTISSEMENT: %s\n' "$*"; }
fail() { printf '[pi5-lite] ERREUR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: install-pi5-lite.sh [options]

Orchestrateur d'installation MLC Companion sur Raspberry Pi 5 / OS Lite 64-bit.
BOOTSTRAP COMPLET (décision administrateur 2026-12-09) : il enchaîne
pré-requis système (0a) → Bitfocus Companion si absent (0b) → réseau
(0c : WAN reste DHCP, LAN fixe) → installateur canonical ServerCOM (avec
Security) → mlc-agent → kiosk adaptatif → Wi-Fi laissé désactivé → recette locale.

Options:
  --lan-address ADDR       adresse IPv4 fixe du LAN (défaut: 192.168.0.50/24) ;
      l'interface LAN est détectée (≠ interface de la session SSH)
  --kiosk-rotation N       rotation d'affichage 0, 90, 180 ou 270 (défaut: 270)
  --kiosk-output NAME      force le connecteur (ex. DSI-0); sinon détection DRM card*-DSI-*
  --security-login LOGIN   identifiant Security (défaut: admin)
  --security-password-stdin mode Security : création initiale = DEUX lignes sur stdin
      (mot de passe puis confirmation, écart = échec explicite) ; validation d'un
      mot de passe existant = UNE ligne
  --skip-mlc-agent        n'installe pas le client mlc-agent
  --skip-reboot           ne reboote pas en fin d'installation (défaut: reboot auto)
  --dry-run                affiche le plan, ne modifie rien
  -h, --help               affiche cette aide

Wi-Fi: cet orchestrateur n'écrit ni hostapd.conf ni dnsmasq.conf et ne démarre aucun AP.
L'activation se fait ensuite par l'opérateur dans l'UI ServerCOM (helpers existants).

Tests locaux: MLC_PI5_TEST_MODE=1 MLC_PI5_ROOT=<sandbox> MLC_DRM_CLASS_DIR=<fixture>.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --kiosk-rotation)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --kiosk-rotation"
      case "$2" in
        0|90|180|270) KIOSK_ROTATION=$2 ;;
        *) fail "--kiosk-rotation doit valoir 0, 90, 180 ou 270" ;;
      esac
      shift 2 ;;
    --kiosk-output)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --kiosk-output"
      KIOSK_OUTPUT=$2
      shift 2 ;;
    --security-login)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --security-login"
      SECURITY_LOGIN=$2
      shift 2 ;;
    --security-password-stdin) PASSWORD_STDIN=1; shift ;;
    --lan-address)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --lan-address"
      LAN_ADDRESS=$2
      shift 2 ;;
    --skip-mlc-agent) SKIP_MLC_AGENT=1; shift ;;
    --skip-reboot) SKIP_REBOOT=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) fail "Option inconnue: $1 (voir --help)" ;;
  esac
done

[ -n "$SECURITY_LOGIN" ] || fail "Identifiant Security vide"

# ---------------------------------------------------------------------------
# Mode test : arborescence isolée, jamais une racine privilégiée de production.
# ---------------------------------------------------------------------------
if [ "$TEST_MODE" = "1" ]; then
  [ -n "$PI5_ROOT" ] && [ -d "$PI5_ROOT" ] || fail "MLC_PI5_TEST_MODE exige MLC_PI5_ROOT non vide"
  CANONICAL_ROOT=$(cd -- "$PI5_ROOT" 2>/dev/null && pwd -P) || fail "MLC_PI5_ROOT invalide"
  [ "$CANONICAL_ROOT" != "/" ] || fail "MLC_PI5_TEST_MODE refuse la racine /"
  [ -f "$CANONICAL_ROOT/.pi5-install-harness" ] || \
    fail "MLC_PI5_TEST_MODE exige le marqueur .pi5-install-harness dans le root isolé"
  for protected_path in /opt /etc /usr /var /home /root; do
    case "$CANONICAL_ROOT/" in
      "$protected_path/"*) fail "MLC_PI5_TEST_MODE refuse une arborescence privilégiée: $CANONICAL_ROOT" ;;
    esac
  done
  PI5_ROOT=$CANONICAL_ROOT
else
  [ -z "$PI5_ROOT" ] || fail "MLC_PI5_ROOT est réservé au mode test (MLC_PI5_TEST_MODE=1)"
  [ "$(id -u)" -eq 0 ] || [ "$DRY_RUN" -eq 1 ] || fail "Exécuter avec sudo"
fi

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd -P)
ARTIFACT_DIR=$SCRIPT_DIR/..
COMPLETE_INSTALLER=$SCRIPT_DIR/install-servercom-complete.sh

KIOSK_HOME=$PI5_ROOT/home/kiosk
LABWC_DIR=$KIOSK_HOME/.config/labwc
GETTY_DIR=$PI5_ROOT/etc/systemd/system/getty@tty1.service.d
CHROMIUM_POLICY_DIR=$PI5_ROOT/etc/chromium/policies/managed
WIFI_UNMANAGED_FILE=$PI5_ROOT/etc/NetworkManager/conf.d/10-unmanaged-wlan0.conf
WIFI_DISABLED_NETWORK=$PI5_ROOT/etc/systemd/network/40-wifi.network.disabled

write_wifi_ready_file() {
  # $1 = cible ; $2 = contenu. Les fichiers sont remplacés atomiquement et
  # toute version existante est conservée dans une sauvegarde horodatée.
  target=$1
  content=$2
  parent_dir=$(dirname -- "$target")
  backup_dir=$PI5_ROOT/var/backups/mlc-pi5-installer/$(date -u +%Y%m%dT%H%M%SZ)
  mkdir -p "$parent_dir"
  chmod 0755 "$parent_dir"
  if [ -f "$target" ]; then
    mkdir -p "$backup_dir"
    chmod 0700 "$backup_dir"
    cp -p -- "$target" "$backup_dir/$(basename -- "$target")"
  fi
  temporary=$(mktemp "${target}.tmp.XXXXXX")
  printf '%s' "$content" >"$temporary"
  chmod 0644 "$temporary"
  mv -f -- "$temporary" "$target"
}

install_owned_dir() {
  # $1 = chemin, $2 = mode
  if [ "$TEST_MODE" = "1" ]; then
    mkdir -p "$1"
    chmod "$2" "$1"
  else
    install -d -o kiosk -g kiosk -m "$2" "$1"
  fi
}

# ---------------------------------------------------------------------------
# 0/6 — Préflight
# ---------------------------------------------------------------------------
log "0/6 Préflight"

[ -f "$ARTIFACT_DIR/index.js" ] && [ -f "$ARTIFACT_DIR/package.json" ] && \
  [ -d "$ARTIFACT_DIR/node_modules" ] || \
  fail "Artefact incomplet (index.js/package.json/node_modules) - utiliser le bundle git v0.0.1"
[ -f "$ARTIFACT_DIR/installateur/install-servercom.sh" ] && [ -f "$COMPLETE_INSTALLER" ] || \
  fail "Installateurs canoniques absents de l'artefact"

# --- 0a Pré-requis système : Node 22 + paquets + raspi-config (idempotent) ---
# Décision administrateur 2026-12-09 : l'installateur bootstrap tout — apt est
# autorisé POUR LES PRÉREQUIS (seule exception npm reste interdite sur le Pi).
if [ "$TEST_MODE" != "1" ] && [ "$DRY_RUN" -eq 0 ]; then
  # Node absent ou majeure != 22 -> dépôt NodeSource 22.x + apt install nodejs.
  NODE_MAJOR=0
  command -v node >/dev/null 2>&1 && \
    NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$NODE_MAJOR" -lt 22 ] || [ "$NODE_MAJOR" -ge 23 ]; then
    log "0a Node absent/inadapté (majeure $NODE_MAJOR) - installation NodeSource 22.x"
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null 2>&1 || \
      fail "dépôt NodeSource 22.x inaccessible (réseau ?)"
    apt-get install -y nodejs >/dev/null 2>&1 || \
      fail "installation nodejs impossible"
  fi
  # Paquets système manquants : installés un à un, idempotent.
  APT_PKGS="ufw hostapd dnsmasq rfkill python3-serial chromium labwc xwayland \
fonts-dejavu curl swaybg swayidle libinput-tools evtest input-utils wlr-randr"
  MISSING_PKGS=""
  for pkg in ufw hostapd dnsmasq rfkill python3-serial chromium labwc xwayland \
             fonts-dejavu curl swaybg swayidle libinput-tools evtest \
             input-utils wlr-randr; do
    dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q "install ok installed" || \
      MISSING_PKGS="$MISSING_PKGS $pkg"
  done
  if [ -n "$MISSING_PKGS" ]; then
    log "0a Paquets manquants:$MISSING_PKGS - installation"
    # shellcheck disable=SC2086
    apt-get install -y $MISSING_PKGS >/dev/null 2>&1 || \
      fail "installation apt des paquets manquants impossible:$MISSING_PKGS"
  fi
  # Interfaces système (v4 §3) : SPI/I2C actifs, pays WLAN (idempotent).
  raspi-config nonint do_spi 0 >/dev/null 2>&1 || true
  raspi-config nonint do_i2c 0 >/dev/null 2>&1 || true
  raspi-config nonint do_wifi_country FR >/dev/null 2>&1 || true
  log "0a Pré-requis système OK (Node $(node -v 2>/dev/null || echo '?'), SPI/I2C actifs, pays WLAN FR)"
elif [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] 0a pré-requis : NodeSource 22 si absent, paquets apt manquants, SPI/I2C/pays WLAN"
fi

# Contrôle Node : en dry-run, 0a n'installe rien — le contrôle dur n'a pas sens
# sur un Pi neuf (Node absent jusqu'à l'installation réelle). Informatif seulement.
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$DRY_RUN" -eq 1 ]; then
  if [ "$NODE_MAJOR" -ge 22 ] && [ "$NODE_MAJOR" -lt 23 ]; then
    log "[dry-run] Node présent (majeure $NODE_MAJOR)"
  else
    log "[dry-run] Node absent/inadapté (majeure $NODE_MAJOR) - sera installé par 0a à l'exécution réelle"
  fi
else
  [ "$NODE_MAJOR" -ge 22 ] && [ "$NODE_MAJOR" -lt 23 ] || \
    fail "Node >=22 <23 requis (trouvé: $NODE_MAJOR)"
fi

# --- 0b Companion : installer si absent + PIN STRICT de version (admin) -----
# serverCOM.service Requires=companion.service ; on l'exigeait, on l'installe.
# Décision admin 2026-12-12 : la version Companion est FIGÉE par le manifeste
# installateur/compat.json (version testée). Une évolution Companion peut
# changer un fonctionnement et casser notre logique : l'installateur épingle
# STRICTEMENT la version du manifeste via `companion-update stable <version>`
# (arguments non interactifs du sélecteur companion-pi) et REFUSE de continuer
# si la version installée ne peut pas être alignée.
COMPAT_MANIFEST=$(dirname "$0")/compat.json
PINNED_COMPANION=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).companion' "$COMPAT_MANIFEST" 2>/dev/null || cat "$COMPAT_MANIFEST" 2>/dev/null | sed -n 's/.*"companion": *"\([^"]*\)".*/\1/p')
[ -n "$PINNED_COMPANION" ] || fail "version Companion figée illisible dans $COMPAT_MANIFEST"

companion_build_version() {
  cat /opt/companion/BUILD 2>/dev/null || true
}

if [ "$TEST_MODE" != "1" ]; then
  if ! systemctl cat companion.service >/dev/null 2>&1; then
    if [ "$DRY_RUN" -eq 1 ]; then
      log "[dry-run] 0b companion.service absent - installation companion-pi prévue, puis pin strict $PINNED_COMPANION"
    else
      log "0b companion.service absent - installation Bitfocus Companion (companion-pi)"
      curl -fsSL https://raw.githubusercontent.com/bitfocus/companion-pi/main/install.sh | bash - >/dev/null 2>&1 || \
        fail "installation companion-pi impossible (réseau ?)"
      systemctl enable --now companion.service >/dev/null 2>&1 || \
        fail "companion.service non activable après installation"
      log "0b Companion installé et actif"
    fi
  else
    [ "$DRY_RUN" -eq 1 ] && log "[dry-run] 0b companion.service présent - pin strict $PINNED_COMPANION appliqué à l'exécution réelle"
  fi
  # PIN STRICT : la version installée doit être exactement celle du manifeste.
  # companion-update accepte les arguments non interactifs `stable <version>`.
  if [ "$DRY_RUN" -eq 0 ]; then
    INSTALLED_COMPANION=$(companion_build_version)
    # BUILD Companion : « 5.1.4+10065-stable-<hash> » — la version testée est la
    # partie SEMVER AVANT le « + » ; les métadonnées de build (numéro/build/hash)
    # ne comptent pas dans l'épinglage strict.
    INSTALLED_VERSION=${INSTALLED_COMPANION%%+*}
    [ -n "$INSTALLED_VERSION" ] || INSTALLED_VERSION=$INSTALLED_COMPANION
    if [ "$INSTALLED_VERSION" != "$PINNED_COMPANION" ]; then
      log "0b Companion $INSTALLED_COMPANION != version testée $PINNED_COMPANION - épinglage strict en cours"
      companion-update stable "$PINNED_COMPANION" >/dev/null 2>&1 || \
        fail "épinglage Companion $PINNED_COMPANION impossible (companion-update stable $PINNED_COMPANION) - la version testée n'est pas installable ici; refus de continuer avec une version non testée"
      systemctl start companion.service >/dev/null 2>&1 || true
      INSTALLED_COMPANION=$(companion_build_version)
      INSTALLED_VERSION=${INSTALLED_COMPANION%%+*}
      [ -n "$INSTALLED_VERSION" ] || INSTALLED_VERSION=$INSTALLED_COMPANION
    fi
    [ "$INSTALLED_VERSION" = "$PINNED_COMPANION" ] || \
      fail "Companion installé ($INSTALLED_COMPANION, version $INSTALLED_VERSION) != version testée ($PINNED_COMPANION): installation refusée (pin strict, manifeste $COMPAT_MANIFEST)"
    log "0b Companion épingle: $INSTALLED_COMPANION (version $INSTALLED_VERSION, manifeste) - OK"
  fi
fi

# --- 0c Réseau : WAN vérifié DHCP, LAN fixe paramétrable (décision admin) --
# Interdits inchangés : PAS de bascule WAN->fixe automatique (seule source de
# coupure SSH : le Pi reste en DHCP, adresse stable côté bail routeur).
# LAN : fixe sur l'interface détectée != interface de la session (SSH).
if [ "$TEST_MODE" != "1" ] && [ "$DRY_RUN" -eq 0 ]; then
  SSH_IFACE=$(ip route get "$(echo "$SSH_CONNECTION" | cut -d' ' -f1)" 2>/dev/null | sed -n 's/.* dev \([^ ]*\) .*/\1/p')
  WIRED_IFACES=$(ls /sys/class/net | grep -vE '^lo$|^wlan|^eth.*usb' | head -5)
  [ -z "$SSH_IFACE" ] && SSH_IFACE=$(ip route show default 2>/dev/null | sed -n 's/.* dev \([^ ]*\) .*/\1/p')
  LAN_IFACE=
  for iface in $WIRED_IFACES; do
    [ "$iface" != "$SSH_IFACE" ] && LAN_IFACE=$iface && break
  done
  # Repli : toutes les interfaces filaires hors route par défaut.
  if [ -z "$LAN_IFACE" ]; then
    for iface in $(ls /sys/class/net | grep -vE '^lo$|^wlan'); do
      [ "$iface" != "$SSH_IFACE" ] && LAN_IFACE=$iface && break
    done
  fi
  if [ -n "$LAN_IFACE" ]; then
    LAN_CONN=lan-$LAN_IFACE
    if nmcli connection show "$LAN_CONN" >/dev/null 2>&1; then
      log "0c LAN $LAN_IFACE déjà configuré ($LAN_CONN) - vérification adresse"
    else
      log "0c LAN $LAN_IFACE (session SSH sur $SSH_IFACE) - configuration fixe $LAN_ADDRESS"
      nmcli connection add type ethernet ifname "$LAN_IFACE" con-name "$LAN_CONN" \
        ipv4.method manual ipv4.addresses "$LAN_ADDRESS" ipv6.method ignore >/dev/null 2>&1 || \
        fail "configuration LAN $LAN_IFACE impossible"
      nmcli connection up "$LAN_CONN" >/dev/null 2>&1 || true
      log "0c LAN configuré : $LAN_IFACE -> $LAN_ADDRESS"
    fi
  else
    log "0c AVERTISSEMENT: aucune interface LAN distincte de SSH ($SSH_IFACE) - réseau LAN à configurer manuellement"
  fi
elif [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] 0c réseau : WAN reste DHCP (jamais de bascule fixe auto), LAN fixe paramétrable (--lan-address)"
fi

# --- 0d Boot sans attendre Internet : désactiver les wait-online -----------
# Reprise du correctif v4 §6.1 / v2 §8.9 : sans accès Internet sur le WAN ou
# sans porteuse sur le LAN, *-wait-online bloque network-online.target ~2 min
# et retarde Companion/serverCOM/mlc-agent (donc le kiosk) au démarrage.
# Le kiosk et l'agent fonctionnent sur le réseau local : ils doivent démarrer
# même sans Internet ; kiosk.sh boucle déjà jusqu'à disponibilité du backend.
if [ "$TEST_MODE" != "1" ] && [ "$DRY_RUN" -eq 0 ]; then
  systemctl disable --now systemd-networkd-wait-online.service >/dev/null 2>&1 || true
  systemctl reset-failed systemd-networkd-wait-online.service >/dev/null 2>&1 || true
  systemctl disable --now NetworkManager-wait-online.service >/dev/null 2>&1 || true
  systemctl reset-failed NetworkManager-wait-online.service >/dev/null 2>&1 || true
  log "0d wait-online désactivés (systemd-networkd + NetworkManager) : démarrage sans exiger Internet"
elif [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] 0d désactivation systemd-networkd-wait-online / NetworkManager-wait-online prévue"
fi

# Détection DSI via DRM : fonctionne avant labwc, sans wlr-randr.

if [ "$TEST_MODE" = "1" ]; then
  log "Mode test: préflight des paquets ignoré (racine isolée $PI5_ROOT)"
elif [ "$DRY_RUN" -eq 1 ]; then
  # Dry-run sur un Pi neuf : 0a n'installe rien, donc node/chromium/labwc…
  # manquent normalement. On LISTE sans bloquer : l'exécution réelle installera.
  MISSING_COMMANDS=
  for required_command in node curl systemctl visudo ss python3 \
    chromium labwc swaybg swayidle wlr-randr dbus-run-session; do
    command -v "$required_command" >/dev/null 2>&1 || \
      MISSING_COMMANDS="$MISSING_COMMANDS $required_command"
  done
  if [ -n "$MISSING_COMMANDS" ]; then
    log "[dry-run] commandes absentes:$MISSING_COMMANDS - seront installées par 0a à l'exécution réelle"
  fi
else
  MISSING_COMMANDS=
  for required_command in node curl systemctl visudo ss python3 \
    chromium labwc swaybg swayidle wlr-randr dbus-run-session; do
    command -v "$required_command" >/dev/null 2>&1 || \
      MISSING_COMMANDS="$MISSING_COMMANDS $required_command"
  done
  [ -z "$MISSING_COMMANDS" ] || \
    fail "Commandes/packages requis absents:$MISSING_COMMANDS (procédure v4 §3 : apt install chromium labwc xwayland fonts-dejavu curl swaybg swayidle wlr-randr)"
fi

# Détection DSI via DRM : fonctionne avant labwc, sans wlr-randr.
DSI_FIRST=
DSI_CONNECTED=
for status_path in "$DRM_CLASS_DIR"/card*-DSI-*/status; do
  [ -f "$status_path" ] || continue
  connector=$(basename "$(dirname "$status_path")")
  connector=${connector#card*-}
  [ -n "$DSI_FIRST" ] || DSI_FIRST=$connector
  if [ -z "$DSI_CONNECTED" ] && [ "$(cat "$status_path" 2>/dev/null)" = "connected" ]; then
    DSI_CONNECTED=$connector
  fi
done

KIOSK_PENDING=0
if [ -n "$KIOSK_OUTPUT" ]; then
  log "Connecteur imposé: $KIOSK_OUTPUT (rotation $KIOSK_ROTATION)"
elif [ -n "$DSI_CONNECTED" ]; then
  KIOSK_OUTPUT=$DSI_CONNECTED
  log "Sortie DSI détectée: $KIOSK_OUTPUT (connected) - rotation $KIOSK_ROTATION"
elif [ -n "$DSI_FIRST" ]; then
  KIOSK_OUTPUT=$DSI_FIRST
  KIOSK_PENDING=1
  warn "connecteur $DSI_FIRST exposé mais non connecté: kiosk configuré, rotation/tactile à valider"
else
  KIOSK_OUTPUT=$KIOSK_DEFAULT_OUTPUT
  KIOSK_PENDING=1
  warn "aucune sortie DSI détectée: kiosk configuré avec le connecteur de repli $KIOSK_DEFAULT_OUTPUT, rotation/tactile à valider"
fi

# Matrice tactile associée à la rotation (alignée sur tools/display-manager/lib/touch-config.js).
case "$KIOSK_ROTATION" in
  0)   TOUCH_MATRIX="1 0 0 0 1 0" ;;
  90)  TOUCH_MATRIX="0 -1 1 1 0 0" ;;
  180) TOUCH_MATRIX="-1 0 1 0 -1 1" ;;
  270) TOUCH_MATRIX="0 1 0 -1 0 1" ;;
esac

# ---------------------------------------------------------------------------
# 1/6 — Compte kiosk et autologin TTY1
# ---------------------------------------------------------------------------
log "1/6 Compte kiosk + autologin TTY1"
if [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] compte kiosk, home, .config/labwc et drop-in getty@tty1 (autologin kiosk)"
elif [ "$TEST_MODE" = "1" ]; then
  log "Mode test: création du compte kiosk ignorée (arborescence isolée)"
  install_owned_dir "$KIOSK_HOME" 0700
  install_owned_dir "$KIOSK_HOME/.config" 0700
  install_owned_dir "$LABWC_DIR" 0700
  mkdir -p "$GETTY_DIR"
  # shellcheck disable=SC1007,SC2016
  printf '%s\n' '[Service]' 'ExecStart=' \
    'ExecStart=-/sbin/agetty --autologin kiosk --noclear %I $TERM' \
    > "$GETTY_DIR/override.conf"
else
  if ! getent passwd kiosk >/dev/null 2>&1; then
    adduser --disabled-password --gecos '' kiosk
    usermod -aG audio,video,input,render kiosk
    log "Compte kiosk créé (audio,video,input,render)"
  fi
  install_owned_dir "$KIOSK_HOME" 0700
  install_owned_dir "$KIOSK_HOME/.config" 0700
  install_owned_dir "$LABWC_DIR" 0700
  install -d -m 0755 "$GETTY_DIR"
  # shellcheck disable=SC1007,SC2016
  printf '%s\n' '[Service]' 'ExecStart=' \
    'ExecStart=-/sbin/agetty --autologin kiosk --noclear %I $TERM' \
    > "$GETTY_DIR/override.conf"
fi

# ---------------------------------------------------------------------------
# 2/6 — Installateur canonique ServerCOM + Security
# ---------------------------------------------------------------------------
log "2/6 ServerCOM canonique + Security (double validation à la création)"

set -- --security-login "$SECURITY_LOGIN"
if [ "$PASSWORD_STDIN" -eq 1 ]; then
  set -- "$@" --security-password-stdin
fi
if [ "$SKIP_MLC_AGENT" -eq 1 ]; then
  set -- "$@" --skip-mlc-agent
fi

if [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] sh $COMPLETE_INSTALLER $* --dry-run"
elif [ "$TEST_MODE" = "1" ]; then
  log "Mode test: installateur canonique non exécuté (aucune mutation système)"
else
  ( cd "$ARTIFACT_DIR" && sh "$COMPLETE_INSTALLER" "$@" ) || \
    fail "install-servercom-complete.sh a échoué - aucune suite (voir journal ci-dessus)"
fi

# ---------------------------------------------------------------------------
# 3/6 — Intégration mlc-agent
# ---------------------------------------------------------------------------
log "3/6 mlc-agent"
if [ "$SKIP_MLC_AGENT" -eq 1 ]; then
  log "mlc-agent ignoré (--skip-mlc-agent)"
elif [ "$DRY_RUN" -eq 1 ] || [ "$TEST_MODE" = "1" ]; then
  log "[plan] mlc-agent installé par l'étape précédente (arbre /opt/ServerCOM/mlc-agent)"
else
  [ -f /usr/local/lib/mlc-agent/src/main.mjs ] || \
    fail "mlc-agent absent de /usr/local/lib/mlc-agent après l'installateur complet"
  log "mlc-agent présent (/usr/local/lib/mlc-agent) - aucune dépendance résolue sur le Pi"
fi

# ---------------------------------------------------------------------------
# 4/6 — Kiosk adaptatif
# ---------------------------------------------------------------------------
log "4/6 Kiosk adaptatif (connecteur=$KIOSK_OUTPUT, rotation=$KIOSK_ROTATION)"
if [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] kiosk: kiosk.sh, .profile, autostart (wlr-randr + swayidle) et rc.xml tactile"
else
  # Script Chromium du kiosk (procédure v4 §9) : jamais de chemin /home/mlcomp ici.
  cat > "$KIOSK_HOME/kiosk.sh" <<'KIOSK_EOF'
#!/bin/bash
set -eu

export XDG_RUNTIME_DIR="/run/user/$(id -u)"
for i in $(seq 1 200); do
  if [ -n "${WAYLAND_DISPLAY:-}" ] && [ -S "$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY" ]; then
    break
  fi
  sleep 0.1
done

swaybg -c 000000 &
SPLASH_PID=$!
until curl -fsS --max-time 1 http://127.0.0.1:8000 >/dev/null 2>&1; do sleep 0.5; done
until curl -fsS --max-time 1 http://127.0.0.1:3000/kiosk.html >/dev/null 2>&1; do sleep 0.5; done
kill "$SPLASH_PID" 2>/dev/null || true
wait "$SPLASH_PID" 2>/dev/null || true

exec chromium \
  --ozone-platform=wayland --enable-features=UseOzonePlatform \
  --noerrdialogs --disable-infobars --disable-session-crashed-bubble \
  --disable-pinch --overscroll-history-navigation=0 --disable-sync --no-first-run \
  --kiosk --hide-cursor --user-data-dir=/home/kiosk/.config/chromium-kiosk \
  --disable-background-timer-throttling --disable-renderer-backgrounding \
  --disable-backgrounding-occluded-windows \
  --disable-features=TranslateUI,IntensiveWakeUpThrottling,CalculateNativeWinOcclusion \
  --disable-gpu --disable-software-rasterizer http://127.0.0.1:3000/kiosk.html
KIOSK_EOF

  # labwc uniquement dans la session kiosk de TTY1, sans duplication.
  if ! grep -Fq 'exec dbus-run-session labwc' "$KIOSK_HOME/.profile" 2>/dev/null; then
    # shellcheck disable=SC2016
    printf '%s\n' '' \
      'if [ -z "$WAYLAND_DISPLAY" ] && [ "$(tty)" = "/dev/tty1" ]; then' \
      '  exec dbus-run-session labwc' \
      'fi' >> "$KIOSK_HOME/.profile"
  fi

  # autostart labwc templaté par le connecteur détecté (jamais une valeur figée).
  cat > "$LABWC_DIR/autostart" <<EOF
#!/bin/sh
wlr-randr --output $KIOSK_OUTPUT --transform $KIOSK_ROTATION

pkill swayidle 2>/dev/null || true
swayidle -w \\
  timeout 300 'wlr-randr --output $KIOSK_OUTPUT --off' \\
  resume 'wlr-randr --output $KIOSK_OUTPUT --on --transform $KIOSK_ROTATION' &

/home/kiosk/kiosk.sh &
EOF

  # rc.xml : unique bloc balisé category="touch" (contrat Display Manager).
  cat > "$LABWC_DIR/rc.xml" <<EOF
<?xml version="1.0"?>
<labwc_config>
  <!-- display-manager-touch:start -->
  <libinput>
    <device category="touch">
      <calibrationMatrix>$TOUCH_MATRIX</calibrationMatrix>
    </device>
  </libinput>
  <!-- display-manager-touch:end -->
</labwc_config>
EOF

  # Politique Chromium kiosk (procédure v4 §7.2).
  mkdir -p "$CHROMIUM_POLICY_DIR"
  cat > "$CHROMIUM_POLICY_DIR/kiosk.json" <<'POLICY_EOF'
{
  "TranslateEnabled": false,
  "DefaultBrowserSettingEnabled": false
}
POLICY_EOF

  if [ "$TEST_MODE" = "1" ]; then
    chmod 0755 "$KIOSK_HOME/kiosk.sh" "$LABWC_DIR/autostart"
    chmod 0644 "$LABWC_DIR/rc.xml" "$CHROMIUM_POLICY_DIR/kiosk.json"
  else
    chown kiosk:kiosk "$KIOSK_HOME/kiosk.sh" "$KIOSK_HOME/.profile" \
      "$LABWC_DIR/autostart" "$LABWC_DIR/rc.xml"
    chmod 0755 "$KIOSK_HOME/kiosk.sh" "$LABWC_DIR/autostart"
    chmod 0644 "$LABWC_DIR/rc.xml"
    chmod 0644 "$CHROMIUM_POLICY_DIR/kiosk.json"
    log "Kiosk configuré sous /home/kiosk (autostart + rc.xml templatés: $KIOSK_OUTPUT/$KIOSK_ROTATION)"
  fi

  # Reprobe différé Goodix (contournement validé terrain, procédure v2 §12) :
  # au boot le tactile peut rater son probe (I2C -121, connectique Pi 5).
  # Le service oneshot recharge goodix_ts après un délai ; bénin si le tactile
  # est sain (le module est déjà chargé, reprobe idempotent) - prévention > guérison.
  REPROBE_BINDIR=/usr/local/bin
  REPROBE_UNITDIR=/etc/systemd/system
  if [ "$TEST_MODE" = "1" ]; then
    REPROBE_BINDIR=$PI5_ROOT/usr/local/bin
    REPROBE_UNITDIR=$PI5_ROOT/etc/systemd/system
  fi
  mkdir -p "$REPROBE_BINDIR" "$REPROBE_UNITDIR"
  cat > "$REPROBE_BINDIR/goodix-reprobe.sh" <<'REPROBE_EOF'
#!/bin/sh
# Reprobe différé du tactile Goodix (procédure v2 §12.4, validée terrain).
sleep 8
modprobe -r goodix_ts 2>/dev/null || true
sleep 2
modprobe goodix_ts 2>/dev/null || true
exit 0
REPROBE_EOF
  chmod 0755 "$REPROBE_BINDIR/goodix-reprobe.sh"
  cat > "$REPROBE_UNITDIR/goodix-reprobe.service" <<'REPROBE_SVC_EOF'
[Unit]
Description=Delayed reprobe of Goodix touchscreen (MLC Companion)
After=multi-user.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/goodix-reprobe.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
REPROBE_SVC_EOF
  if [ "$TEST_MODE" = "1" ]; then
    log "[mode test] goodix-reprobe écrit dans l'arborescence isolée (aucun systemctl)"
  else
    systemctl daemon-reload
    systemctl enable goodix-reprobe.service >/dev/null 2>&1 || \
      warn "goodix-reprobe.service non activé"
    log "goodix-reprobe.service installé (reprobe différé goodix_ts au boot)"
  fi
fi

if [ "$KIOSK_PENDING" -eq 1 ]; then
  log "Kiosk: rotation/tactile à valider (aucun écran DSI connecté détecté à l'installation)"
fi

# ---------------------------------------------------------------------------
# 5/6 — Wi-Fi laissé désactivé (mais PRÊT pour l'activation UI)
# ---------------------------------------------------------------------------
log "5/6 Wi-Fi"
log "Wi-Fi DESACTIVE par defaut: aucune écriture hostapd/dnsmasq, aucun démarrage d'AP."
log "Activation par l'opérateur dans l'UI ServerCOM (mlc-networkctl / routes net-config existantes)."

# Préparation de l'activation UI — artefacts d'image Lite neuve (2026-12-09) :
#   - hostapd arrive MASKED : un filtre systemd empêche tout enable/start UI.
#   - NetworkManager ne RELIT pas sa règle unmanaged-wlan0 posée par l'install :
#     il garde la main sur wlan0, et le `networkctl reload` du helper échoue
#     (exit 1) tant que NM n'a pas relâché l'interface.
# Les deux correctifs sont bénins (no-op si déjà en place) : sans eux, la
# PREMIERE activation Wi-Fi depuis l'UI échoue à coup sûr sur image neuve.
if [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] Wi-Fi prêt: création prévue $WIFI_UNMANAGED_FILE et $WIFI_DISABLED_NETWORK (0644, aucune écriture)"
else
  write_wifi_ready_file "$WIFI_UNMANAGED_FILE" "[keyfile]
unmanaged-devices=interface-name:wlan0
"
  write_wifi_ready_file "$WIFI_DISABLED_NETWORK" "# MLC Companion: Wi-Fi désactivé par défaut.
# Fichier networkd neutre en attente de l'activation UI.
# mlc-networkctl remplacera ce fichier par la configuration AP active.
"
  [ -f "$WIFI_UNMANAGED_FILE" ] || fail "règle NetworkManager unmanaged absente après écriture"
  [ -f "$WIFI_DISABLED_NETWORK" ] || fail "fichier networkd Wi-Fi en attente absent après écriture"
  [ "$(stat -c '%a' "$WIFI_UNMANAGED_FILE")" = "644" ] || fail "permissions invalides pour $WIFI_UNMANAGED_FILE"
  [ "$(stat -c '%a' "$WIFI_DISABLED_NETWORK")" = "644" ] || fail "permissions invalides pour $WIFI_DISABLED_NETWORK"
  if ! grep -Fx '[keyfile]' "$WIFI_UNMANAGED_FILE" >/dev/null || \
     ! grep -Fx 'unmanaged-devices=interface-name:wlan0' "$WIFI_UNMANAGED_FILE" >/dev/null; then
    fail "contenu invalide de la règle NetworkManager unmanaged"
  fi
  grep -F 'Wi-Fi désactivé par défaut' "$WIFI_DISABLED_NETWORK" >/dev/null || \
    fail "contenu invalide du fichier networkd Wi-Fi en attente"
  log "Wi-Fi prêt: règle unmanaged et fichier networkd neutre en attente créés (0644 ; AP toujours désactivé)."
fi

if [ "$DRY_RUN" -eq 0 ] && [ "$TEST_MODE" != "1" ]; then
  if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q "^hostapd.service"; then
    systemctl unmask hostapd.service >/dev/null 2>&1 || true
    log "hostapd démasqué (prêt pour l'activation UI ; aucune écriture de configuration)."
  fi
  if systemctl is-active NetworkManager >/dev/null 2>&1; then
    systemctl reload NetworkManager 2>/dev/null || true
    log "NetworkManager rechargé (relit la règle unmanaged-wlan0 ; wlan0 passe en unmanaged)."
  fi
  if command -v nmcli >/dev/null 2>&1; then
    NMCLI_WIFI_STATUS=$(nmcli device status 2>&1 || true)
    log "État NetworkManager après préparation Wi-Fi:\n$NMCLI_WIFI_STATUS"
    printf '%s\n' "$NMCLI_WIFI_STATUS" | grep -Eq '^wlan0[[:space:]]+.*unmanaged' || \
      warn "NetworkManager ne signale pas wlan0 unmanaged : vérifier nmcli device status avant l'activation UI"
  fi
fi

# ---------------------------------------------------------------------------
# 6/6 — Recette locale
# ---------------------------------------------------------------------------
log "6/6 Recette locale"
if [ "$DRY_RUN" -eq 1 ]; then
  log "[dry-run] recette: services, credentials, fichiers kiosk, statut Display Manager"
elif [ "$TEST_MODE" = "1" ]; then
  log "Mode test: recette système ignorée"
  [ -f "$LABWC_DIR/autostart" ] || fail "autostart kiosk absent après installation"
  [ -f "$LABWC_DIR/rc.xml" ] || fail "rc.xml kiosk absent après installation"
  [ -f "$KIOSK_HOME/kiosk.sh" ] || fail "kiosk.sh absent après installation"
else
  systemctl daemon-reload
  systemctl is-active --quiet serverCOM.service || fail "serverCOM.service inactif"
  systemctl is-enabled --quiet serverCOM.service || fail "serverCOM.service non activé au boot"
  [ -f /var/lib/servercom/security/credentials.json ] || fail "credentials Security absents"
  for kiosk_file in "$KIOSK_HOME/kiosk.sh" "$LABWC_DIR/autostart" "$LABWC_DIR/rc.xml"; do
    [ -f "$kiosk_file" ] || fail "Fichier kiosk absent: $kiosk_file"
  done
  if [ -x /usr/local/sbin/mlc-displayctl ]; then
    /usr/local/sbin/mlc-displayctl status >/dev/null 2>&1 || \
      warn "mlc-displayctl status indisponible: vérifier le kiosk après reboot"
  fi
  if [ "$SKIP_MLC_AGENT" -eq 0 ]; then
    # Démarrer l'agent installé (enable --now) plutôt que seulement prévenir :
    # l'installation doit laisser une machine entièrement opérationnelle.
    systemctl enable --now mlc-agent.service >/dev/null 2>&1 || \
      warn "mlc-agent.service non activable (vérifier journalctl -u mlc-agent.service)"
    systemctl is-active --quiet mlc-agent.service || \
      warn "mlc-agent.service inactif après enable --now (vérifier journalctl -u mlc-agent.service)"
    # Redémarrer le runtime pour qu'il consomme l'état final (agent présent).
    systemctl restart serverCOM.service >/dev/null 2>&1 || \
      warn "serverCOM.service non redémarré"
    systemctl is-active --quiet serverCOM.service || fail "serverCOM.service inactif après redémarrage"
  fi
  if command -v ip >/dev/null 2>&1; then
    DEFAULT_ROUTES=$(ip route show default 2>&1 || true)
    log "Recette routes par défaut:\n$DEFAULT_ROUTES"
  else
    warn "ip indisponible : routes par défaut non listées"
  fi
  if command -v nmcli >/dev/null 2>&1; then
    NMCLI_DEVICES=$(nmcli device status 2>&1 || true)
    log "Recette interfaces et gestionnaires NetworkManager:\n$NMCLI_DEVICES"
  else
    warn "nmcli indisponible : gestionnaire des interfaces non listé"
  fi
fi

if [ "$TEST_MODE" != "1" ] && [ "$DRY_RUN" -eq 0 ]; then
  if [ "$SKIP_REBOOT" -eq 1 ]; then
    log "Fin. Reboot laissé à l'opérateur (--skip-reboot) : valider kiosk/autologin au prochain boot (procédure v4 §10)."
  else
    log "Fin. Reboot automatique pour valider kiosk/autologin (procédure v4 §10)..."
    sync
    systemctl reboot
  fi
else
  log "Fin. Reboot requis pour valider kiosk/autologin, puis cold boot (procédure v4 §10)."
fi
