#!/bin/sh
# Fixture POSIX isolée : ne touche que /tmp dans un conteneur Linux éphémère.
set -eu

INSTALLER=/project/installateur/install-mlc-agent.sh
ROOT=$(mktemp -d)
# Le compte distinct doit pouvoir atteindre la cible de fixture ; ce n'est pas
# l'arbre testé, dont les permissions sont contrôlées après installation.
chmod 0755 "$ROOT"
trap 'rm -rf "$ROOT"' EXIT
SOURCE="$ROOT/source"
TARGET="$ROOT/target"
BIN="$ROOT/bin"

mkdir -p "$SOURCE/src/nested" "$SOURCE/helper" "$SOURCE/deploy/sudoers" \
  "$SOURCE/deploy/systemd" "$SOURCE/node_modules/reflect-metadata/deep" \
  "$SOURCE/node_modules/@peculiar/x509/scoped/deep" \
  "$SOURCE/configctl/privileged" "$BIN" "$ROOT/outside"
printf '%s\n' 'hors périmètre' > "$ROOT/outside/sentinel"
chmod 0700 "$ROOT/outside"
addgroup -S mlc-agent
adduser -S -D -H -s /sbin/nologin -G mlc-agent mlc-agent
printf '%s\n' 'export const main = true' > "$SOURCE/src/main.mjs"
printf '%s\n' 'export const nested = true' > "$SOURCE/src/nested/module.mjs"
printf '%s\n' 'export {}' > "$SOURCE/src/helper-arguments.mjs"
printf '%s\n' 'export {}' > "$SOURCE/helper/mlc-centralctl.mjs"
printf '%s\n' 'export {}' > "$SOURCE/helper/mlc-agent-servicectl.mjs"
printf '%s\n' 'export {}' > "$SOURCE/helper/mlc-agent-rebootctl.mjs"
printf '%s\n' '{"name":"fixture","version":"1.0.0"}' > "$SOURCE/package.json"
printf '%s\n' '{"lockfileVersion":3,"packages":{}}' > "$SOURCE/package-lock.json"
printf '%s\n' 'fixture' > "$SOURCE/node_modules/reflect-metadata/package.json"
printf '%s\n' 'fixture' > "$SOURCE/node_modules/reflect-metadata/deep/value.js"
printf '%s\n' 'fixture' > "$SOURCE/node_modules/@peculiar/x509/package.json"
printf '%s\n' 'fixture' > "$SOURCE/node_modules/@peculiar/x509/scoped/deep/value.js"
printf '%s\n' 'mlc-agent ALL=(root) NOPASSWD: /bin/true' > "$SOURCE/deploy/sudoers/mlc-agent.conf"
printf '%s\n' 'mlc-agent ALL=(root) NOPASSWD: /bin/true' > "$SOURCE/deploy/sudoers/mlc-agent-servicectl.conf"
printf '%s\n' 'mlc-agent ALL=(root) NOPASSWD: /bin/true' > "$SOURCE/deploy/sudoers/mlc-agent-rebootctl.conf"
printf '%s\n' '[Service]' > "$SOURCE/deploy/systemd/mlc-agent.service"
printf '%s\n' 'export {}' > "$SOURCE/configctl/privileged/mlc-agent-configctl.js"
printf '%s\n' 'export {}' > "$SOURCE/configctl/privileged-helper.js"
printf '%s\n' 'export {}' > "$SOURCE/configctl/source-address.js"
printf '%s\n' 'export {}' > "$SOURCE/configctl/config-projection-store.js"
printf '%s\n' 'export {}' > "$SOURCE/configctl/enrollment-code.js"
(
  cd "$SOURCE"
  sha256sum src/main.mjs src/nested/module.mjs src/helper-arguments.mjs \
    helper/mlc-centralctl.mjs helper/mlc-agent-servicectl.mjs helper/mlc-agent-rebootctl.mjs package.json package-lock.json \
    node_modules/reflect-metadata/package.json node_modules/reflect-metadata/deep/value.js \
    node_modules/@peculiar/x509/package.json node_modules/@peculiar/x509/scoped/deep/value.js \
    > prebundle-manifest.sha256
)
# Reproduit une archive livrée avec umask 077, y compris les paquets scoped imbriqués.
ln -s "$ROOT/outside" "$SOURCE/node_modules/@peculiar/x509/outside-link"
find "$SOURCE" -type d -exec chmod 0700 {} +
find "$SOURCE" -type f -exec chmod 0600 {} +
printf '%s\n' '#!/bin/sh' 'exit 0' > "$BIN/visudo"
chmod 0755 "$BIN/visudo"

run_installer() {
  PATH="$BIN:$PATH" \
  MLC_AGENT_INSTALL_TEST_MODE=1 \
  MLC_AGENT_INSTALL_ROOT="$TARGET" \
  MLC_AGENT_SOURCE_DIR="$SOURCE" \
  MLC_AGENT_CONFIGCTL_DIR="$SOURCE/configctl" \
  MLC_AGENT_VISUDO="$BIN/visudo" \
  MLC_AGENT_NODE=/bin/true \
  sh "$INSTALLER" --apply
}

run_installer
LIB="$TARGET/usr/local/lib/mlc-agent"
# L'utilisateur distinct doit traverser tous les dossiers, lire tous les fichiers, sans écriture.
su -s /bin/sh mlc-agent -c "find '$LIB' -type d -exec test -x {} \; -a -type f -exec test -r {} \; -a -type f -exec test ! -w {} \;"
[ -L "$LIB/node_modules/@peculiar/x509/outside-link" ]
# La normalisation ignore le lien : la cible hors arbre garde root:root 0700.
[ "$(stat -c '%a:%U:%G' "$ROOT/outside")" = '700:root:root' ]
find "$LIB" -type d -exec stat -c '%a:%U:%G' {} + | grep -Eq '^750:root:mlc-agent$'
find "$LIB" -type f -exec stat -c '%a:%U:%G' {} + | grep -Eq '^640:root:mlc-agent$'
# Réinstallation : le contrat de permission est conservé.
run_installer
su -s /bin/sh mlc-agent -c "test -r '$LIB/node_modules/@peculiar/x509/scoped/deep/value.js' && test ! -w '$LIB/node_modules/@peculiar/x509/scoped/deep/value.js'"
# Rollback : échec forcé de la copie récursive; l'arbre précédent reste lisible/non inscriptible.
printf '%s\n' '#!/bin/sh' 'if [ "${1:-}" = -R ]; then exit 1; fi' 'exec /bin/cp "$@"' > "$BIN/cp"
chmod 0755 "$BIN/cp"
if run_installer; then
  printf '%s\n' 'la réinstallation avec cp défaillant devait échouer' >&2
  exit 1
fi
su -s /bin/sh mlc-agent -c "test -r '$LIB/node_modules/reflect-metadata/deep/value.js' && test ! -w '$LIB/node_modules/reflect-metadata/deep/value.js'"
