#!/bin/sh
set -eu

TARGET_DIR=/opt/ServerCOM
SERVICE_NAME=serverCOM.service
CREDENTIALS_DIR=/var/lib/servercom/security
CREDENTIALS_FILE=$CREDENTIALS_DIR/credentials.json
LEGACY_CREDENTIALS_FILE=/home/mlcomp/.security/credentials.json
SECURITY_LOGIN=admin
NETCFG_HOST=127.0.0.1
WITH_MLC_AGENT=1
MLC_AGENT_CENTRAL_URL=
DRY_RUN=0
RESET_CREDENTIALS=0
PASSWORD_STDIN=0
SECURITY_PASSWORD=
TTY_ECHO_DISABLED=0
WRAPPER_STATE_DIR=
WRAPPER_MUTATED=0
WRAPPER_COMMITTED=0
CREDS_BACKUP_CREATED=
WRAPPER_ROLLBACK_FAILED=0

usage() {
  cat <<'EOF'
Usage: install-servercom-complete.sh [options]

Configure ServerCOM directement depuis /opt/ServerCOM avec l'installateur
canonique, configure Security et Network Manager, puis démarre le service.
Le mot de passe n'est jamais accepté en argument ni stocké dans ce script.

Options:
  --security-login LOGIN          identifiant Security (défaut: admin)
  --security-password-stdin       lit le mot de passe courant/nouveau sur stdin
  --reset-security-credentials    remplace explicitement des credentials existants
  --netcfg-host HOST              127.0.0.1 ou 0.0.0.0 (défaut: 127.0.0.1)
  --with-mlc-agent                conservé pour compatibilité : l agent est installé par défaut
  --skip-mlc-agent                n installe pas le client mlc-agent (ni sa frontière privilégiée)
  --mlc-agent-central-url URL      URL HTTPS centrale écrite dans agent.json (défaut : placeholder)
  --dry-run                       contrôle le transfert et affiche les mutations
  -h, --help                      affiche cette aide

Sans --security-password-stdin, le mot de passe est demandé sans écho sur le TTY.
À la CRÉATION initiale (ou remplacement explicite), une confirmation est demandée :
les deux saisies doivent être identiques, sinon les deux sont redemandées en boucle.
En mode --security-password-stdin, la CRÉATION attend DEUX lignes sur stdin (le mot de
passe puis sa confirmation) ; tout écart échoue explicitement (exit 1) sans re-demande,
un pipe ne pouvant pas re-prompter.
Si des credentials existent déjà, ils sont préservés et le mot de passe saisi
sert uniquement à valider réellement la connexion : UNE seule ligne est alors lue
(pas de confirmation dans ce cas).
EOF
}

log() {
  printf '%s\n' "[servercom-complete] $*"
}

fail() {
  printf '%s\n' "[servercom-complete] ERREUR: $*" >&2
  exit 1
}

restore_tty() {
  if [ "$TTY_ECHO_DISABLED" -eq 1 ]; then
    stty echo </dev/tty 2>/dev/null || true
    printf '\n' >/dev/tty 2>/dev/null || true
    TTY_ECHO_DISABLED=0
  fi
}

cleanup() {
  restore_tty
  SECURITY_PASSWORD=
  if [ -n "${WORK_DIR:-}" ]; then
    rm -rf "$WORK_DIR"
  fi
  if [ -n "$WRAPPER_STATE_DIR" ]; then
    rm -rf "$WRAPPER_STATE_DIR"
  fi
  return 0
}

restore_snapshot_file() {
  current=$1
  backup_name=$2
  if [ -f "$WRAPPER_STATE_DIR/$backup_name" ]; then
    mkdir -p "$(dirname "$current")" || wrapper_rollback_error "recréation du parent de $current"
    cp -a "$WRAPPER_STATE_DIR/$backup_name" "$current" || wrapper_rollback_error "restauration de $current"
  else
    rm -f "$current" || wrapper_rollback_error "suppression de $current"
  fi
}

wrapper_rollback_error() {
  log "ÉCHEC CRITIQUE DU ROLLBACK WRAPPER: $*" >&2
  WRAPPER_ROLLBACK_FAILED=1
}

