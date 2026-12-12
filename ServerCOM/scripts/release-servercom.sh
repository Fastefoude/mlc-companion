#!/bin/sh
# Publie le bundle ServerCOM d'un tag comme GitHub Release (décision admin 2026-12-12).
# Parcours « Pi seul » : le Pi neuf télécharge la Release directement, sans ordi
# de préparation (curl -O releases/download/<tag>/...).
#
# Usage : sh scripts/release-servercom.sh <tag>   (ex. v0.0.3)
#
# Règles :
#   - le bundle est TOUJOURS construit par scripts/bundle-servercom.sh <tag>
#     (clone propre du dépôt distant, jamais l'arbre local) ;
#   - la Release est créée sur <tag> avec le tar.gz + son .sha256 en pièces jointes ;
#   - les noms de pièces sont STABLES (pas d'horodatage) pour une URL de
#     téléchargement déterministe : servercom-bundle-<tag>.tar.gz[.sha256] ;
#   - vérification post-publication : l'asset distant a la même empreinte
#     sha256 que le fichier local (l'upload est re-téléchargé et comparé) ;
#   - authentification : le credential helper git (store) — aucun token écrit
#     par ce script dans un fichier du dépôt.
set -eu

unset CDPATH

TAG=${1:-}
[ -n "$TAG" ] || { printf 'usage: sh scripts/release-servercom.sh <tag>\n' >&2; exit 1; }

REPO_SLUG=${SERVERCOM_RELEASE_REPO:-Fastefoude/mlc-companion}
API="https://api.github.com/repos/$REPO_SLUG"
DL="https://github.com/$REPO_SLUG/releases/download/$TAG"

log() { printf '[release] %s\n' "$*"; }
fail() { printf '[release] ERREUR: %s\n' "$*" >&2; exit 1; }

for required_command in git curl sha256sum awk npm tar; do
  command -v "$required_command" >/dev/null 2>&1 || fail "commande requise absente: $required_command"
done

# 0) Le tag doit exister sur le distant (figé par ailleurs).
TAG_COMMIT=$(git ls-remote --tags "https://github.com/$REPO_SLUG.git" "refs/tags/$TAG" 2>/dev/null | awk '!/\^\{\}/ { print $1; exit }')
[ -n "$TAG_COMMIT" ] || fail "tag $TAG absent du dépôt distant — figer et pousser le tag avant de publier une release"

# 1) Bundle depuis le tag (clone propre, préflight, empreinte).
log "Bundle depuis le tag $TAG"
sh scripts/bundle-servercom.sh "$TAG"

# 2) Nom stable : servercom-bundle-<tag>.tar.gz (+ .sha256).
BUNDLE_DIR=${SERVERCOM_BUNDLE_OUT:-dist}
STAMPED=$(ls -t "$BUNDLE_DIR"/servercom-bundle-"$TAG"-*.tar.gz | head -1)
[ -n "$STAMPED" ] || fail "archive bundle absente dans $BUNDLE_DIR"
STABLE="$BUNDLE_DIR/servercom-bundle-$TAG.tar.gz"
cp "$STAMPED" "$STABLE"
( cd "$BUNDLE_DIR" && sha256sum "servercom-bundle-$TAG.tar.gz" > "servercom-bundle-$TAG.tar.gz.sha256" )
LOCAL_SHA=$(awk '{print $1}' "$STABLE.sha256")
log "Empreinte locale: $LOCAL_SHA"

# 3) Token : credential helper git (store) — jamais écrit par ce script.
TOKEN=$(printf 'protocol=https\nhost=github.com\n' | git credential fill 2>/dev/null | sed -n 's/^password=//p')
[ -n "$TOKEN" ] || fail "aucun credential github.com disponible (git credential fill) — voir credential.helper"

AUTH="Authorization: bearer $TOKEN"

