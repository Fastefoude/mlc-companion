#!/bin/sh
# install-mlc-agent.sh — installe le client `mlc-agent` et sa frontière privilégiée.
#
# Intégré à l'installation ServerCOM : une seule procédure sur le Pi, sans
# npm install et sans accès réseau.
#
# PLAN PAR DÉFAUT : aucune écriture sans --apply. Ce choix diverge volontairement
# de install-servercom.sh (qui applique directement) parce que cette brique crée
# deux règles sudoers : on veut pouvoir relire le plan avant.
#
# Usage : install-mlc-agent.sh [--apply] [--dry-run] [--central-url URL]
#
# Variables d'environnement :
#   MLC_AGENT_SOURCE_DIR     arbre agent livré avec ServerCOM (défaut : /opt/ServerCOM/mlc-agent)
#   MLC_AGENT_INSTALL_ROOT   préfixe racine             (défaut : vide)
#   MLC_AGENT_INSTALL_TEST_MODE  1 = harness isolé (aucun useradd, chemins sandbox)
#   MLC_AGENT_VISUDO         commande de validation     (défaut : visudo)
#   MLC_AGENT_NODE           binaire node               (défaut : /usr/bin/node)
#   MLC_AGENT_CENTRAL_URL    URL HTTPS centrale         (défaut : https://mlc-central.invalid)
#   MLC_AGENT_CONFIGCTL_DIR  outil ServerCOM configctl  (défaut : ../tools/mlc-agent-manager)
#
# Codes : 0 succès, 2 usage/plan, 3 préflight, 4 visudo, 5 source manquante,
#         6 privilèges insuffisants, 7 rollback effectué.
set -eu

SERVICE_USER=mlc-agent
LIB_DIR=/usr/local/lib/mlc-agent
HELPER_DIR=/usr/local/sbin
PARSER_DIR=/usr/local/src
SUDOERS_DIR=/etc/sudoers.d
UNIT_DIR=/etc/systemd/system
STATE_DIR=/var/lib/mlc-agent
CONFIG_DIR=/etc/mlc-agent
CONFIG_FILE=$CONFIG_DIR/agent.json
CONFIGCTL_LIB_DIR=/usr/local/lib/mlc-agent-configctl
CONFIGCTL_HELPER=$HELPER_DIR/mlc-agent-configctl
CONFIGCTL_SUDOERS=$SUDOERS_DIR/mlc-agent-configctl
SERVICECTL_SUDOERS=$SUDOERS_DIR/mlc-agent-servicectl-servercom
REBOOTCTL_SUDOERS=$SUDOERS_DIR/mlc-agent-rebootctl
DEFAULT_CENTRAL_URL=https://mlc-central.invalid

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)

MLC_AGENT_SOURCE_DIR="${MLC_AGENT_SOURCE_DIR:-/opt/ServerCOM/mlc-agent}"
MLC_AGENT_INSTALL_ROOT="${MLC_AGENT_INSTALL_ROOT:-}"
MLC_AGENT_INSTALL_TEST_MODE="${MLC_AGENT_INSTALL_TEST_MODE:-0}"
MLC_AGENT_VISUDO="${MLC_AGENT_VISUDO:-visudo}"
MLC_AGENT_NODE="${MLC_AGENT_NODE:-/usr/bin/node}"
MLC_AGENT_CENTRAL_URL="${MLC_AGENT_CENTRAL_URL:-$DEFAULT_CENTRAL_URL}"
MLC_AGENT_CONFIGCTL_DIR="${MLC_AGENT_CONFIGCTL_DIR:-$SCRIPT_DIR/../tools/mlc-agent-manager}"

APPLY=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --apply) APPLY=1 ; shift ;;
    --dry-run) APPLY=0 ; shift ;;
    --central-url)
      [ "$#" -ge 2 ] || { printf '[mlc-agent] valeur manquante pour --central-url\n' >&2; exit 2; }
      MLC_AGENT_CENTRAL_URL=$2
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: install-mlc-agent.sh [--apply] [--dry-run] [--central-url URL]

