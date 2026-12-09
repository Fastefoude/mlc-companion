#!/bin/sh
set -eu

INSTALL_ROOT=${SERVERCOM_INSTALL_ROOT:-}
SERVICE_NAME=serverCOM.service
DRY_RUN=0
IN_PLACE_MODE=0
DRM_CLASS_DIR=/sys/class/drm

usage() {
  cat <<'EOF'
Usage: install-servercom.sh [--dry-run]

Configure directement le dossier ServerCOM présent dans /opt/ServerCOM,
installe les helpers livrés, écrit serverCOM.service et contrôle le démarrage.

Options:
  --dry-run   affiche les mutations prévues sans modifier le Pi
  -h, --help  affiche cette aide
EOF
}

log() {
  printf '%s\n' "[servercom-install] $*"
}

report_dsi_outputs() {
  dsi_found=0
  dsi_connected=0
  for status_path in "$DRM_CLASS_DIR"/card*-DSI-*/status; do
    [ -f "$status_path" ] || continue
    dsi_found=1
    connector_dir=${status_path%/status}
    connector_name=${connector_dir##*/}
    connector_name=${connector_name#*-}
    connector_status=$(cat "$status_path" 2>/dev/null || printf 'unknown')
    case "$connector_status" in
      connected|disconnected|unknown) ;;
      *) connector_status=unknown ;;
    esac
    [ "$connector_status" = connected ] && dsi_connected=1
    log "Sortie DSI détectée: $connector_name ($connector_status)"
  done
  if [ "$dsi_found" -eq 0 ]; then
    log "AVERTISSEMENT: aucune sortie DSI détectée dans $DRM_CLASS_DIR; kiosk, rotation et tactile restent à valider."
  elif [ "$dsi_connected" -eq 0 ]; then
    log "AVERTISSEMENT: aucune sortie DSI connectée; vérifier écran, nappe et connecteurs avant la configuration kiosk."
  fi
}

fail() {
  printf '%s\n' "[servercom-install] ERREUR: $*" >&2
  exit 1
}

if [ "${SERVERCOM_INSTALL_TEST_MODE:-0}" = "1" ]; then
  [ -n "$INSTALL_ROOT" ] && [ -d "$INSTALL_ROOT" ] || fail "Le mode de test exige un root isolé non vide"
  CANONICAL_INSTALL_ROOT=$(CDPATH= cd -- "$INSTALL_ROOT" 2>/dev/null && pwd -P) || \
    fail "Le mode de test exige un root isolé non vide"
  [ "$CANONICAL_INSTALL_ROOT" != "/" ] || fail "Le mode de test exige un root isolé non vide"
  [ -f "$CANONICAL_INSTALL_ROOT/.servercom-install-harness" ] || \
    fail "Le mode de test exige le marqueur .servercom-install-harness dans le root isolé"
  for protected_path in /opt /etc /usr /var /home /root; do
    case "$CANONICAL_INSTALL_ROOT/" in
      "$protected_path/"*) fail "Le mode de test refuse une arborescence privilégiée de production" ;;
    esac
    case "$protected_path/" in
      "$CANONICAL_INSTALL_ROOT/"*) fail "Le mode de test refuse une arborescence privilégiée de production" ;;
    esac
  done
  INSTALL_ROOT=$CANONICAL_INSTALL_ROOT
elif [ -n "$INSTALL_ROOT" ]; then
  fail "SERVERCOM_INSTALL_ROOT est réservé au harness local"
fi
TARGET_DIR="${INSTALL_ROOT}/opt/ServerCOM"
SERVICE_USER=servercom
PERSISTENT_STATE_ROOT="${INSTALL_ROOT}/var/lib/servercom"
PERSISTENT_CONFIG_PATH="$PERSISTENT_STATE_ROOT/config.json"
PERSISTENT_PROJECT_PATH="$PERSISTENT_STATE_ROOT/project.json"
PERSISTENT_ASSETS_DIR="$PERSISTENT_STATE_ROOT/assets"
PERSISTENT_SURFACE_PLUS_CONFIG_PATH="$PERSISTENT_STATE_ROOT/surface-plus.config.json"
LOCK_DIR="${INSTALL_ROOT}/run/lock/servercom-install.lock"
SYSTEM_UNIT_PATH="${INSTALL_ROOT}/etc/systemd/system/$SERVICE_NAME"
HELPER_BIN_DIR="${INSTALL_ROOT}/usr/local/sbin"
SUDOERS_DIR="${INSTALL_ROOT}/etc/sudoers.d"
MODULE_STATE_ROOT="${INSTALL_ROOT}/var/lib/servercom/companion-module-manager"

