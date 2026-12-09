#!/bin/sh
set -eu

SOURCE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
SOURCE_HELPER="$SOURCE_DIR/mlc-modulectl.py"
TARGET_HELPER="/usr/local/sbin/mlc-modulectl"
SUDOERS_TARGET="/etc/sudoers.d/mlc-modulectl"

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
trap cleanup EXIT INT TERM

# Les sources peuvent transiter par Windows : supprimer CR avant installation.
tr -d '\r' < "$SOURCE_HELPER" > "$HELPER_TMP"
python3 -m py_compile "$HELPER_TMP"
install -o root -g root -m 0755 "$HELPER_TMP" "$TARGET_HELPER"

install -d -o root -g servercom -m 0750 /var/lib/servercom/companion-module-manager
install -d -o servercom -g servercom -m 0750 /var/lib/servercom/companion-module-manager/uploads
install -d -o root -g root -m 0700 /var/lib/servercom/companion-module-manager/work
install -d -o root -g root -m 0700 /var/lib/servercom/companion-module-manager/quarantine
install -d -o root -g servercom -m 0770 /var/lib/servercom/companion-module-manager/exports
chown root:servercom /var/lib/servercom/companion-module-manager/exports
chmod 0770 /var/lib/servercom/companion-module-manager/exports

cat > "$SUDOERS_TMP" <<'EOF'
Cmnd_Alias MLC_MODULECTL = /usr/local/sbin/mlc-modulectl list, /usr/local/sbin/mlc-modulectl import, /usr/local/sbin/mlc-modulectl export, /usr/local/sbin/mlc-modulectl quarantine
servercom ALL=(root) NOPASSWD: MLC_MODULECTL
EOF

chmod 0440 "$SUDOERS_TMP"
visudo -cf "$SUDOERS_TMP"
install -o root -g root -m 0440 "$SUDOERS_TMP" "$SUDOERS_TARGET"
visudo -cf "$SUDOERS_TARGET"

echo "Companion Module Manager helper installé."
echo "Helper : $TARGET_HELPER"
echo "Sudoers: $SUDOERS_TARGET"