Installe le client mlc-agent (arbre autonome, sans npm install) :
  - /usr/local/lib/mlc-agent            code agent root:root non inscriptible
  - /usr/local/sbin/mlc-centralctl.mjs  helper precheck
  - /usr/local/sbin/mlc-agent-servicectl.mjs  helper restart
  - /usr/local/sbin/mlc-agent-rebootctl.mjs   helper de redémarrage (frontière reboot)
  - /usr/local/sbin/mlc-agent-configctl helper de configuration (UI ServerCOM)
  - /usr/local/src/helper-arguments.mjs parseur partagé
  - /etc/sudoers.d/mlc-agent            règle precheck
  - /etc/sudoers.d/mlc-agent-servicectl règle restart
  - /etc/sudoers.d/mlc-agent-rebootctl  règle de redémarrage (sans NOEXEC)
  - /etc/sudoers.d/mlc-agent-configctl  règle de configuration (compte servercom)
  - /etc/sudoers.d/mlc-agent-servicectl-servercom règle restart déléguée à servercom
  - /etc/systemd/system/mlc-agent.service unité durcie
  - /etc/mlc-agent/agent.json           configuration non secrète v1 (créée si absente)
  - /var/lib/mlc-agent/{staging,operations,reboot-orders} état privé du compte mlc-agent

--central-url : URL HTTPS canonique écrite dans la configuration initiale
                (défaut https://mlc-central.invalid, agent désactivé).

Plan par défaut. Aucune action sur serverCOM.service ni sur /opt/ServerCOM.
EOF
      exit 0
      ;;
    *)
      printf '[mlc-agent] option inconnue : %s\n' "$1" >&2
      exit 2
      ;;
  esac
done

# URL centrale : HTTPS, origine canonique, sans identifiant, requête ni fragment.
case "$MLC_AGENT_CENTRAL_URL" in
  https://*) ;;
  *) printf '[mlc-agent] --central-url doit être une URL HTTPS\n' >&2; exit 3 ;;
esac
CENTRAL_URL=$MLC_AGENT_CENTRAL_URL
while :; do
  case "$CENTRAL_URL" in
    */) CENTRAL_URL=${CENTRAL_URL%/} ;;
    *) break ;;
  esac
done
if ! printf '%s' "$CENTRAL_URL" | grep -Eq '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'; then
  printf '[mlc-agent] --central-url invalide (forme attendue https://hote[:port])\n' >&2
  exit 3
fi


log() { printf '[mlc-agent] %s\n' "$*"; }
error() { printf '[mlc-agent] ERREUR: %s\n' "$*" >&2; }

ROOT="$MLC_AGENT_INSTALL_ROOT"
LIB_PATH="$ROOT$LIB_DIR"
HELPER_PATH="$ROOT$HELPER_DIR"
PARSER_PATH="$ROOT$PARSER_DIR"
SUDOERS_PATH="$ROOT$SUDOERS_DIR"
UNIT_PATH="$ROOT$UNIT_DIR"
STATE_PATH="$ROOT$STATE_DIR"
CONFIG_PATH="$ROOT$CONFIG_FILE"
CONFIGCTL_LIB_PATH="$ROOT$CONFIGCTL_LIB_DIR"
CONFIGCTL_HELPER_PATH="$ROOT$CONFIGCTL_HELPER"
CONFIGCTL_SUDOERS_PATH="$ROOT$CONFIGCTL_SUDOERS"
SERVICECTL_SUDOERS_PATH="$ROOT$SERVICECTL_SUDOERS"
# Jeton reboot ServerCOM↔Centrale : 0600 root:servercom, lisible par le helper
# root seul (vérification en temps constant). Jamais exposé par l'API.
SERVERCOM_ETC_PATH="$ROOT/etc/servercom"

# --- Garde du harness : jamais sur une arborescence de production -----------
if [ "$MLC_AGENT_INSTALL_TEST_MODE" = 1 ]; then
  case "$ROOT" in
    ''|'/'|'/.'|'/opt'|'/opt/'*|'/etc'|'/etc/'*|'/usr'|'/usr/'*|'/var'|'/var/'*|'/home'|'/home/'*|'/root'|'/root/'*)
      error "mode de test exige une racine sandbox dédiée (reçu: '$ROOT')"
      exit 3
      ;;
  esac