# 4) Release (brouillon si elle existe déjà : on la réutilise).
RELEASE_ID=$(curl -fsSL -H "$AUTH" "$API/releases/tags/$TAG" 2>/dev/null | sed -n 's/.*"id": *\([0-9]*\).*/\1/p' | head -1)
if [ -n "$RELEASE_ID" ]; then
  log "Release $TAG existante (id $RELEASE_ID) — mise à jour des assets"
  # Retirer les assets de même nom (l'upload GitHub refuse les doublons).
  for asset in servercom-bundle-"$TAG".tar.gz servercom-bundle-"$TAG".tar.gz.sha256; do
    ASSET_URL=$(curl -fsSL -H "$AUTH" "$API/releases/$RELEASE_ID/assets" 2>/dev/null \
      | tr ',' '\n' | sed -n "s/.*\"url\": *\"\([^\"]*\/assets\/[0-9]*\)\".*/\1/p" \
      | while read -r u; do curl -fsSL -H "$AUTH" "$u" 2>/dev/null | grep -q "\"name\": *\"$asset\"" && echo "$u" && break; done)
    [ -z "$ASSET_URL" ] || { curl -fsSL -X DELETE -H "$AUTH" "$ASSET_URL" >/dev/null 2>&1 || true; log "asset $asset retiré avant re-upload"; }
  done
else
  log "Création de la release $TAG"
  RELEASE_JSON=$(printf '{"tag_name":"%s","name":"%s","draft":false,"prerelease":false,"body":"Bundle ServerCOM depuis tag %s. Parcours Pi seul : curl -fsSL -O %s/servercom-bundle-%s.tar.gz et .sha256"}' "$TAG" "$TAG" "$TAG" "$DL" "$TAG")
  RELEASE_ID=$(curl -fsSL -X POST -H "$AUTH" -H 'Accept: application/vnd.github+json' \
    -d "$RELEASE_JSON" "$API/releases" 2>/dev/null | sed -n 's/.*"id": *\([0-9]*\).*/\1/p' | head -1)
  [ -n "$RELEASE_ID" ] || fail "création de la release impossible (API GitHub) — vérifier le scope du token (repo)"
  log "Release créée (id $RELEASE_ID)"
fi
UPLOAD_URL="https://uploads.github.com/repos/$REPO_SLUG/releases/$RELEASE_ID/assets"

for asset in "$STABLE" "$STABLE.sha256"; do
  name=$(basename "$asset")
  curl -fsSL -X POST -H "$AUTH" -H 'Content-Type: application/octet-stream' \
    --data-binary "@$asset" "$UPLOAD_URL?name=$name" >/dev/null 2>&1 || \
    fail "upload de $name impossible"
  log "Asset publié: $name"
done

# 5) Vérification post-publication : l'asset public a la même empreinte que le local.
log "Vérification : re-téléchargement de l'asset public"
VERIFY=$(mktemp -d)
trap 'rm -rf "$VERIFY"' EXIT HUP INT TERM
curl -fsSL -o "$VERIFY/remote.tar.gz" "$DL/servercom-bundle-$TAG.tar.gz" || \
  fail "asset public injoignable: $DL/servercom-bundle-$TAG.tar.gz"
REMOTE_SHA=$(sha256sum "$VERIFY/remote.tar.gz" | awk '{print $1}')
[ "$REMOTE_SHA" = "$LOCAL_SHA" ] || \
  fail "empreinte de l'asset public ($REMOTE_SHA) != locale ($LOCAL_SHA) — release incohérente, reprendre"
curl -fsSL -o "$VERIFY/remote.sha256" "$DL/servercom-bundle-$TAG.tar.gz.sha256" || \
  fail "asset .sha256 injoignable"
grep -q "$LOCAL_SHA" "$VERIFY/remote.sha256" || fail "le .sha256 public ne correspond pas au bundle local"

log "Release $TAG vérifiée : empreinte $LOCAL_SHA identique local/distant"
log "URL stable: $DL/servercom-bundle-$TAG.tar.gz (+ .sha256)"
log "Pi neuf   : curl -fsSL -O $DL/servercom-bundle-$TAG.tar.gz && curl -fsSL -O $DL/servercom-bundle-$TAG.tar.gz.sha256"