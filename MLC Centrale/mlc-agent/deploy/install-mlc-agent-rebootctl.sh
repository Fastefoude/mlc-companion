#!/usr/bin/env bash
# install-mlc-agent-rebootctl.sh — installe la capacité de redémarrage de l'agent.
#
# Par défaut : PLAN SEUL (aucune écriture). L'installation réelle exige --apply.
# Ne touche jamais aux règles /etc/sudoers.d/mlc-agent (precheck) ni
# /etc/sudoers.d/mlc-agent-servicectl (restart d'unité) : capacité distincte.
#
# La règle publiée ne porte PAS NOEXEC : le helper doit exécuter
# `/usr/bin/systemctl reboot`. La contrainte d'argv est portée par le helper
# (sous-verbe `reboot` unique, argv figé, échéance, ordre atomique).
#
# Usage : install-mlc-agent-rebootctl.sh [--apply]
#
# Codes de sortie : 0 succès, 2 usage, 3 compte absent, 4 visudo refuse,
#                   5 source manquante ou règle non conforme, 6 privilèges insuffisants.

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

HELPER_SOURCE="${MLC_SOURCE_DIR}/helper/mlc-agent-rebootctl.mjs"
RULE_SOURCE="${MLC_SOURCE_DIR}/deploy/sudoers/mlc-agent-rebootctl.conf"

HELPER_TARGET="${MLC_ROOT}${MLC_SBIN}/mlc-agent-rebootctl.mjs"
RULE_TARGET="${MLC_ROOT}${MLC_SUDOERS_D}/mlc-agent-rebootctl"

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

# Préflight générique : aucune ligne de commande de la règle ne doit nommer
# l'outil de contrôle d'unités. L'appel `systemctl reboot` est interne au
# helper ; l'exposer dans sudoers donnerait le droit de piloter n'importe
# quelle unité. Contrôle limité aux lignes `ALL=`, pas aux commentaires.
if grep -E '^[[:space:]]*[A-Za-z0-9_.-]+[[:space:]]+ALL=' "${RULE_SOURCE}" | grep -q 'systemctl'; then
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
echo "état des ordres reboot : /var/lib/mlc-agent/reboot-orders (0700, compte ${MLC_USER})"

if [ "${APPLY}" -eq 0 ]; then
  echo "PLAN SEUL — relancer avec --apply pour installer." >&2
  exit 0
fi

install -d -m 0755 "$(dirname "${HELPER_TARGET}")" "$(dirname "${RULE_TARGET}")"

# La règle est validée AVANT publication : si visudo refuse, ni le helper ni la
# règle ne sont installés, et les autres règles restent intactes.
STAGING_RULE="$(mktemp "${TMPDIR:-/tmp}/mlc-agent-rebootctl.XXXXXX")"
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