fi

# --- Préflight : sources -----------------------------------------------------
missing=0
for source in \
  "$MLC_AGENT_SOURCE_DIR/src/main.mjs" \
  "$MLC_AGENT_SOURCE_DIR/helper/mlc-centralctl.mjs" \
  "$MLC_AGENT_SOURCE_DIR/helper/mlc-agent-servicectl.mjs" \
  "$MLC_AGENT_SOURCE_DIR/helper/mlc-agent-rebootctl.mjs" \
  "$MLC_AGENT_SOURCE_DIR/src/helper-arguments.mjs" \
  "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent.conf" \
  "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-servicectl.conf" \
  "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-rebootctl.conf" \
  "$MLC_AGENT_SOURCE_DIR/deploy/systemd/mlc-agent.service"
do
  if [ ! -f "$source" ]; then
    error "source manquante : $source"
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 5

# --- Préflight : artefact Node pré-bundlé, fermé et intègre -----------------
# Aucun gestionnaire de paquets n'est appelé : l'arbre livré doit contenir
# exactement les paquets verrouillés, y compris leurs dépendances transitives.
PREBUNDLE_MANIFEST="$MLC_AGENT_SOURCE_DIR/prebundle-manifest.sha256"
for source in "$MLC_AGENT_SOURCE_DIR/package.json" "$MLC_AGENT_SOURCE_DIR/package-lock.json" "$PREBUNDLE_MANIFEST"; do
  if [ ! -f "$source" ]; then
    error "source manquante : $source"
    missing=1
  fi
done
[ -d "$MLC_AGENT_SOURCE_DIR/node_modules" ] || { error "dépendances pré-bundlées manquantes : node_modules"; missing=1; }
[ "$missing" -eq 0 ] || exit 5

if ! "$MLC_AGENT_NODE" - "$MLC_AGENT_SOURCE_DIR" <<'NODE_CHECK'
const fs = require('node:fs')
const path = require('node:path')
const root = process.argv[2]
try {
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    if (!location.startsWith('node_modules/')) continue
    const packageFile = path.join(root, location, 'package.json')
    const actual = JSON.parse(fs.readFileSync(packageFile, 'utf8'))
    if (actual.version !== entry.version || (entry.name && actual.name !== entry.name)) {
      throw new Error(`${location}: version ou nom différent du verrou`)
    }
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exit(1)
}
NODE_CHECK
then
  error "dépendance pré-bundlée manquante ou différente du verrou : rien n'est publié"
  exit 5
fi

if ! (cd "$MLC_AGENT_SOURCE_DIR" && sha256sum -c "$(basename "$PREBUNDLE_MANIFEST")") >/dev/null 2>&1; then
  error "intégrité de l'artefact pré-bundlé invalide : rien n'est publié"
  exit 5
fi

# --- Préflight : sources de l'outil de configuration ServerCOM ---------------
CONFIGCTL_PRIVILEGED_DIR=$MLC_AGENT_CONFIGCTL_DIR/privileged
for source in \
  "$CONFIGCTL_PRIVILEGED_DIR/mlc-agent-configctl.js" \
  "$MLC_AGENT_CONFIGCTL_DIR/privileged-helper.js" \
  "$MLC_AGENT_CONFIGCTL_DIR/config-projection-store.js" \
  "$MLC_AGENT_CONFIGCTL_DIR/source-address.js" \
  "$MLC_AGENT_CONFIGCTL_DIR/enrollment-code.js"
do
  if [ ! -f "$source" ]; then
    error "source manquante : $source"
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 5

# La règle de configuration est générée ici (elle nomme le compte servercom).
CONFIGCTL_RULE_STAGING=$(mktemp "${TMPDIR:-/tmp}/mlc-agent-configctl-rule.XXXXXX")
trap 'rm -f "$CONFIGCTL_RULE_STAGING"' EXIT
cat > "$CONFIGCTL_RULE_STAGING" <<'EOF'
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-agent-configctl read-projection, /usr/local/sbin/mlc-agent-configctl update-configuration, /usr/local/sbin/mlc-agent-configctl install-bootstrap, /usr/local/sbin/mlc-agent-configctl verify-reboot-token, /usr/local/sbin/mlc-agent-configctl verify-realtime-variables-token
EOF