rollback_wrapper_state() {
  [ "$WRAPPER_MUTATED" -eq 1 ] || return 0
  log "Retour arrière des credentials et drop-ins du wrapper"
  systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || wrapper_rollback_error "arrêt du service"
  restore_snapshot_file "$CREDENTIALS_FILE" credentials.json
  restore_snapshot_file "$LEGACY_CREDENTIALS_FILE" legacy-credentials.json
  restore_snapshot_file /etc/systemd/system/serverCOM.service.d/security-credentials.conf security-credentials.conf
  restore_snapshot_file /etc/systemd/system/serverCOM.service.d/netconf-host.conf netconf-host.conf
  if [ -n "$CREDS_BACKUP_CREATED" ]; then
    rm -f "$CREDS_BACKUP_CREATED" || wrapper_rollback_error "suppression de la sauvegarde credentials créée"
  fi
  if [ -f "$WRAPPER_STATE_DIR/credentials-dir.present" ]; then
    if read -r mode uid gid < "$WRAPPER_STATE_DIR/credentials-dir.meta"; then
      chown "$uid:$gid" "$CREDENTIALS_DIR" || wrapper_rollback_error "propriétaire $CREDENTIALS_DIR"
      chmod "$mode" "$CREDENTIALS_DIR" || wrapper_rollback_error "mode $CREDENTIALS_DIR"
    else
      wrapper_rollback_error "métadonnées absentes pour $CREDENTIALS_DIR"
    fi
  else
    rmdir "$CREDENTIALS_DIR" 2>/dev/null || wrapper_rollback_error "suppression du répertoire credentials créé"
  fi
  systemctl daemon-reload >/dev/null 2>&1 || wrapper_rollback_error "daemon-reload"
  systemctl start "$SERVICE_NAME" >/dev/null 2>&1 || wrapper_rollback_error "redémarrage du service"
  [ "$WRAPPER_ROLLBACK_FAILED" -eq 0 ]
}

on_exit() {
  status=$1
  trap - EXIT HUP INT TERM
  set +e
  if [ "$status" -ne 0 ] && [ "$WRAPPER_COMMITTED" -eq 0 ]; then
    wrapper_rollback_status=0
    rollback_wrapper_state || wrapper_rollback_status=$?
    if [ "$wrapper_rollback_status" -ne 0 ]; then
      log "Le rollback du wrapper est incomplet; intervention manuelle requise" >&2
      status=70
    fi
  fi
  cleanup
  exit "$status"
}
trap 'on_exit $?' EXIT
trap 'exit 1' HUP INT TERM

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "Commande requise absente: $1"
}

write_dropins() {
  install -d -o root -g root -m 0755 /etc/systemd/system/serverCOM.service.d

  cat > /etc/systemd/system/serverCOM.service.d/security-credentials.conf <<EOF
[Service]
Environment=MLC_SECURITY_CREDENTIALS_FILE=$CREDENTIALS_FILE
EOF
  chown root:root /etc/systemd/system/serverCOM.service.d/security-credentials.conf
  chmod 0644 /etc/systemd/system/serverCOM.service.d/security-credentials.conf

  cat > /etc/systemd/system/serverCOM.service.d/netconf-host.conf <<EOF
[Service]
Environment=NETCFG_HOST=$NETCFG_HOST
EOF
  chown root:root /etc/systemd/system/serverCOM.service.d/netconf-host.conf
  chmod 0644 /etc/systemd/system/serverCOM.service.d/netconf-host.conf
}

read_security_password() {
  if [ "$PASSWORD_STDIN" -eq 1 ]; then
    IFS= read -r SECURITY_PASSWORD || [ -n "$SECURITY_PASSWORD" ]
  else
    [ -r /dev/tty ] || fail "Aucun TTY; utiliser --security-password-stdin"
    printf 'Mot de passe Security courant/nouveau : ' >/dev/tty
    stty -echo </dev/tty
    TTY_ECHO_DISABLED=1
    IFS= read -r SECURITY_PASSWORD </dev/tty || [ -n "$SECURITY_PASSWORD" ]
    restore_tty
  fi
  [ -n "$SECURITY_PASSWORD" ] || fail "Mot de passe Security vide"
}

