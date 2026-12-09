#!/usr/bin/env bash
# install-mlc-centralctl.sh — installe la frontière privilégiée mlc-centralctl.
#
# Par défaut : PLAN SEUL (aucune écriture). L'installation réelle exige --apply.
#
# Usage : install-mlc-centralctl.sh [--apply]
#
# Variables d'environnement (surchargeables, utile en test) :
#   MLC_ROOT         préfixe racine appliqué à toutes les cibles (défaut : vide)
#   MLC_SBIN         répertoire du helper           (défaut : /usr/local/sbin)
#   MLC_SRC          répertoire du parseur partagé  (défaut : /usr/local/src)
#   MLC_SUDOERS_D    répertoire sudoers.d           (défaut : /etc/sudoers.d)
#   MLC_USER         compte de service              (défaut : mlc-agent)
#   MLC_SOURCE_DIR   racine du paquet mlc-agent     (défaut : parent du script)
#   MLC_GETENT       commande de résolution compte  (défaut : getent)
#   MLC_VISUDO       commande de validation sudoers (défaut : visudo)
#
# Codes de sortie : 0 succès, 2 usage, 3 compte absent, 4 visudo refuse,
#                   5 source manquante, 6 privilèges insuffisants.

set -euo pipefail

MLC_ROOT="${MLC_ROOT:-}"
MLC_SBIN="${MLC_SBIN:-/usr/local/sbin}"
MLC_SRC="${MLC_SRC:-/usr/local/src}"
MLC_SUDOERS_D="${MLC_SUDOERS_D:-/etc/sudoers.d}"
MLC_USER="${MLC_USER:-mlc-agent}"
MLC_GETENT="${MLC_GETENT:-getent}"
MLC_VISUDO="${MLC_VISUDO:-visudo}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MLC_SOURCE_DIR="${MLC_SOURCE_DIR:-$(cd "${SCRIPT_DIR}/.." && pwd)}"

APPLY=0
for argument in "$@"; do
  case "${argument}" in
    --apply) APPLY=1 ;;
    *)
      echo "Option inconnue : ${argument}" >&2
      echo "Usage : $0 [--apply]" >&2
      exit 2
      ;;
  esac
done

HELPER_SOURCE="${MLC_SOURCE_DIR}/helper/mlc-centralctl.mjs"
PARSER_SOURCE="${MLC_SOURCE_DIR}/src/helper-arguments.mjs"
RULE_SOURCE="${MLC_SOURCE_DIR}/deploy/sudoers/mlc-agent.conf"

HELPER_TARGET="${MLC_ROOT}${MLC_SBIN}/mlc-centralctl.mjs"
PARSER_TARGET="${MLC_ROOT}${MLC_SRC}/helper-arguments.mjs"
RULE_TARGET="${MLC_ROOT}${MLC_SUDOERS_D}/mlc-agent"

missing=0
for source in "${HELPER_SOURCE}" "${PARSER_SOURCE}" "${RULE_SOURCE}"; do
  if [ ! -f "${source}" ]; then
    echo "Source manquante : ${source}" >&2
    missing=1
  fi
done
if [ "${missing}" -ne 0 ]; then
  exit 5
fi

# Le compte de service doit exister AVANT toute installation : sans lui, la
# règle sudoers désignerait un compte inexistant (échec silencieux au runtime).
if ! "${MLC_GETENT}" passwd "${MLC_USER}" >/dev/null 2>&1; then
  echo "Compte de service introuvable : ${MLC_USER}" >&2
  exit 3
fi

if [ "${APPLY}" -eq 1 ] && [ -z "${MLC_ROOT}" ] && [ "$(id -u)" -ne 0 ]; then
  echo "Installation réelle : exécution en root requise (ou définir MLC_ROOT)." >&2
  exit 6
fi

echo "install -m 0644 ${HELPER_SOURCE} ${HELPER_TARGET}"
echo "install -m 0644 ${PARSER_SOURCE} ${PARSER_TARGET}"
echo "install -m 0440 ${RULE_SOURCE} ${RULE_TARGET}"

if [ "${APPLY}" -eq 0 ]; then
  echo "PLAN SEUL — relancer avec --apply pour installer." >&2
  exit 0
fi

install -d -m 0755 "$(dirname "${HELPER_TARGET}")" "$(dirname "${PARSER_TARGET}")" "$(dirname "${RULE_TARGET}")"
install -m 0644 "${HELPER_SOURCE}" "${HELPER_TARGET}"
install -m 0644 "${PARSER_SOURCE}" "${PARSER_TARGET}"
chown root:root "${HELPER_TARGET}" "${PARSER_TARGET}" 2>/dev/null || true

# La règle sudoers n'est publiée qu'après validation sur une COPIE TEMPORAIRE :
# un fichier invalide dans /etc/sudoers.d peut verrouiller sudo pour tout le
# système, donc jamais de copie directe vers la destination.
STAGING_RULE="$(mktemp "${TMPDIR:-/tmp}/mlc-agent-sudoers.XXXXXX")"
trap 'rm -f "${STAGING_RULE}"' EXIT
install -m 0440 "${RULE_SOURCE}" "${STAGING_RULE}"

if ! "${MLC_VISUDO}" -c -f "${STAGING_RULE}" >/dev/null 2>&1; then
  echo "visudo refuse la règle : rien n'a été publié dans ${MLC_SUDOERS_D}." >&2
  exit 4
fi

install -m 0440 "${STAGING_RULE}" "${RULE_TARGET}"
chown root:root "${RULE_TARGET}" 2>/dev/null || true

echo "INSTALLED helper=${HELPER_TARGET} parser=${PARSER_TARGET} rule=${RULE_TARGET}"