# Redémarrage de l'agent depuis l'UI : un seul sous-verbe, unité figée dans le
# helper, jamais d'argument libre. Pas de `NOEXEC:` — le helper doit pouvoir
# forker `systemctl restart mlc-agent.service` (verbe figé dans le script) ;
# NOEXEC rendait le restart silencieusement inopérant (terrain 2026-12-09).
SERVICECTL_RULE_STAGING=$(mktemp "${TMPDIR:-/tmp}/mlc-agent-servicectl-rule.XXXXXX")
cat > "$SERVICECTL_RULE_STAGING" <<'EOF'
servercom ALL=(root) NOPASSWD: /usr/bin/node /usr/local/sbin/mlc-agent-servicectl.mjs restart
EOF

# --- Préflight : aucune règle ne doit autoriser le contrôle d'unités ---------
# Contrôle générique : TOUTE ligne `ALL=` de chaque règle publiée est inspectée.
# L'appel `systemctl reboot` reste interne au helper rebootctl ; il ne doit
# jamais apparaître comme commande déléguée dans sudoers.
for rule in "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent.conf" "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-servicectl.conf" "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-rebootctl.conf" "$CONFIGCTL_RULE_STAGING" "$SERVICECTL_RULE_STAGING"; do
  if grep -E '^[[:space:]]*[A-Za-z0-9_.-]+[[:space:]]+ALL=' "$rule" \
      | grep -q 'systemctl'; then
    error "règle refusée ($(basename "$rule")) : une ligne de commande autorise le contrôle d'unités"
    exit 3
  fi
done

# --- Préflight : Node attendu -------------------------------------------------
if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
  if [ ! -x "$MLC_AGENT_NODE" ]; then
    error "node introuvable : $MLC_AGENT_NODE"
    exit 3
  fi
  node_version=$("$MLC_AGENT_NODE" -p 'process.versions.node' 2>/dev/null || echo '')
  major=${node_version%%.*}
  if [ -z "$node_version" ] || [ "$major" -lt 22 ] || [ "$major" -gt 22 ]; then
    error "Node >=22 <23 requis (observé: '${node_version:-absent}')"
    exit 3
  fi
fi

# --- Préflight : privilèges -------------------------------------------------
if [ "$APPLY" -eq 1 ] && [ -z "$ROOT" ] && [ "$(id -u)" -ne 0 ]; then
  error "installation réelle : root requis (ou définir MLC_AGENT_INSTALL_ROOT)"
  exit 6
fi

# --- Plan --------------------------------------------------------------------
cat <<PLAN
install -d -m 0755 $LIB_PATH $HELPER_PATH $PARSER_PATH $SUDOERS_PATH $UNIT_PATH $ROOT$CONFIG_DIR $CONFIGCTL_LIB_PATH
install -m 0644 $MLC_AGENT_SOURCE_DIR (src, helper, package.json, node_modules) -> $LIB_PATH
install -m 0644 helper/mlc-centralctl.mjs      -> $HELPER_PATH/mlc-centralctl.mjs
install -m 0644 helper/mlc-agent-servicectl.mjs -> $HELPER_PATH/mlc-agent-servicectl.mjs
install -m 0644 helper/mlc-agent-rebootctl.mjs  -> $HELPER_PATH/mlc-agent-rebootctl.mjs
install -m 0644 src/helper-arguments.mjs       -> $PARSER_PATH/helper-arguments.mjs
install -m 0640 (mlc-agent-configctl.js, privileged-helper.js, config-projection-store.js, source-address.js) -> $CONFIGCTL_LIB_PATH
install -m 0755 wrapper mlc-agent-configctl    -> $CONFIGCTL_HELPER_PATH
install -m 0440 deploy/sudoers/mlc-agent.conf  -> $SUDOERS_PATH/mlc-agent
install -m 0440 deploy/sudoers/mlc-agent-servicectl.conf -> $SUDOERS_PATH/mlc-agent-servicectl
install -m 0440 deploy/sudoers/mlc-agent-rebootctl.conf  -> $SUDOERS_PATH/mlc-agent-rebootctl
install -m 0440 règle configctl (servercom)    -> $CONFIGCTL_SUDOERS_PATH
install -m 0644 deploy/systemd/mlc-agent.service -> $UNIT_PATH/mlc-agent.service
install -m 0640 config v1 {"formatVersion":1,"enabled":false,"rebootEnabled":true,"central":{"baseUrl":"$CENTRAL_URL"}} -> $CONFIG_PATH (si absente)
install -d -m 0700 -o $SERVICE_USER -g $SERVICE_USER $STATE_PATH/staging $STATE_PATH/operations $STATE_PATH/reboot-orders
$MLC_AGENT_VISUDO -c (chaque règle, sur copie temporaire, avant publication)
systemctl daemon-reload ; systemctl enable --now mlc-agent.service   (JAMAIS serverCOM.service)
PLAN

