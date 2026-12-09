#!/bin/sh
# sync-mlc-agent.sh — régénère la copie vendorisée `ServerCOM/mlc-agent/`.
#
# L'agent est livré DANS l'artefact ServerCOM : un seul dossier à transférer,
# un seul installateur à exécuter. La source de vérité reste
# `MLC Centrale/mlc-agent` (développement et contrats Central) ; ce script ne
# fait que la recopier, et `test/mlc-agent-vendor-sync.test.js` refuse toute
# divergence.
#
# Usage : sh scripts/sync-mlc-agent.sh [--apply]
#         (plan seul par défaut)
#
# Codes : 0 succès/plan, 2 usage, 5 source manquante.

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
SERVERCOM_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
SOURCE_DIR="${MLC_AGENT_SOURCE:-$(CDPATH= cd -- "$SERVERCOM_DIR/../MLC Centrale/mlc-agent" 2>/dev/null && pwd -P || echo '')}"
TARGET_DIR="$SERVERCOM_DIR/mlc-agent"

# Contrats d'intégration Central : ils importent `MLC Centrale/src` et n'ont
# aucun sens dans l'artefact ServerCOM.
EXCLUDED_TEST=enrollment-loopback-tls.test.mjs

APPLY=0
for argument in "$@"; do
  case "$argument" in
    --apply) APPLY=1 ;;
    -h|--help)
      printf '%s\n' "Usage: sh scripts/sync-mlc-agent.sh [--apply]"
      exit 0
      ;;
    *)
      printf 'option inconnue : %s\n' "$argument" >&2
      exit 2
      ;;
  esac
done

if [ -z "$SOURCE_DIR" ] || [ ! -d "$SOURCE_DIR/src" ]; then
  printf 'source agent introuvable : %s\n' "${SOURCE_DIR:-<absent>}" >&2
  exit 5
fi

echo "source : $SOURCE_DIR"
echo "cible  : $TARGET_DIR"
echo "exclu  : test/$EXCLUDED_TEST (contrat Central)"
echo "mutations : suppression de la cible, copie de src, helper, deploy, test, package.json, package-lock.json, node_modules"

if [ "$APPLY" -eq 0 ]; then
  echo "PLAN SEUL — relancer avec --apply pour régénérer la copie vendorisée."
  exit 0
fi

rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"
for item in src helper deploy test package.json package-lock.json node_modules; do
  [ -e "$SOURCE_DIR/$item" ] || { printf 'élément manquant : %s\n' "$item" >&2; exit 5; }
  cp -R "$SOURCE_DIR/$item" "$TARGET_DIR/$item"
done
rm -f "$TARGET_DIR/test/$EXCLUDED_TEST"

NODE_TARGET_DIR=$TARGET_DIR
case "$(uname -s)" in
  MINGW*|MSYS*) NODE_TARGET_DIR=$(cd "$TARGET_DIR" && pwd -W) ;;
esac

node -e '
const fs = require("node:fs");
const file = process.argv[1];
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
const excluded = process.argv[2];
pkg.description = "Copie vendorisée de l agent mlc-agent, livrée dans l artefact ServerCOM unique. Source de vérité : MLC Centrale/mlc-agent.";
pkg.scripts.test = pkg.scripts.test.split(" ").filter((entry) => !entry.includes(excluded)).join(" ");
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
' "$NODE_TARGET_DIR/package.json" "${EXCLUDED_TEST%.test.mjs}"

(
  cd "$TARGET_DIR"
  find . -type f ! -name prebundle-manifest.sha256 -exec sha256sum {} + | LC_ALL=C sort -k2
) > "$TARGET_DIR/prebundle-manifest.sha256"

echo "SYNCED $TARGET_DIR"