# Double validation — uniquement à la CRÉATION initiale (décision administrateur 2026-12-09).
# Mode TTY : en cas d'écart entre les deux saisies, les DEUX sont redemandées en boucle
# (jamais de sortie en échec sec : une faute de frappe ne doit pas verrouiller l'installation).
# Mode --security-password-stdin : DEUX lignes sont attendues (mot de passe puis confirmation).
# Un pipe ne peut pas re-prompter : tout écart (ou confirmation absente) est un échec explicite.
confirm_security_password_creation() {
  if [ "$PASSWORD_STDIN" -eq 1 ]; then
    CONFIRMED=
    IFS= read -r CONFIRMED || true
    if [ -z "$CONFIRMED" ]; then
      fail "Confirmation du mot de passe Security absente sur stdin (deux lignes attendues: mot de passe puis confirmation)"
    fi
    if [ "$CONFIRMED" != "$SECURITY_PASSWORD" ]; then
      CONFIRMED=
      fail "Les deux lignes fournies sur stdin diffèrent (mot de passe puis confirmation); aucun credential n'a été créé"
    fi
    CONFIRMED=
    return 0
  fi
  [ -r /dev/tty ] || return 0
  while :; do
    printf 'Confirmation du mot de passe (creation initiale) : ' >/dev/tty
    stty -echo </dev/tty
    TTY_ECHO_DISABLED=1
    IFS= read -r CONFIRMED </dev/tty || [ -n "$CONFIRMED" ]
    restore_tty
    if [ "$CONFIRMED" = "$SECURITY_PASSWORD" ]; then
      break
    fi
    printf '%s\n' "[servercom-complete] Les deux saisies different; recommencez les deux." >/dev/tty
    read_security_password
  done
  CONFIRMED=
}

initialize_credentials_if_needed() {
  install -d -o servercom -g servercom -m 0700 "$CREDENTIALS_DIR"

  if [ ! -f "$CREDENTIALS_FILE" ] && [ "$RESET_CREDENTIALS" -eq 0 ] && [ -f "$LEGACY_CREDENTIALS_FILE" ]; then
    install -o servercom -g servercom -m 0600 "$LEGACY_CREDENTIALS_FILE" "$CREDENTIALS_FILE"
    log "Credentials historiques migrés vers le stockage servercom."
  fi

  if [ -f "$CREDENTIALS_FILE" ] && [ "$RESET_CREDENTIALS" -eq 0 ]; then
    log "Credentials déjà présents: conservation sans réécriture."
    return 0
  fi

  if [ -f "$CREDENTIALS_FILE" ]; then
    STAMP=$(date +%Y%m%d-%H%M%S)
    CREDS_BACKUP_CREATED=$CREDENTIALS_FILE.backup-$STAMP
    install -o servercom -g servercom -m 0600 "$CREDENTIALS_FILE" "$CREDS_BACKUP_CREATED"
    log "Sauvegarde des credentials existants créée avant remplacement explicite."
  fi

  # Création/remplacement explicite : double validation au TTY avant toute écriture.
  confirm_security_password_creation

  printf '%s' "$SECURITY_PASSWORD" | \
    runuser -u servercom -- env MLC_SECURITY_CREDENTIALS_FILE="$CREDENTIALS_FILE" \
    node "$TARGET_DIR/tools/auth/scripts/initialize-credentials.js" \
    --login "$SECURITY_LOGIN" --password-stdin
}

snapshot_wrapper_state() {
  WRAPPER_STATE_DIR=$(mktemp -d /var/tmp/servercom-complete-state.XXXXXX)
  chmod 0700 "$WRAPPER_STATE_DIR"
  if [ -d "$CREDENTIALS_DIR" ]; then
    : > "$WRAPPER_STATE_DIR/credentials-dir.present"
    stat -c '%a %u %g' "$CREDENTIALS_DIR" > "$WRAPPER_STATE_DIR/credentials-dir.meta"
  fi
  if [ -f "$CREDENTIALS_FILE" ]; then
    cp -a "$CREDENTIALS_FILE" "$WRAPPER_STATE_DIR/credentials.json"
  fi
  if [ -f "$LEGACY_CREDENTIALS_FILE" ]; then
    cp -a "$LEGACY_CREDENTIALS_FILE" "$WRAPPER_STATE_DIR/legacy-credentials.json"
  fi
  if [ -f /etc/systemd/system/serverCOM.service.d/security-credentials.conf ]; then
    cp -a /etc/systemd/system/serverCOM.service.d/security-credentials.conf "$WRAPPER_STATE_DIR/security-credentials.conf"
  fi
  if [ -f /etc/systemd/system/serverCOM.service.d/netconf-host.conf ]; then
    cp -a /etc/systemd/system/serverCOM.service.d/netconf-host.conf "$WRAPPER_STATE_DIR/netconf-host.conf"
  fi
}