if [ "$APPLY" -eq 0 ]; then
  log "PLAN SEUL — relancer avec --apply pour installer."
  exit 2
fi

# --- Compte de service -------------------------------------------------------
if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
  if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$STATE_DIR" --shell /usr/sbin/nologin "$SERVICE_USER" \
      || { error "création du compte $SERVICE_USER impossible"; exit 3; }
    log "compte système $SERVICE_USER créé"
  fi
fi

# --- Rollback ----------------------------------------------------------------
ROLLBACK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/mlc-agent-rollback.XXXXXX")
CREATED=""
cleanup() { rm -rf "$ROLLBACK_DIR"; rm -f "$CONFIGCTL_RULE_STAGING" "$SERVICECTL_RULE_STAGING"; }
trap cleanup EXIT

remember() {
  target=$1
  index=$(printf '%s' "$target" | cksum | cut -d' ' -f1)
  if [ -e "$target" ]; then
    cp -a "$target" "$ROLLBACK_DIR/saved-$index"
    printf '%s\n' "$target" > "$ROLLBACK_DIR/saved-$index.path"
  else
    CREATED="$CREATED $target"
  fi
}

rollback() {
  restore_failed=0
  for target in $CREATED; do
    rm -rf "$target" 2>/dev/null || true
  done
  for saved in "$ROLLBACK_DIR"/saved-*; do
    case "$saved" in *.path) continue ;; esac
    [ -e "$saved" ] || continue
    original=$(cat "$saved.path")
    rm -rf "$original" 2>/dev/null || restore_failed=1
    cp -a "$saved" "$original" 2>/dev/null || restore_failed=1
  done
  if [ "$restore_failed" -eq 0 ]; then
    error "échec — fichiers restaurés, rien n'est publié"
  else
    error "échec — restauration incomplète"
  fi
}

# --- Validation des règles AVANT toute publication ---------------------------
validate_rule() {
  rule_source=$1
  staging_rule="$ROLLBACK_DIR/$(basename "$rule_source").staged"
  install -m 0440 "$rule_source" "$staging_rule"
  if ! "$MLC_AGENT_VISUDO" -c -f "$staging_rule" >/dev/null 2>&1; then
    error "visudo refuse $(basename "$rule_source") : rien n'est publié"
    exit 4
  fi
}
validate_rule "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent.conf"
validate_rule "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-servicectl.conf"
validate_rule "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-rebootctl.conf"
validate_rule "$CONFIGCTL_RULE_STAGING"
validate_rule "$SERVICECTL_RULE_STAGING"

# Contrôle syntaxique des fichiers JS du helper de configuration (hors harness).
if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
  for source in "$CONFIGCTL_PRIVILEGED_DIR/mlc-agent-configctl.js" \
    "$MLC_AGENT_CONFIGCTL_DIR/privileged-helper.js" \
    "$MLC_AGENT_CONFIGCTL_DIR/config-projection-store.js" \
    "$MLC_AGENT_CONFIGCTL_DIR/source-address.js" \
    "$MLC_AGENT_CONFIGCTL_DIR/enrollment-code.js"; do
    "$MLC_AGENT_NODE" --check "$source" || { error "syntaxe refusée : $(basename "$source")"; exit 3; }
  done
