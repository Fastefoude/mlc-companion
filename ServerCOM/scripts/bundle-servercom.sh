#!/bin/sh
# Produit l'archive bundlée ServerCOM depuis un clone PROPRE du tag git attendu.
# Base de référence : v0.0.1 = premier push fonctionnel a53ce9a (décision administrateur 2026-12-09).
#
# Usage : sh scripts/bundle-servercom.sh [tag]      (défaut : v0.0.1)
#         (ou `npm run bundle` depuis ServerCOM/)
#
# Règles :
#   - le bundle est TOUJOURS construit depuis un clone propre du dépôt distant,
#     jamais depuis l'arbre de travail local (modifications non commitées exclues) ;
#   - échec explicite si le tag est absent du dépôt distant, s'il ne pointe pas sur la
#     base attendue, ou si l'arbre cloné n'est pas propre ;
#   - npm ci s'exécute UNIQUEMENT sur ce poste de préparation, jamais sur le Pi ;
#   - l'archive (tar.gz) contient ServerCOM + node_modules + mlc-agent + ses node_modules ;
#   - aucun secret : le contenu vient d'un clone du dépôt public, et aucune valeur
#     d'exécution (credentials, passphrase) n'est écrite par ce script.
#
# Variables (tests / exploitation) :
#   SERVERCOM_BUNDLE_REPO           dépôt source (défaut : origin GitHub)
#   SERVERCOM_BUNDLE_EXPECT_COMMIT  commit attendu du tag (défaut : a53ce9a de v0.0.1)
#   SERVERCOM_BUNDLE_OUT            dossier de sortie (défaut : dist)
set -eu

# Un CDPATH hérité fausserait les résolutions de chemins (cd dans les substitutions).
unset CDPATH

TAG=${1:-v0.0.1}
REPO=${SERVERCOM_BUNDLE_REPO:-git@github.com:Fastefoude/mlc-companion.git}
EXPECT_COMMIT=${SERVERCOM_BUNDLE_EXPECT_COMMIT:-a53ce9ac0de2904aa8fa0aba6b41a20b7fe13359}
OUT_DIR=${SERVERCOM_BUNDLE_OUT:-dist}

log() { printf '[bundle] %s\n' "$*"; }
fail() { printf '[bundle] ERREUR: %s\n' "$*" >&2; exit 1; }

# Le clone est fait hors du dépôt de préparation : sans cette reprise, une identité SSH
# configurée localement (core.sshCommand) serait perdue à l'extérieur de l'arbre.
if [ -n "${SERVERCOM_BUNDLE_SSH_COMMAND:-}" ]; then
  GIT_SSH_COMMAND=$SERVERCOM_BUNDLE_SSH_COMMAND
  export GIT_SSH_COMMAND
else
  ORIGIN_SSH_COMMAND=$(git config --get core.sshCommand 2>/dev/null || true)
  if [ -n "$ORIGIN_SSH_COMMAND" ]; then
    GIT_SSH_COMMAND=$ORIGIN_SSH_COMMAND
    export GIT_SSH_COMMAND
    log "Identité SSH reprise de la configuration locale (core.sshCommand)"
  fi
fi

for required_command in git npm tar sha256sum awk mktemp; do
  command -v "$required_command" >/dev/null 2>&1 || fail "Commande requise absente: $required_command"
done

log "Tag cible: $TAG — dépôt $REPO"

# 1) Le tag doit exister sur le dépôt distant : sans lui, aucun clone reproductible.
TAG_REFS=$(git ls-remote --tags "$REPO" "refs/tags/$TAG" 2>/dev/null) || \
  fail "dépôt distant inaccessible: $REPO (vérifier l'accès ssh/HTTPS et le nom du dépôt)"
[ -n "$TAG_REFS" ] || \
  fail "tag $TAG absent du dépôt distant $REPO : créer le tag sur le commit de base puis le pousser avant de bundler"