assert_harness_path() {
  candidate=$1
  resolved=$(realpath -m -- "$candidate") || fail "Impossible de résoudre le chemin de harness: $candidate"
  case "$resolved" in
    "$INSTALL_ROOT"|"$INSTALL_ROOT"/*) ;;
    *) fail "Le chemin de harness sort du root isolé: $candidate -> $resolved" ;;
  esac
}

validate_harness_destinations() {
  [ -n "$INSTALL_ROOT" ] || return 0
  for sandbox_path in \
    "$TARGET_DIR" "$LOCK_DIR" "$SYSTEM_UNIT_PATH" \
    "$HELPER_BIN_DIR/mlc-networkctl" "$HELPER_BIN_DIR/mlc-modulectl" \
    "$HELPER_BIN_DIR/mlc-firewallctl" "$HELPER_BIN_DIR/mlc-rebootctl" "$HELPER_BIN_DIR/mlc-displayctl" \
    "$SUDOERS_DIR/mlc-networkctl" "$SUDOERS_DIR/mlc-modulectl" \
    "$SUDOERS_DIR/mlc-firewallctl" "$SUDOERS_DIR/mlc-rebootctl" "$SUDOERS_DIR/mlc-displayctl" \
    "$MODULE_STATE_ROOT" "$MODULE_STATE_ROOT/uploads" "$MODULE_STATE_ROOT/work" \
    "$MODULE_STATE_ROOT/quarantine" "$MODULE_STATE_ROOT/exports" \
    "$PERSISTENT_STATE_ROOT" "$PERSISTENT_CONFIG_PATH" "$PERSISTENT_PROJECT_PATH" \
    "$PERSISTENT_ASSETS_DIR" "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH" \
    "$INSTALL_ROOT/var/tmp"; do
    assert_harness_path "$sandbox_path"
  done
}

validate_harness_destinations

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '[dry-run]'
    for arg in "$@"; do
      printf ' %s' "$(printf '%s' "$arg" | sed "s/'/'\\\\''/g")"
    done
    printf '\n'
    return 0
  fi
  "$@"
}

require_file() {
  [ -f "$1" ] || fail "Fichier requis absent: $1"
}

require_dir() {
  [ -d "$1" ] || fail "Dossier requis absent: $1"
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Commande requise absente: $1"
}

same_path() {
  [ "$(CDPATH= cd -- "$1" && pwd -P)" = "$(CDPATH= cd -- "$2" && pwd -P)" ]
}

wait_for_http() {
  attempt=1
  while [ "$attempt" -le 10 ]; do
    if curl -fsS http://127.0.0.1:3000/api/ready >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    attempt=$((attempt + 1))
  done
  return 1
}

case "${1:-}" in
  -h|--help)
    usage
    exit 0
    ;;
  --dry-run)
    DRY_RUN=1
    ;;
  '')
    ;;
  *)
    usage >&2
    fail "Option inconnue: $1"
    ;;
esac

[ "$(id -u)" -eq 0 ] || fail "Exécuter avec sudo sh installateur/install-servercom.sh"

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
SOURCE_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)

for command_name in node python3 systemctl visudo install tar curl ss stat chown chmod realpath find useradd; do
  require_command "$command_name"
done

NODE_MAJOR=$(node -p 'Number(process.versions.node.split(".")[0])')
[ "$NODE_MAJOR" -ge 18 ] || fail "Node.js 18 ou supérieur requis (détecté: $(node --version))"
python3 -c 'import serial' >/dev/null 2>&1 || fail "Module Python pyserial absent; il doit être préinstallé avant le transfert"
report_dsi_outputs

ensure_service_user() {
  if id "$SERVICE_USER" >/dev/null 2>&1; then
    return 0
  fi
  useradd --system --user-group --home-dir /var/lib/servercom --shell /usr/sbin/nologin "$SERVICE_USER" \
    || fail "Création impossible de l’utilisateur système $SERVICE_USER"
}

ensure_service_user
systemctl cat companion.service >/dev/null 2>&1 || fail "companion.service introuvable"

for required_path in \
  "$SOURCE_DIR/index.js" \
  "$SOURCE_DIR/package.json" \
  "$SOURCE_DIR/config.json" \
  "$SOURCE_DIR/project.json" \
  "$SOURCE_DIR/src" \
  "$SOURCE_DIR/tools" \
  "$SOURCE_DIR/node_modules" \
  "$SOURCE_DIR/surface_plus/pico_companion_surface_bootfix_full.py" \
  "$SOURCE_DIR/tools/net-config-api/privileged/install-helper.sh" \
  "$SOURCE_DIR/tools/companion-module-manager/privileged/install-helper.sh" \
  "$SOURCE_DIR/tools/security/privileged/install-helper.sh" \
  "$SOURCE_DIR/tools/manager/privileged/install-reboot-helper.sh" \
  "$SOURCE_DIR/tools/display-manager/privileged/install-helper.sh"; do
  case "$required_path" in
    */src|*/tools|*/node_modules)
      require_dir "$required_path"
      ;;
    *)
      require_file "$required_path"
      ;;
  esac