fi

# --- Installation -------------------------------------------------------------
remember "$LIB_PATH"
mkdir -p "$LIB_PATH" "$HELPER_PATH" "$PARSER_PATH" "$SUDOERS_PATH" "$UNIT_PATH" \
  "$ROOT$CONFIG_DIR" "$CONFIGCTL_LIB_PATH" "$SERVERCOM_ETC_PATH"
for directory in "$LIB_PATH" "$HELPER_PATH" "$PARSER_PATH" "$SUDOERS_PATH" "$UNIT_PATH" \
  "$ROOT$CONFIG_DIR" "$CONFIGCTL_LIB_PATH" "$SERVERCOM_ETC_PATH"; do
  chmod 0755 "$directory" 2>/dev/null || true
done
chmod 0750 "$SERVERCOM_ETC_PATH" 2>/dev/null || true
if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
  chown root:servercom "$SERVERCOM_ETC_PATH" 2>/dev/null || true
fi

for target in \
  "$HELPER_PATH/mlc-centralctl.mjs" \
  "$HELPER_PATH/mlc-agent-servicectl.mjs" \
  "$HELPER_PATH/mlc-agent-rebootctl.mjs" \
  "$PARSER_PATH/helper-arguments.mjs" \
  "$SUDOERS_PATH/mlc-agent" \
  "$SUDOERS_PATH/mlc-agent-servicectl" \
  "$SUDOERS_PATH/mlc-agent-rebootctl" \
  "$UNIT_PATH/mlc-agent.service" \
  "$CONFIGCTL_LIB_PATH/mlc-agent-configctl.js" \
  "$CONFIGCTL_LIB_PATH/privileged-helper.js" \
  "$CONFIGCTL_LIB_PATH/config-projection-store.js" \
  "$CONFIGCTL_LIB_PATH/source-address.js" \
  "$CONFIGCTL_LIB_PATH/enrollment-code.js" \
  "$CONFIGCTL_HELPER_PATH" \
  "$CONFIGCTL_SUDOERS_PATH" \
  "$SERVICECTL_SUDOERS_PATH" \
  "$CONFIG_PATH"
do
  remember "$target"
done

install -m 0644 "$MLC_AGENT_SOURCE_DIR/helper/mlc-centralctl.mjs" "$HELPER_PATH/mlc-centralctl.mjs" || { rollback; exit 7; }
install -m 0644 "$MLC_AGENT_SOURCE_DIR/helper/mlc-agent-servicectl.mjs" "$HELPER_PATH/mlc-agent-servicectl.mjs" || { rollback; exit 7; }
# Helper reboot : la règle associée ne porte pas NOEXEC (le helper exécute
# lui-même `systemctl reboot`) ; la contrainte d'argv est interne au module.
install -m 0644 "$MLC_AGENT_SOURCE_DIR/helper/mlc-agent-rebootctl.mjs" "$HELPER_PATH/mlc-agent-rebootctl.mjs" || { rollback; exit 7; }
install -m 0644 "$MLC_AGENT_SOURCE_DIR/src/helper-arguments.mjs" "$PARSER_PATH/helper-arguments.mjs" || { rollback; exit 7; }
install -m 0440 "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent.conf" "$SUDOERS_PATH/mlc-agent" || { rollback; exit 7; }
install -m 0440 "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-servicectl.conf" "$SUDOERS_PATH/mlc-agent-servicectl" || { rollback; exit 7; }
install -m 0440 "$MLC_AGENT_SOURCE_DIR/deploy/sudoers/mlc-agent-rebootctl.conf" "$SUDOERS_PATH/mlc-agent-rebootctl" || { rollback; exit 7; }
install -m 0644 "$MLC_AGENT_SOURCE_DIR/deploy/systemd/mlc-agent.service" "$UNIT_PATH/mlc-agent.service" || { rollback; exit 7; }