TAG_COMMIT=$(printf '%s\n' "$TAG_REFS" | awk '!/\^\{\}/ { print $1; exit }')
[ -n "$TAG_COMMIT" ] || fail "tag $TAG illisible sur $REPO"
# La vérification stricte de commit ne porte QUE sur la base v0.0.1 (décision
# administrateur 2026-12-09). Tout autre tag (v0.0.2-rc1, v0.0.2…) doit
# simplement exister : son commit est celui validé au moment du taggage.
if [ "$TAG" = "v0.0.1" ] && [ "$TAG_COMMIT" != "$EXPECT_COMMIT" ]; then
  fail "tag v0.0.1 ne pointe pas sur la base attendue: $TAG_COMMIT alors que $EXPECT_COMMIT est attendu (v0.0.1 = push a53ce9a)"
fi
log "Tag $TAG vérifié sur le distant: $TAG_COMMIT"

mkdir -p "$OUT_DIR"
OUT_ABS=$(cd -- "$OUT_DIR" && pwd -P)
STAMP=$(date +%Y%m%d-%H%M%S)
ARCHIVE="servercom-bundle-$TAG-$STAMP.tar.gz"

WORK=$(mktemp -d)
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT HUP INT TERM

# 2) Clone propre (profondeur 1) : l'arbre de travail local n'est jamais utilisé.
log "Clone propre du tag $TAG"
( cd "$WORK" && git clone -q --depth 1 --branch "$TAG" "$REPO" repo ) || \
  fail "clone du tag $TAG impossible depuis $REPO"
( cd "$WORK" && [ "$(git -C repo rev-parse HEAD)" = "$TAG_COMMIT" ] ) || \
  fail "le clone du tag $TAG ne correspond pas au commit attendu $TAG_COMMIT"

if ! ( cd "$WORK" && [ -z "$(git -C repo status --porcelain)" ] ); then
  fail "arbre cloné non propre après extraction du tag $TAG (le tag doit désigner un état commité)"
fi

# 3) Dépendances installées ICI, jamais sur le Pi.
log "Installation des dépendances (poste de préparation uniquement)"
( cd "$WORK/repo/ServerCOM" && npm ci --no-audit --no-fund >/dev/null 2>&1 ) || \
  fail "npm ci a échoué dans ServerCOM (poste de préparation)"
( cd "$WORK/repo/ServerCOM/mlc-agent" && npm ci --no-audit --no-fund >/dev/null 2>&1 ) || \
  fail "npm ci a échoué dans ServerCOM/mlc-agent (poste de préparation)"

# 4) Préflight de l'artefact : tout ce qui doit partir sur le Pi est présent.
( cd "$WORK/repo/ServerCOM" || exit 1
  for required_path in index.js package.json node_modules \
    installateur/install-servercom.sh installateur/install-servercom-complete.sh \
    mlc-agent/package.json mlc-agent/src/main.mjs mlc-agent/node_modules; do
    [ -e "$required_path" ] || { printf '[bundle] ERREUR: %s absent de l artefact\n' "$required_path" >&2; exit 1; }
  done
) || fail "artefact incomplet dans le tag $TAG (ServerCOM ou mlc-agent)"

# 5) Archive + empreinte SHA-256.
log "Création de l'archive"
( cd "$WORK" && tar -czf "$OUT_ABS/$ARCHIVE" repo/ServerCOM --transform 's,^repo/,,' ) || \
  fail "création de l'archive impossible"
( cd "$OUT_ABS" && sha256sum "$ARCHIVE" > "$ARCHIVE.sha256" ) || \
  fail "calcul de l'empreinte SHA-256 impossible"

log "Archive  : $OUT_ABS/$ARCHIVE"
log "Empreinte: $OUT_ABS/$ARCHIVE.sha256"
log "Source   : clone propre du tag $TAG ($EXPECT_COMMIT) — aucun npm install sur le Pi"