done

if [ -d "$TARGET_DIR" ] && same_path "$SOURCE_DIR" "$TARGET_DIR"; then
  IN_PLACE_MODE=1
fi

if [ "$DRY_RUN" -eq 1 ]; then
  log "Mode dry-run: source=$SOURCE_DIR destination=$TARGET_DIR"
  log "Les contrôles de prérequis ont réussi; aucune mutation ne sera exécutée."
  printf '%s\n' '[dry-run] arrêt conditionnel de serverCOM.service'
  printf '%s\n' '[dry-run] sauvegarde de project.json, config.json et public/img'
  printf '%s\n' '[dry-run] déploiement sans niveau /opt/ServerCOM/ServerCOM'
  printf '%s\n' '[dry-run] installation des cinq helpers, unité systemd et validations HTTP'
  exit 0
fi

if [ -n "$INSTALL_ROOT" ]; then
  validate_harness_destinations
  mkdir -p "${INSTALL_ROOT}/run/lock" "${INSTALL_ROOT}/var/tmp" "${INSTALL_ROOT}/opt" \
    "${INSTALL_ROOT}/etc/systemd/system" "${INSTALL_ROOT}/etc/sudoers.d" "${INSTALL_ROOT}/usr/local/sbin"
fi

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  fail "Une autre installation ServerCOM est déjà en cours"
fi
cleanup_lock() {
  rmdir "$LOCK_DIR" 2>/dev/null || true
}

STAMP=$(date +%Y%m%d-%H%M%S)
WORK_DIR=$(mktemp -d "${INSTALL_ROOT}/var/tmp/servercom-install.XXXXXX")
STATE_DIR="$WORK_DIR/state"
UNIT_FILE="$WORK_DIR/serverCOM.service"
ROLLBACK_DIR="${INSTALL_ROOT}/opt/ServerCOM.rollback-$STAMP"
[ -z "$INSTALL_ROOT" ] || assert_harness_path "$ROLLBACK_DIR"
INSTALL_COMMITTED=0
TARGET_REPLACED=0
SERVICE_WAS_ACTIVE=0
SERVICE_WAS_ENABLED=0
UNIT_WAS_PRESENT=0
UNIT_BACKUP_READY=0
HELPER_BACKUP_READY=0
PERSISTENT_STATE_BACKUP_READY=0
ROLLBACK_FAILED=0
STAGING_DIR=
cleanup_work() {
  rm -rf "$WORK_DIR"
}