# Outil de configuration non secrète (UI ServerCOM) : copie assainie, wrapper
# dédié et règle sudoers limitée au compte servercom.
tr -d '\r' < "$CONFIGCTL_PRIVILEGED_DIR/mlc-agent-configctl.js" > "$ROLLBACK_DIR/configctl-main.js" || { rollback; exit 7; }
tr -d '\r' < "$MLC_AGENT_CONFIGCTL_DIR/privileged-helper.js" > "$ROLLBACK_DIR/configctl-privileged-helper.js" || { rollback; exit 7; }
tr -d '\r' < "$MLC_AGENT_CONFIGCTL_DIR/config-projection-store.js" > "$ROLLBACK_DIR/configctl-config-projection-store.js" || { rollback; exit 7; }
tr -d '\r' < "$MLC_AGENT_CONFIGCTL_DIR/source-address.js" > "$ROLLBACK_DIR/configctl-source-address.js" || { rollback; exit 7; }
tr -d '\r' < "$MLC_AGENT_CONFIGCTL_DIR/enrollment-code.js" > "$ROLLBACK_DIR/configctl-enrollment-code.js" || { rollback; exit 7; }
install -m 0640 "$ROLLBACK_DIR/configctl-main.js" "$CONFIGCTL_LIB_PATH/mlc-agent-configctl.js" || { rollback; exit 7; }
install -m 0640 "$ROLLBACK_DIR/configctl-privileged-helper.js" "$CONFIGCTL_LIB_PATH/privileged-helper.js" || { rollback; exit 7; }
install -m 0640 "$ROLLBACK_DIR/configctl-config-projection-store.js" "$CONFIGCTL_LIB_PATH/config-projection-store.js" || { rollback; exit 7; }
install -m 0640 "$ROLLBACK_DIR/configctl-source-address.js" "$CONFIGCTL_LIB_PATH/source-address.js" || { rollback; exit 7; }
install -m 0640 "$ROLLBACK_DIR/configctl-enrollment-code.js" "$CONFIGCTL_LIB_PATH/enrollment-code.js" || { rollback; exit 7; }

cat > "$ROLLBACK_DIR/configctl-wrapper" <<'EOF'
#!/bin/sh
exec /usr/bin/node /usr/local/lib/mlc-agent-configctl/mlc-agent-configctl.js "$@"
EOF
install -m 0755 "$ROLLBACK_DIR/configctl-wrapper" "$CONFIGCTL_HELPER_PATH" || { rollback; exit 7; }
install -m 0440 "$CONFIGCTL_RULE_STAGING" "$CONFIGCTL_SUDOERS_PATH" || { rollback; exit 7; }
install -m 0440 "$SERVICECTL_RULE_STAGING" "$SERVICECTL_SUDOERS_PATH" || { rollback; exit 7; }

# Configuration non secrète v1 : créée seulement si absente, jamais écrasée.
if [ ! -f "$CONFIG_PATH" ]; then
  printf '{"formatVersion":1,"enabled":false,"rebootEnabled":true,"central":{"baseUrl":"%s"}}\n' "$CENTRAL_URL" > "$ROLLBACK_DIR/agent.json" || { rollback; exit 7; }
  install -m 0640 "$ROLLBACK_DIR/agent.json" "$CONFIG_PATH" || { rollback; exit 7; }
  if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
    chown "root:$SERVICE_USER" "$CONFIG_PATH" || { rollback; exit 7; }
  fi
  log "configuration initiale créée : $CONFIG_PATH (enabled=false, rebootEnabled=true, baseUrl=$CENTRAL_URL)"
else
  log "configuration existante préservée : $CONFIG_PATH"
fi

if [ ! -f "$ROOT$CONFIG_DIR/realtime-variables-token" ]; then
  "$MLC_AGENT_NODE" - <<'NODE' > "$ROLLBACK_DIR/realtime-variables-token" || { rollback; exit 7; }
process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))
NODE
  install -m 0600 "$ROLLBACK_DIR/realtime-variables-token" "$ROOT$CONFIG_DIR/realtime-variables-token" || { rollback; exit 7; }
  if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
    chown "$SERVICE_USER:$SERVICE_USER" "$ROOT$CONFIG_DIR/realtime-variables-token" || { rollback; exit 7; }
  fi
fi

