#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "Exécuter avec sudo" >&2
  exit 1
fi

if ! id servercom >/dev/null 2>&1; then
  echo "Utilisateur servercom introuvable." >&2
  exit 1
fi
if ! id mlc-agent >/dev/null 2>&1; then
  echo "Utilisateur mlc-agent introuvable." >&2
  exit 1
fi

SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SOURCE_DIR/.." && pwd)
TARGET_DIR=/usr/local/lib/mlc-agent-configctl
TARGET_HELPER=/usr/local/sbin/mlc-agent-configctl
SUDOERS_TARGET=/etc/sudoers.d/mlc-agent-configctl
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT HUP INT TERM

for source in "$SOURCE_DIR/mlc-agent-configctl.js" "$ROOT_DIR/privileged-helper.js" "$ROOT_DIR/config-projection-store.js" "$ROOT_DIR/enrollment-code.js" "$ROOT_DIR/source-address.js"; do
  if [ ! -f "$source" ]; then
    echo "Source helper introuvable: $source" >&2
    exit 1
  fi
done

install -d -o root -g root -m 0750 "$TARGET_DIR"
if ! install -d -o root -g servercom -m 0750 /etc/servercom; then
  echo "Répertoire /etc/servercom non créé" >&2
  exit 1
fi
tr -d '\r' < "$SOURCE_DIR/mlc-agent-configctl.js" > "$TMP_DIR/main.js"
tr -d '\r' < "$ROOT_DIR/privileged-helper.js" > "$TMP_DIR/privileged-helper.js"
tr -d '\r' < "$ROOT_DIR/config-projection-store.js" > "$TMP_DIR/config-projection-store.js"
tr -d '\r' < "$ROOT_DIR/enrollment-code.js" > "$TMP_DIR/enrollment-code.js"
tr -d '\r' < "$ROOT_DIR/source-address.js" > "$TMP_DIR/source-address.js"
/usr/bin/node --check "$TMP_DIR/main.js"
/usr/bin/node --check "$TMP_DIR/privileged-helper.js"
/usr/bin/node --check "$TMP_DIR/config-projection-store.js"
/usr/bin/node --check "$TMP_DIR/enrollment-code.js"
/usr/bin/node --check "$TMP_DIR/source-address.js"
install -o root -g root -m 0640 "$TMP_DIR/main.js" "$TARGET_DIR/main.js"
install -o root -g root -m 0640 "$TMP_DIR/privileged-helper.js" "$TARGET_DIR/privileged-helper.js"
install -o root -g root -m 0640 "$TMP_DIR/config-projection-store.js" "$TARGET_DIR/config-projection-store.js"
install -o root -g root -m 0640 "$TMP_DIR/enrollment-code.js" "$TARGET_DIR/enrollment-code.js"
install -o root -g root -m 0640 "$TMP_DIR/source-address.js" "$TARGET_DIR/source-address.js"

cat > "$TMP_DIR/wrapper" <<'EOF'
#!/bin/sh
exec /usr/bin/node /usr/local/lib/mlc-agent-configctl/main.js "$@"
EOF
install -o root -g root -m 0755 "$TMP_DIR/wrapper" "$TARGET_HELPER"

cat > "$TMP_DIR/sudoers" <<'EOF'
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-agent-configctl read-projection, /usr/local/sbin/mlc-agent-configctl update-configuration, /usr/local/sbin/mlc-agent-configctl install-bootstrap, /usr/local/sbin/mlc-agent-configctl verify-reboot-token, /usr/local/sbin/mlc-agent-configctl verify-realtime-variables-token
EOF
chmod 0440 "$TMP_DIR/sudoers"
visudo -cf "$TMP_DIR/sudoers"
install -o root -g root -m 0440 "$TMP_DIR/sudoers" "$SUDOERS_TARGET"
visudo -cf "$SUDOERS_TARGET"

echo "mlc-agent-configctl installé"