validate_helper() {
  helper=$1
  sudoers=$2
  [ -x "$helper" ] || fail "Helper absent ou non exécutable: $helper"
  [ -f "$sudoers" ] || fail "Sudoers absent: $sudoers"
  visudo -cf "$sudoers" >/dev/null || fail "Sudoers invalide: $sudoers"
}

validate_login() {
  WORK_DIR=$(mktemp -d /var/tmp/servercom-complete.XXXXXX)
  chmod 0700 "$WORK_DIR"
  RESPONSE_FILE=$WORK_DIR/login-response.json
  COOKIE_FILE=$WORK_DIR/cookies.txt

  HTTP_CODE=$(
    printf '%s\n%s' "$SECURITY_LOGIN" "$SECURITY_PASSWORD" | \
      node -e '
        const fs = require("node:fs");
        const values = fs.readFileSync(0, "utf8").split("\n");
        process.stdout.write(JSON.stringify({ username: values.shift(), password: values.join("\n") }));
      ' | \
      curl -sS -o "$RESPONSE_FILE" -w '%{http_code}' \
        -c "$COOKIE_FILE" -H 'Content-Type: application/json' \
        --data-binary @- http://127.0.0.1:3000/api/auth/login
  )

  [ "$HTTP_CODE" = 200 ] || fail "Login Security refusé (HTTP $HTTP_CODE)"
  node -e '
    const fs = require("node:fs");
    const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (body.ok !== true) process.exit(1);
  ' "$RESPONSE_FILE" || fail "Réponse de login Security invalide"
  grep -q 'MlcAuthToken' "$COOKIE_FILE" || fail "Cookie MlcAuthToken absent"
  log "Authentification réelle validée via :3000."
}

validate_loopback_listener() {
  port=$1
  if ! printf '%s\n' "$PORTS" | grep -Eq "[[:space:]]127\\.0\\.0\\.1:$port([[:space:]]|$)"; then
    fail "Port ServerCOM non lié au loopback: $port"
  fi
  if printf '%s\n' "$PORTS" | grep -Eq "[[:space:]](0\\.0\\.0\\.0|\\*|\\[::\\]|::):$port([[:space:]]|$)"; then
    fail "Port ServerCOM exposé hors loopback: $port"
  fi
}

validate_proxy_json() {
  route=$1
  PROXY_RESPONSE_FILE=$WORK_DIR/proxy-response.json
  HTTP_CODE=$(curl -sS -o "$PROXY_RESPONSE_FILE" -w '%{http_code}' -b "$COOKIE_FILE" "http://127.0.0.1:3000$route")
  [ "$HTTP_CODE" = 200 ] || fail "API proxyfiée indisponible (HTTP $HTTP_CODE): $route"
  node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$PROXY_RESPONSE_FILE" \
    || fail "Réponse proxyfiée non JSON: $route"
}

validate_display_proxy() {
  route=$1
  PROXY_RESPONSE_FILE=$WORK_DIR/display-response.json
  HTTP_CODE=$(curl -sS -o "$PROXY_RESPONSE_FILE" -w '%{http_code}' -b "$COOKIE_FILE" "http://127.0.0.1:3000$route")
  if [ "$HTTP_CODE" = 200 ]; then
    node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$PROXY_RESPONSE_FILE" \
      || fail "Réponse Display Manager non JSON: $route"
    return 0
  fi
  if [ "$HTTP_CODE" = 409 ]; then
    node -e '
      const body = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      if (body?.ok !== false || body?.error?.code !== "DISPLAY_CONFIG_NOT_READY") process.exit(1);
    ' "$PROXY_RESPONSE_FILE" || fail "État Display Manager inattendu: $route"
    log "Display Manager démarré ; configuration kiosk reportée à l’étape 9."
    return 0
  fi
  fail "API Display Manager indisponible (HTTP $HTTP_CODE): $route"
}