backup_helper_artifacts() {
  mkdir -p "$STATE_DIR/helpers" "$STATE_DIR/sudoers" "$STATE_DIR/module-dirs"
  for artifact in mlc-networkctl mlc-modulectl mlc-firewallctl mlc-rebootctl mlc-displayctl; do
    [ -f "$HELPER_BIN_DIR/$artifact" ] && cp -a "$HELPER_BIN_DIR/$artifact" "$STATE_DIR/helpers/$artifact"
    [ -f "$SUDOERS_DIR/$artifact" ] && cp -a "$SUDOERS_DIR/$artifact" "$STATE_DIR/sudoers/$artifact"
  done
  for entry in root uploads work quarantine exports; do
    if [ "$entry" = root ]; then path=$MODULE_STATE_ROOT; else path="$MODULE_STATE_ROOT/$entry"; fi
    if [ -d "$path" ]; then
      : > "$STATE_DIR/module-dirs/$entry.present"
      stat -c '%a %u %g' "$path" > "$STATE_DIR/module-dirs/$entry.meta"
    fi
  done
  HELPER_BACKUP_READY=1
}

rollback_error() {
  log "ÉCHEC CRITIQUE DU ROLLBACK: $*" >&2
  ROLLBACK_FAILED=1
}

restore_helper_artifacts() {
  [ "$HELPER_BACKUP_READY" -eq 1 ] || return 0
  for artifact in mlc-networkctl mlc-modulectl mlc-firewallctl mlc-rebootctl mlc-displayctl; do
    if [ -f "$STATE_DIR/helpers/$artifact" ]; then
      cp -a "$STATE_DIR/helpers/$artifact" "$HELPER_BIN_DIR/$artifact" || rollback_error "restauration helper $artifact"
    else
      rm -f "$HELPER_BIN_DIR/$artifact" || rollback_error "suppression helper $artifact"
    fi
    if [ -f "$STATE_DIR/sudoers/$artifact" ]; then
      cp -a "$STATE_DIR/sudoers/$artifact" "$SUDOERS_DIR/$artifact" || rollback_error "restauration sudoers $artifact"
    else
      rm -f "$SUDOERS_DIR/$artifact" || rollback_error "suppression sudoers $artifact"
    fi
  done
  for entry in exports quarantine work uploads root; do
    if [ "$entry" = root ]; then path=$MODULE_STATE_ROOT; else path="$MODULE_STATE_ROOT/$entry"; fi
    if [ -f "$STATE_DIR/module-dirs/$entry.present" ]; then
      mkdir -p "$path" || rollback_error "recréation $path"
      if read -r mode uid gid < "$STATE_DIR/module-dirs/$entry.meta"; then
        chown "$uid:$gid" "$path" || rollback_error "propriétaire $path"
        chmod "$mode" "$path" || rollback_error "mode $path"
      else
        rollback_error "métadonnées absentes pour $path"
      fi
    else
      rm -rf "$path" || rollback_error "suppression $path"
    fi
  done
}

backup_persistent_state() {
  mkdir -p "$STATE_DIR/persistent-state"
  if [ -d "$PERSISTENT_STATE_ROOT" ]; then
    : > "$STATE_DIR/persistent-state.present"
    cp -a "$PERSISTENT_STATE_ROOT/." "$STATE_DIR/persistent-state/" || fail "Sauvegarde impossible de l’état persistant"
  fi
  PERSISTENT_STATE_BACKUP_READY=1
}

restore_persistent_state() {
  [ "$PERSISTENT_STATE_BACKUP_READY" -eq 1 ] || return 0
  rm -rf "$PERSISTENT_STATE_ROOT" || rollback_error "suppression de l’état persistant"
  if [ -f "$STATE_DIR/persistent-state.present" ]; then
    mkdir -p "$PERSISTENT_STATE_ROOT" || rollback_error "recréation de l’état persistant"
    cp -a "$STATE_DIR/persistent-state/." "$PERSISTENT_STATE_ROOT/" || rollback_error "restauration de l’état persistant"
  fi
}

