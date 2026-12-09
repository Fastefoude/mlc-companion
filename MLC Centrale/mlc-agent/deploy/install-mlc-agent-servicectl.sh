#!/usr/bin/env bash
# install-mlc-agent-servicectl.sh — installe la capacité de contrôle du service.
#
# Par défaut : PLAN SEUL (aucune écriture). L'installation réelle exige --apply.
# Ne touche jamais à /etc/sudoers.d/mlc-agent (règle precheck) : capacité distincte.
#
# Usage : install-mlc-agent-servicectl.sh [--apply]
#
# Codes de sortie : 0 succès, 2 usage, 3 compte absent, 4 visudo refuse,
#                   5 source manquante, 6 privilèges insuffisants.

set -euo pipefail

MLC_ROOT="${MLC_ROOT:-}"
MLC_SBIN="${MLC_SBIN:-/usr/local/sbin}"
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

HELPER_SOURCE="${MLC_SOURCE_DIR}/helper/mlc-agent-servicectl.mjs"
RULE_SOURCE="${MLC_SOURCE_DIR}/deploy/sudoers/mlc-agent-servicectl.conf"

HELPER_TARGET="${MLC_ROOT}${MLC_SBIN}/mlc-agent-servicectl.mjs"
RULE_TARGET="${MLC_ROOT}${MLC_SUDOERS_D}/mlc-agent-servicectl"

missing=0
for source in "${HELPER_SOURCE}" "${RULE_SOURCE}"; do
  if [ ! -f "${source}" ]; then
    echo "Source manquante : ${source}" >&2
    missing=1
  fi
done
if [ "${missing}" -ne 0 ]; then
  exit 5
fi

# La règle ne doit jamais autoriser l'outil de contrôle d'unités : le helper seul
# décide. Contrôle limité aux lignes de commande, pas aux commentaires.
if grep -E '^[[:space:]]*mlc-agent[[:space:]]+ALL=' "${RULE_SOURCE}" | grep -q 'systemctl'; then
  echo "Règle refusée : une ligne de commande autorise le contrôle d'unités directement." >&2
  exit 5
fi

if ! "${MLC_GETENT}" passwd "${MLC_USER}" >/dev/null 2>&1; then
  echo "Compte de service introuvable : ${MLC_USER}" >&2
  exit 3
fi

if [ "${APPLY}" -eq 1 ] && [ -z "${MLC_ROOT}" ] && [ "$(id -u)" -ne 0 ]; then
  echo "Installation réelle : exécution en root requise (ou définir MLC_ROOT)." >&2
  exit 6
fi

echo "install -m 0644 ${HELPER_SOURCE} ${HELPER_TARGET}"
echo "install -m 0440 ${RULE_SOURCE} ${RULE_TARGET}"

if [ "${APPLY}" -eq 0 ]; then
  echo "PLAN SEUL — relancer avec --apply pour installer." >&2
  exit 0
fi

install -d -m 0755 "$(dirname "${HELPER_TARGET}")" "$(dirname "${RULE_TARGET}")"

# La règle est validée AVANT publication : si visudo refuse, ni le helper ni la
# règle ne sont installés, et /etc/sudoers.d/mlc-agent reste intact.
STAGING_RULE="$(mktemp "${TMPDIR:-/tmp}/mlc-agent-servicectl.XXXXXX")"
trap 'rm -f "${STAGING_RULE}"' EXIT
install -m 0440 "${RULE_SOURCE}" "${STAGING_RULE}"

if ! "${MLC_VISUDO}" -c -f "${STAGING_RULE}" >/dev/null 2>&1; then
  echo "visudo refuse la règle : rien n'a été publié dans ${MLC_SUDOERS_D}." >&2
  exit 4
fi

install -m 0644 "${HELPER_SOURCE}" "${HELPER_TARGET}"
install -m 0440 "${STAGING_RULE}" "${RULE_TARGET}"
chown root:root "${HELPER_TARGET}" "${RULE_TARGET}" 2>/dev/null || true

echo "INSTALLED helper=${HELPER_TARGET} rule=${RULE_TARGET}"
