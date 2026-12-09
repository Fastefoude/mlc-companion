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

SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TEMP_HELPER=$(mktemp)
TEMP_SUDOERS=$(mktemp)
trap 'rm -f "$TEMP_HELPER" "$TEMP_SUDOERS"' EXIT HUP INT TERM

tr -d '\r' < "$SOURCE_DIR/mlc-networkctl.py" > "$TEMP_HELPER"
chmod 0755 "$TEMP_HELPER"

cat > "$TEMP_SUDOERS" <<'EOF'
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-networkctl wifi-enable
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-networkctl wifi-disable
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-networkctl wifi-config
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-networkctl wifi-status
servercom ALL=(root) NOPASSWD: /usr/local/sbin/mlc-networkctl wired-config
EOF
chmod 0440 "$TEMP_SUDOERS"

visudo -cf "$TEMP_SUDOERS"
install -o root -g root -m 0755 "$TEMP_HELPER" /usr/local/sbin/mlc-networkctl
install -o root -g root -m 0440 "$TEMP_SUDOERS" /etc/sudoers.d/mlc-networkctl
visudo -cf /etc/sudoers.d/mlc-networkctl

echo "mlc-networkctl installé"