rollback_install() {
  log "Retour arrière automatique après échec" >&2
  if [ -f "$SYSTEM_UNIT_PATH" ] || systemctl is-active --quiet "$SERVICE_NAME"; then
    systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || rollback_error "arrêt du service"
  fi
  if [ "$TARGET_REPLACED" -eq 1 ]; then
    rm -rf "$TARGET_DIR" || rollback_error "suppression de la cible incomplète"
    if [ -d "$ROLLBACK_DIR" ]; then
      mv "$ROLLBACK_DIR" "$TARGET_DIR" || rollback_error "restauration du dossier applicatif"
    fi
  fi
  if [ "$UNIT_BACKUP_READY" -eq 1 ]; then
    if [ -f "$STATE_DIR/serverCOM.service" ]; then
      cp -a "$STATE_DIR/serverCOM.service" "$SYSTEM_UNIT_PATH" || rollback_error "restauration de l’unité"
    elif [ "$UNIT_WAS_PRESENT" -eq 0 ]; then
      rm -f "$SYSTEM_UNIT_PATH" || rollback_error "suppression de l’unité nouvelle"
    fi
  fi
  restore_helper_artifacts
  restore_persistent_state
  systemctl daemon-reload >/dev/null 2>&1 || rollback_error "daemon-reload"
  if [ "$SERVICE_WAS_ENABLED" -eq 1 ]; then
    systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || rollback_error "réactivation du service"
  elif [ "$UNIT_BACKUP_READY" -eq 1 ] && [ "$UNIT_WAS_PRESENT" -eq 1 ]; then
    systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || rollback_error "désactivation du service"
  fi
  if [ "$SERVICE_WAS_ACTIVE" -eq 1 ]; then
    systemctl start "$SERVICE_NAME" >/dev/null 2>&1 || rollback_error "redémarrage du service"
  fi
  [ "$ROLLBACK_FAILED" -eq 0 ]
}

finish_install() {
  status=$?
  trap - EXIT HUP INT TERM
  set +e
  if [ "$status" -ne 0 ] && [ "$INSTALL_COMMITTED" -ne 1 ]; then
    rollback_status=0
    rollback_install || rollback_status=$?
    if [ "$rollback_status" -ne 0 ]; then
      log "Le rollback est incomplet; intervention manuelle requise" >&2
      status=70
    fi
  fi
  [ -n "$STAGING_DIR" ] && rm -rf "$STAGING_DIR"
  cleanup_work
  cleanup_lock
  exit "$status"
}

trap finish_install EXIT
trap 'exit 130' HUP INT TERM

log "Source: $SOURCE_DIR"
log "Destination: $TARGET_DIR"

mkdir -p "$STATE_DIR"
if [ -f "$SYSTEM_UNIT_PATH" ]; then
  UNIT_WAS_PRESENT=1
  cp -a "$SYSTEM_UNIT_PATH" "$STATE_DIR/serverCOM.service"
fi
UNIT_BACKUP_READY=1

if systemctl is-enabled --quiet "$SERVICE_NAME"; then
  SERVICE_WAS_ENABLED=1
fi
if systemctl is-active --quiet "$SERVICE_NAME"; then
  SERVICE_WAS_ACTIVE=1
  log "Arrêt de $SERVICE_NAME"
  systemctl stop "$SERVICE_NAME"
fi

if [ "$IN_PLACE_MODE" -eq 1 ]; then
  log "Configuration directe du dossier déjà présent dans $TARGET_DIR"
