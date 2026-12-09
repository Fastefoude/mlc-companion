#!/bin/sh
set -eu

SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SOURCE_HELPER="$SOURCE_DIR/mlc-displayctl.py"
TARGET_HELPER="/usr/local/sbin/mlc-displayctl"
SUDOERS_TARGET="/etc/sudoers.d/mlc-displayctl"

if [ "$(id -u)" -ne 0 ]; then
  echo "Cet installateur doit être exécuté avec sudo." >&2
  exit 1
fi

if ! id servercom >/dev/null 2>&1; then
  echo "Utilisateur servercom introuvable." >&2
  exit 1
fi

if [ ! -f "$SOURCE_HELPER" ]; then
  echo "Helper source introuvable: $SOURCE_HELPER" >&2
  exit 1
fi

HELPER_TMP=$(mktemp)
SUDOERS_TMP=$(mktemp)
cleanup() {
  rm -f "$HELPER_TMP" "$SUDOERS_TMP"
}
trap cleanup EXIT HUP INT TERM

# Les sources peuvent transiter par Windows : supprimer CR avant installation.
tr -d '\r' < "$SOURCE_HELPER" > "$HELPER_TMP"
python3 -m py_compile "$HELPER_TMP"
install -o root -g root -m 0755 "$HELPER_TMP" "$TARGET_HELPER"

cat > "$SUDOERS_TMP" <<'EOF'
Cmnd_Alias MLC_DISPLAYCTL = /usr/local/sbin/mlc-displayctl status, /usr/local/sbin/mlc-displayctl set-rotation, /usr/local/sbin/mlc-displayctl set-sleep
servercom ALL=(root) NOPASSWD: MLC_DISPLAYCTL
EOF
chmod 0440 "$SUDOERS_TMP"
visudo -cf "$SUDOERS_TMP"
install -o root -g root -m 0440 "$SUDOERS_TMP" "$SUDOERS_TARGET"
visudo -cf "$SUDOERS_TARGET"

echo "mlc-displayctl installé."
echo "Helper : $TARGET_HELPER"
echo "Sudoers : $SUDOERS_TARGET"