validate_runtime() {
  systemctl is-active --quiet "$SERVICE_NAME" || fail "$SERVICE_NAME inactif"
  systemctl is-enabled --quiet "$SERVICE_NAME" || fail "$SERVICE_NAME non activé"
  systemctl is-active --quiet companion.service || fail "companion.service inactif"
  systemctl is-enabled --quiet companion.service || fail "companion.service non activé"

  validate_helper /usr/local/sbin/mlc-networkctl /etc/sudoers.d/mlc-networkctl
  validate_helper /usr/local/sbin/mlc-modulectl /etc/sudoers.d/mlc-modulectl
  validate_helper /usr/local/sbin/mlc-firewallctl /etc/sudoers.d/mlc-firewallctl
  validate_helper /usr/local/sbin/mlc-rebootctl /etc/sudoers.d/mlc-rebootctl

  [ "$(stat -c '%U:%G:%a' "$CREDENTIALS_DIR")" = 'servercom:servercom:700' ] || fail "Permissions invalides sur $CREDENTIALS_DIR"
  [ "$(stat -c '%U:%G:%a' "$CREDENTIALS_FILE")" = 'servercom:servercom:600' ] || fail "Permissions invalides sur $CREDENTIALS_FILE"
  runuser -u servercom -- test -r "$CREDENTIALS_FILE" || fail "Credentials illisibles par servercom"

  ENVIRONMENT=$(systemctl show "$SERVICE_NAME" -p Environment --value)
  printf '%s\n' "$ENVIRONMENT" | grep -Fq "MLC_SECURITY_CREDENTIALS_FILE=$CREDENTIALS_FILE" || fail "Drop-in Security non chargé"
  printf '%s\n' "$ENVIRONMENT" | grep -Fq "NETCFG_HOST=$NETCFG_HOST" || fail "Drop-in Network Manager non chargé"

  curl -fsS http://127.0.0.1:3000/api/ready >/dev/null || fail "Endpoint /api/ready indisponible"
  curl -fsS http://127.0.0.1:3150/api/health >/dev/null || fail "Endpoint Security /api/health indisponible"

  PORT_PATTERN=':3000|:3101|:3110|:3120|:3130|:3140|:3150'
  PORTS=$(ss -ltn)
  for port in 3000 3101 3110 3120 3130 3140 3150; do
    printf '%s\n' "$PORTS" | grep -Eq "[:.]$port([[:space:]]|$)" || fail "Port ServerCOM absent: $port"
  done
  for port in 3101 3110 3120 3130 3140 3150; do
    validate_loopback_listener $port
  done

  validate_login
  validate_proxy_json '/network/api/network/status'
  validate_proxy_json '/server-log/api/health'
  validate_proxy_json '/surface-plus/api/config'
  validate_proxy_json '/modules/api/modules'
  validate_display_proxy '/display/api/display/status'
  validate_proxy_json '/security/api/health'
}

retire_legacy_credentials() {
  [ -f "$WRAPPER_STATE_DIR/legacy-credentials.json" ] || return 0
  rm -f "$LEGACY_CREDENTIALS_FILE" || fail "Suppression des credentials historiques impossible"
  log "Credentials historiques retirés après validation complète."
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --security-login)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --security-login"
      SECURITY_LOGIN=$2
      shift 2
      ;;
    --security-password-stdin)
      PASSWORD_STDIN=1
      shift
      ;;
    --reset-security-credentials)
      RESET_CREDENTIALS=1
      shift
      ;;
    --netcfg-host)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --netcfg-host"
      NETCFG_HOST=$2
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --with-mlc-agent)
      WITH_MLC_AGENT=1
      shift
      ;;
    --skip-mlc-agent)
      WITH_MLC_AGENT=0
      shift
      ;;
    --mlc-agent-central-url)
      [ "$#" -ge 2 ] || fail "Valeur manquante pour --mlc-agent-central-url"
      MLC_AGENT_CENTRAL_URL=$2
      shift 2
      ;;
    *)
      usage >&2
      fail "Option inconnue: $1"
      ;;
  esac
done

[ -n "$SECURITY_LOGIN" ] || fail "Identifiant Security vide"
case "$NETCFG_HOST" in
  127.0.0.1|0.0.0.0) ;;
  *) fail "--netcfg-host doit valoir 127.0.0.1 ou 0.0.0.0" ;;
esac