else
  if [ -d "$TARGET_DIR" ]; then
    log "Sauvegarde de l’état machine existant"
    [ -f "$TARGET_DIR/config.json" ] && cp -a "$TARGET_DIR/config.json" "$STATE_DIR/config.json"
    [ -f "$TARGET_DIR/project.json" ] && cp -a "$TARGET_DIR/project.json" "$STATE_DIR/project.json"
    [ -d "$TARGET_DIR/public/img" ] && cp -a "$TARGET_DIR/public/img" "$STATE_DIR/public-img"
    [ -f "$TARGET_DIR/tools/surface-plus/surface-plus.config.json" ] && \
      cp -a "$TARGET_DIR/tools/surface-plus/surface-plus.config.json" "$STATE_DIR/surface-plus.config.json"
  fi

  STAGING_DIR=$(mktemp -d "${INSTALL_ROOT}/opt/.servercom-stage.XXXXXX")
  validate_harness_destinations
  log "Préparation de la version transférée"
  tar -C "$SOURCE_DIR" -cf - . | tar -C "$STAGING_DIR" -xf -

  if [ -d "$TARGET_DIR" ]; then
    log "Conservation de l’ancienne version: $ROLLBACK_DIR"
    mv "$TARGET_DIR" "$ROLLBACK_DIR"
    TARGET_REPLACED=1
  fi
  mv "$STAGING_DIR" "$TARGET_DIR"
  STAGING_DIR=
  TARGET_REPLACED=1
fi

