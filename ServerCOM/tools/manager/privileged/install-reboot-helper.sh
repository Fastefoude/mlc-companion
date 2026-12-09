#!/bin/sh
set -eu
SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SOURCE_HELPER="$SOURCE_DIR/mlc-rebootctl.py"
TARGET_HELPER="/usr/local/sbin/mlc-rebootctl"
SUDOERS_TARGET="/etc/sudoers.d/mlc-rebootctl"
[ "$(id -u)" -eq 0 ] || { echo "Exécuter avec sudo" >&2; exit 1; }
id servercom >/dev/null 2>&1 || { echo "Utilisateur servercom introuvable" >&2; exit 1; }
TEMP_HELPER=$(mktemp)
TEMP_SUDOERS=$(mktemp)
trap 'rm -f "$TEMP_HELPER" "$TEMP_SUDOERS"' EXIT HUP INT TERM
tr -d '\r' < "$SOURCE_HELPER" > "$TEMP_HELPER"
python3 -m py_compile "$TEMP_HELPER"
install -o root -g root -m 0755 "$TEMP_HELPER" "$TARGET_HELPER"
printf '%s\n' 'Cmnd_Alias MLC_REBOOTCTL = /usr/local/sbin/mlc-rebootctl' 'servercom ALL=(root) NOPASSWD: MLC_REBOOTCTL' > "$TEMP_SUDOERS"
chmod 0440 "$TEMP_SUDOERS"
visudo -cf "$TEMP_SUDOERS"
install -o root -g root -m 0440 "$TEMP_SUDOERS" "$SUDOERS_TARGET"
visudo -cf "$SUDOERS_TARGET"
echo "mlc-rebootctl installé"