# Arbre agent : copie root:root, non inscriptible par le compte de service.
rm -rf "$LIB_PATH/src" "$LIB_PATH/helper"
mkdir -p "$LIB_PATH/src" "$LIB_PATH/helper"
cp -R "$MLC_AGENT_SOURCE_DIR/src/." "$LIB_PATH/src/" || { rollback; exit 7; }
cp -R "$MLC_AGENT_SOURCE_DIR/helper/." "$LIB_PATH/helper/" || { rollback; exit 7; }
cp "$MLC_AGENT_SOURCE_DIR/package.json" "$LIB_PATH/package.json" || { rollback; exit 7; }
if [ -d "$MLC_AGENT_SOURCE_DIR/node_modules" ]; then
  cp -R "$MLC_AGENT_SOURCE_DIR/node_modules" "$LIB_PATH/node_modules" || { rollback; exit 7; }
fi
# Le paquet peut avoir été extrait avec umask 077. Le compte de service doit
# traverser chaque répertoire et lire chaque fichier, sans écriture dans le
# code livré. Ne cibler que d/f : aucune opération récursive ne suit un lien.
# Le harness Windows n'a pas l'identité POSIX mlc-agent ; il conserve donc les
# modes, tandis que la fixture Linux exerce aussi le changement de groupe.
if id -u "$SERVICE_USER" >/dev/null 2>&1; then
  find "$LIB_PATH" -type d -exec chown root:"$SERVICE_USER" {} + || { rollback; exit 7; }
  find "$LIB_PATH" -type f -exec chown root:"$SERVICE_USER" {} + || { rollback; exit 7; }
elif [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
  error "compte de service absent après préflight : $SERVICE_USER"
  rollback
  exit 7
fi
find "$LIB_PATH" -type d -exec chmod 0750 {} + || { rollback; exit 7; }
find "$LIB_PATH" -type f -exec chmod g+r,go-w {} + || { rollback; exit 7; }

# État privé du compte de service. `reboot-orders` reçoit les ordres atomiques
# du helper rebootctl (O_EXCL par operationId).
mkdir -p "$STATE_PATH" "$STATE_PATH/staging" "$STATE_PATH/operations" "$STATE_PATH/reboot-orders"
for directory in "$STATE_PATH" "$STATE_PATH/staging" "$STATE_PATH/operations" "$STATE_PATH/reboot-orders"; do
  chmod 0700 "$directory" 2>/dev/null || true
done
if [ "$MLC_AGENT_INSTALL_TEST_MODE" != 1 ]; then
  chown -R "$SERVICE_USER:$SERVICE_USER" "$STATE_PATH" || true
fi
chown root:root "$HELPER_PATH/mlc-centralctl.mjs" "$HELPER_PATH/mlc-agent-servicectl.mjs" "$HELPER_PATH/mlc-agent-rebootctl.mjs" \
  "$PARSER_PATH/helper-arguments.mjs" "$SUDOERS_PATH/mlc-agent" "$SUDOERS_PATH/mlc-agent-servicectl" \
  "$SUDOERS_PATH/mlc-agent-rebootctl" \
  "$UNIT_PATH/mlc-agent.service" "$CONFIGCTL_HELPER_PATH" "$CONFIGCTL_SUDOERS_PATH" 2>/dev/null || true
chown -R root:root "$CONFIGCTL_LIB_PATH" 2>/dev/null || true

if [ "$MLC_AGENT_INSTALL_TEST_MODE" = 1 ]; then
  log "INSTALLED (test) lib=$LIB_PATH helpers=$HELPER_PATH rules=$SUDOERS_PATH unit=$UNIT_PATH"
  exit 0
fi

systemctl daemon-reload || { rollback; exit 7; }
systemctl enable --now mlc-agent.service || { rollback; exit 7; }
systemctl is-active --quiet mlc-agent.service || { error "mlc-agent.service inactif"; exit 7; }

log "INSTALLED lib=$LIB_PATH helpers=$HELPER_PATH rules=$SUDOERS_PATH unit=$UNIT_PATH"
log "serverCOM.service et /opt/ServerCOM n'ont pas été touchés."