prepare_persistent_state() {
  install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0700 "$PERSISTENT_STATE_ROOT"
  install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0700 "$PERSISTENT_ASSETS_DIR"

  if [ ! -f "$PERSISTENT_CONFIG_PATH" ]; then
    if [ -f "$STATE_DIR/config.json" ]; then source_file="$STATE_DIR/config.json"; else source_file="$SOURCE_DIR/config.json"; fi
    cp -a "$source_file" "$PERSISTENT_CONFIG_PATH"
  fi
  if [ ! -f "$PERSISTENT_PROJECT_PATH" ]; then
    if [ -f "$STATE_DIR/project.json" ]; then source_file="$STATE_DIR/project.json"; else source_file="$SOURCE_DIR/project.json"; fi
    cp -a "$source_file" "$PERSISTENT_PROJECT_PATH"
  fi
  if [ ! -f "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH" ] && [ -f "$SOURCE_DIR/tools/surface-plus/surface-plus.config.json" ]; then
    if [ -f "$STATE_DIR/surface-plus.config.json" ]; then source_file="$STATE_DIR/surface-plus.config.json"; else source_file="$SOURCE_DIR/tools/surface-plus/surface-plus.config.json"; fi
    cp -a "$source_file" "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH"
  fi
  if [ -z "$(find "$PERSISTENT_ASSETS_DIR" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
    if [ -d "$STATE_DIR/public-img" ]; then source_dir="$STATE_DIR/public-img"; else source_dir="$SOURCE_DIR/public/img"; fi
    [ -d "$source_dir" ] && cp -a "$source_dir/." "$PERSISTENT_ASSETS_DIR/"
  fi
  chown "$SERVICE_USER:$SERVICE_USER" "$PERSISTENT_STATE_ROOT" "$PERSISTENT_CONFIG_PATH" "$PERSISTENT_PROJECT_PATH" "$PERSISTENT_ASSETS_DIR" || fail "Propriétaire invalide de l’état ServerCOM"
  [ ! -f "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH" ] || chown "$SERVICE_USER:$SERVICE_USER" "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH"
  chmod 0700 "$PERSISTENT_STATE_ROOT" "$PERSISTENT_ASSETS_DIR"
  chmod 0600 "$PERSISTENT_CONFIG_PATH" "$PERSISTENT_PROJECT_PATH"
  [ ! -f "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH" ] || chmod 0600 "$PERSISTENT_SURFACE_PLUS_CONFIG_PATH"
}

backup_persistent_state
prepare_persistent_state

find "$TARGET_DIR" -exec chown root:"$SERVICE_USER" {} +
# Un artefact peut avoir été extrait avec umask 077 : le service doit lire les fichiers et traverser les répertoires,
# sans jamais pouvoir écrire dans le code livré.
find "$TARGET_DIR" -type d -exec chmod 0750 {} +
find "$TARGET_DIR" -type f -exec chmod g+r {} +
find "$TARGET_DIR" -type f -perm /0111 -exec chmod g+rx {} +
chmod -R go-w "$TARGET_DIR"

cat > "$UNIT_FILE" <<'EOF'
[Unit]
Description=ServerCOM - Service Node.js local
After=network.target companion.service
Requires=companion.service

[Service]
Type=simple
User=servercom
WorkingDirectory=/opt/ServerCOM
ExecStart=/usr/bin/node /opt/ServerCOM/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=SERVERCOM_STATE_DIR=/var/lib/servercom
Environment=DISPLAY_MANAGER_KIOSK_HOME=/home/kiosk
Environment=SERVERLOG_COMPANION_PUBLISH=1

[Install]
WantedBy=multi-user.target
EOF
validate_harness_destinations
install -o root -g root -m 0644 "$UNIT_FILE" "$SYSTEM_UNIT_PATH"

log "Installation des helpers privilégiés versionnés"
validate_harness_destinations
backup_helper_artifacts
install_helper() {
  helper_name=$1
  helper_path=$2
  validate_harness_destinations
  if [ "${SERVERCOM_INSTALL_TEST_MODE:-0}" = "1" ]; then
    case "$helper_name" in
      network) artifact=mlc-networkctl ;;
      modules) artifact=mlc-modulectl ;;
      security) artifact=mlc-firewallctl ;;
      reboot) artifact=mlc-rebootctl ;;
      display) artifact=mlc-displayctl ;;
      *) return 64 ;;
    esac
    printf 'test helper %s\n' "$helper_name" > "$HELPER_BIN_DIR/$artifact"
    printf 'test sudoers %s\n' "$helper_name" > "$SUDOERS_DIR/$artifact"
    if [ "$helper_name" = modules ]; then
      mkdir -p "$MODULE_STATE_ROOT/uploads" "$MODULE_STATE_ROOT/work" "$MODULE_STATE_ROOT/quarantine" "$MODULE_STATE_ROOT/exports"
      chmod 0750 "$MODULE_STATE_ROOT" "$MODULE_STATE_ROOT/uploads"
      chmod 0700 "$MODULE_STATE_ROOT/work" "$MODULE_STATE_ROOT/quarantine"
      chmod 0770 "$MODULE_STATE_ROOT/exports"
      chown root:"$SERVICE_USER" "$MODULE_STATE_ROOT" "$MODULE_STATE_ROOT/exports"
      chown "$SERVICE_USER:$SERVICE_USER" "$MODULE_STATE_ROOT/uploads"
      chown root:root "$MODULE_STATE_ROOT/work" "$MODULE_STATE_ROOT/quarantine"
    fi
    [ "${SERVERCOM_INSTALL_TEST_FAIL_HELPER:-}" = "$helper_name" ] && return 42
    return 0
  fi
  sh "$helper_path"
}
(
  cd "$TARGET_DIR"
  install_helper network tools/net-config-api/privileged/install-helper.sh
  install_helper modules tools/companion-module-manager/privileged/install-helper.sh
  install_helper security tools/security/privileged/install-helper.sh
  install_helper reboot tools/manager/privileged/install-reboot-helper.sh
  install_helper display tools/display-manager/privileged/install-helper.sh
)

systemctl daemon-reload
systemctl enable --now "$SERVICE_NAME"
systemctl is-active --quiet "$SERVICE_NAME" || fail "$SERVICE_NAME est inactif"
systemctl is-active --quiet companion.service || fail "companion.service est inactif"
systemctl is-enabled --quiet "$SERVICE_NAME" || fail "$SERVICE_NAME n’est pas activé"
systemctl is-enabled --quiet companion.service || fail "companion.service n’est pas activé"

if ! wait_for_http; then
  journalctl -u "$SERVICE_NAME" -b --no-pager >&2 || true
  fail "Aucune réponse de http://127.0.0.1:3000/api/ready après 10 secondes"
fi

log "Ports observés"
ss -ltnp | grep -E ':3000|:3101|:3110|:3120|:3130|:3140|:3150' || true
if [ "$IN_PLACE_MODE" -eq 1 ]; then
  log "Installation directe terminée dans $TARGET_DIR"
else
  log "Installation terminée. Sauvegarde: $TARGET_DIR/backups/full-folder-$STAMP"
fi
if [ -d "$ROLLBACK_DIR" ]; then
  log "Retour arrière disponible: $ROLLBACK_DIR"
fi
INSTALL_COMMITTED=1