[ "$(id -u)" -eq 0 ] || fail "Exécuter avec sudo sh installateur/install-servercom-complete.sh"

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
CANONICAL_INSTALLER=$SCRIPT_DIR/install-servercom.sh
[ -f "$CANONICAL_INSTALLER" ] || fail "Installateur canonique absent: $CANONICAL_INSTALLER"

# L'agent est livré DANS cet artefact : il doit être présent AVANT toute
# mutation, sinon l'échec n'apparaîtrait qu'après le redéploiement de ServerCOM.
if [ "$WITH_MLC_AGENT" -eq 1 ]; then
  AGENT_DIR=$SCRIPT_DIR/../mlc-agent
  [ -f "$AGENT_DIR/src/main.mjs" ] || fail "Agent livré absent: $AGENT_DIR/src/main.mjs"
  [ -f "$AGENT_DIR/package.json" ] || fail "Agent livré absent: $AGENT_DIR/package.json"
  [ -d "$AGENT_DIR/node_modules" ] || fail "Dépendances de l agent absentes: $AGENT_DIR/node_modules (aucun npm sur Pi)"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  sh "$CANONICAL_INSTALLER" --dry-run
  log "Dry-run complémentaire: création/préservation des credentials dans $CREDENTIALS_FILE"
  log "Dry-run complémentaire: NETCFG_HOST=$NETCFG_HOST"
  if [ "$WITH_MLC_AGENT" -eq 1 ]; then
    sh "$SCRIPT_DIR/install-mlc-agent.sh" --dry-run || true
    log "Dry-run complémentaire: mlc-agent en plan seul (aucune écriture)."
  fi
  log "Dry-run complémentaire: redémarrage, helpers, HTTP, ports et login à valider"
  log "Aucune politique UFW ne sera modifiée."
  exit 0
fi

for command_name in node curl systemctl visudo ss stat runuser install stty chown chmod rmdir; do
  require_command "$command_name"
done

log "Étape 1/6 - Saisie sécurisée du mot de passe"
read_security_password
snapshot_wrapper_state

log "Étape 2/6 - Configuration directe ServerCOM et quatre helpers"
sh "$CANONICAL_INSTALLER"

log "Étape 3/6 - Credentials Security externes"
WRAPPER_MUTATED=1
initialize_credentials_if_needed

log "Étape 4/6 - Drop-ins Security et Network Manager"
write_dropins
systemctl daemon-reload
systemctl restart "$SERVICE_NAME"

log "Étape 5/6 - Attente de ServerCOM"
attempt=1
while [ "$attempt" -le 20 ]; do
  if curl -fsS http://127.0.0.1:3000/api/ready >/dev/null 2>&1; then
    break
  fi
  sleep 1
  attempt=$((attempt + 1))
done
[ "$attempt" -le 20 ] || {
  journalctl -u "$SERVICE_NAME" -b --no-pager >&2 || true
  fail "ServerCOM ne répond pas après redémarrage"
}

log "Étape 6/6 - Validation complète ServerCOM"
validate_runtime
retire_legacy_credentials

# Extension facultative : client mlc-agent et sa frontière privilégiée.
# Hors du chemin ServerCOM : ne touche ni serverCOM.service ni /opt/ServerCOM.
if [ "$WITH_MLC_AGENT" -eq 1 ]; then
  MLC_AGENT_INSTALLER=$SCRIPT_DIR/install-mlc-agent.sh
  [ -f "$MLC_AGENT_INSTALLER" ] || fail "Installateur mlc-agent absent: $MLC_AGENT_INSTALLER"
  log "Étape complémentaire - Client mlc-agent et frontière privilégiée"
  if [ -n "$MLC_AGENT_CENTRAL_URL" ]; then
    MLC_AGENT_SOURCE_DIR="$TARGET_DIR/mlc-agent" sh "$MLC_AGENT_INSTALLER" --apply --central-url "$MLC_AGENT_CENTRAL_URL"
  else
    MLC_AGENT_SOURCE_DIR="$TARGET_DIR/mlc-agent" sh "$MLC_AGENT_INSTALLER" --apply
  fi
  log "mlc-agent installé ; serverCOM.service n'a pas été redémarré par cette étape."
fi
SECURITY_PASSWORD=
WRAPPER_COMMITTED=1

log "Installation ServerCOM complète validée sur cette machine."
log "Politique UFW inchangée. Un reboot reste requis pour valider kiosk et tactile."
