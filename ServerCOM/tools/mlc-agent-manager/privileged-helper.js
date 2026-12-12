"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, randomBytes, timingSafeEqual } = require("node:crypto");
const { createMlcAgentConfigProjectionStore, normalizeMutation } = require("./config-projection-store");
const { toBootstrapDocument } = require("./enrollment-code");
const { composeRebootBaseUrl, determineSourceAddress: defaultDetermineSourceAddress } = require("./source-address");

const READ_ACTION = "read-projection";
const UPDATE_ACTION = "update-configuration";
const INSTALL_BOOTSTRAP_ACTION = "install-bootstrap";
const VERIFY_REBOOT_TOKEN_ACTION = "verify-reboot-token";
const VERIFY_REALTIME_VARIABLES_TOKEN_ACTION = "verify-realtime-variables-token";
const CONFIG_PATH = "/etc/mlc-agent/agent.json";
const STATE_DIRECTORY = "/var/lib/mlc-agent";
const BOOTSTRAP_PATH = `${STATE_DIRECTORY}/bootstrap.json`;
const IDENTITY_DIRECTORY = `${STATE_DIRECTORY}/identity`;
const BOOTSTRAP_MODE = 0o600;
const REBOOT_TOKEN_DIRECTORY = "/etc/servercom";
const REBOOT_TOKEN_PATH = `${REBOOT_TOKEN_DIRECTORY}/reboot-token`;
const REBOOT_TOKEN_MODE = 0o600;
const REALTIME_VARIABLES_TOKEN_PATH = "/etc/mlc-agent/realtime-variables-token";
const REBOOT_TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const REBOOT_URL_PATTERN = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/;

function rebootTokenUnavailable() {
  const error = new Error("MLC_REBOOT_TOKEN_UNAVAILABLE");
  error.code = "MLC_REBOOT_TOKEN_UNAVAILABLE";
  return error;
}

/**
 * Origine du point d'entrée reboot exposé par ServerCOM sur le LAN. Seule une
 * URL `http://<ipv4>:<port>` littérale est acceptée : aucun nom d'hôte (donc
 * aucune résolution DNS côté Centrale), aucun identifiant, aucun chemin.
 */
function normalizeRebootBaseUrl(value) {
  if (typeof value !== "string") throw unavailable();
  const match = REBOOT_URL_PATTERN.exec(value);
  if (!match) throw unavailable();
  for (const part of match.slice(1, 5)) {
    const octet = Number(part);
    if (octet < 0 || octet > 255 || String(octet) !== part) throw unavailable();
  }
  const port = Number(match[5]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw unavailable();
  return value;
}

  /**
   * Écrit le jeton reboot (32 octets aléatoires, 64 hex) dans
   * `/etc/servercom/reboot-token` en `0600` `root:servercom`, par staging puis
   * `rename` atomique. Crée le répertoire `/etc/servercom` s'il manque
   * (installations antérieures au canal reboot — terrain 2026-12-09 : sans
   * création, `writeFileSync` jette ENOENT et l'invitation entière est refusée
   * avec un code générique opaque).
   * Le jeton n'est jamais journalisé ni renvoyé à l'API : la seule copie
   * lisible est le bootstrap de l'agent (0600 mlc-agent), qui le remonte à
   * Centrale au moment de l'enrôlement.
   */
  function writeRebootToken({ filesystem, resolveServercomGid, token }) {
    let gid;
    try {
      gid = resolveServercomGid();
    } catch {
      throw rebootTokenUnavailable();
    }
    try {
      filesystem.mkdirSync(REBOOT_TOKEN_DIRECTORY, { recursive: true, mode: 0o750 });
    } catch {
      throw rebootTokenUnavailable();
    }
  const stagingPath = `${REBOOT_TOKEN_PATH}.staging-${randomUUID()}`;
  try {
    filesystem.writeFileSync(stagingPath, `${token}\n`, {
      encoding: "utf8",
      mode: REBOOT_TOKEN_MODE,
      flag: "wx",
    });
    filesystem.chownSync(stagingPath, 0, gid);
    filesystem.chmodSync(stagingPath, REBOOT_TOKEN_MODE);
    filesystem.renameSync(stagingPath, REBOOT_TOKEN_PATH);
  } catch {
    try {
      filesystem.rmSync(stagingPath, { force: true });
    } catch {
      // Le refus expurgé prévaut.
    }
    throw rebootTokenUnavailable();
  }
}

/**
 * Compare le jeton présenté au jeton stocké, en temps constant. Le fichier est
 * 0600 root:servercom : seul le helper (root, déjà admis par sudoers) le lit.
 */
function verifyRebootToken({ token, filesystem = fs, rebootTokenPath = REBOOT_TOKEN_PATH } = {}) {
  if (typeof token !== "string" || !REBOOT_TOKEN_PATTERN.test(token)) return { ok: true, accepted: false };
  let stored;
  try {
    stored = filesystem.readFileSync(rebootTokenPath, "utf8").trim();
  } catch {
    throw rebootTokenUnavailable();
  }
  if (!REBOOT_TOKEN_PATTERN.test(stored)) throw rebootTokenUnavailable();
  const presented = Buffer.from(token, "utf8");
  const expected = Buffer.from(stored, "utf8");
  if (presented.length !== expected.length) return { ok: true, accepted: false };
  return { ok: true, accepted: timingSafeEqual(presented, expected) };
}

function verifyRealtimeVariablesToken({ token, filesystem = fs, realtimeVariablesTokenPath = REALTIME_VARIABLES_TOKEN_PATH } = {}) {
  return verifyRebootToken({ token, filesystem, rebootTokenPath: realtimeVariablesTokenPath });
}

function unavailable() {
  const error = new Error("MLC_AGENT_CONFIG_UNAVAILABLE");
  error.code = "MLC_AGENT_CONFIG_UNAVAILABLE";
  return error;
}

function bootstrapPresent() {
  const error = new Error("MLC_AGENT_BOOTSTRAP_PRESENT");
  error.code = "MLC_AGENT_BOOTSTRAP_PRESENT";
  return error;
}

function alreadyEnrolled() {
  const error = new Error("MLC_AGENT_ALREADY_ENROLLED");
  error.code = "MLC_AGENT_ALREADY_ENROLLED";
  return error;
}

function urlMismatch() {
  const error = new Error("MLC_AGENT_ENROLLMENT_URL_MISMATCH");
  error.code = "MLC_AGENT_ENROLLMENT_URL_MISMATCH";
  return error;
}

function invalidHost() {
  const error = new Error("MLC_AGENT_ENROLLMENT_HOST_INVALID");
  error.code = "MLC_AGENT_ENROLLMENT_HOST_INVALID";
  return error;
}

function isIpv4(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return false;
  return match.slice(1).every((part) => Number(part) >= 0 && Number(part) <= 255 && String(Number(part)) === part);
}

/**
 * Origine HTTPS construite depuis l'IP et le port saisis par l'opérateur.
 * L'agent n'accepte qu'une origine `https:` : on la compose ici, jamais dans
 * le navigateur, et jamais depuis l'en-tête `Host`.
 */
function resolveCentralOrigin(host, port) {
  if (typeof host !== "string" || host.length === 0 || host.length > 253) throw invalidHost();
  if (!isIpv4(host) && !/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(host)) throw invalidHost();
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) throw invalidHost();
  return `https://${host}:${portNumber}`;
}

function readId(flag, user = "mlc-agent") {
  const output = execFileSync("/usr/bin/id", [flag, user], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (!/^[0-9]+$/.test(output)) throw unavailable();
  return Number(output);
}

function resolveExpectedOwner() {
  try {
    return { uid: 0, gid: readId("-g") };
  } catch {
    throw unavailable();
  }
}

function resolveMlcAgentIds() {
  try {
    return { uid: readId("-u"), gid: readId("-g") };
  } catch {
    throw unavailable();
  }
}

function resolveServercomGid() {
  try {
    return readId("-g", "servercom");
  } catch {
    throw rebootTokenUnavailable();
  }
}

/**
 * Remet en place les sauvegardes après un échec, en ordre inverse des
 * déplacements. Best-effort : si une restauration échoue, l'appelant renvoie
 * tout de même le refus expurgé (aucun détail filesystem ne sort).
 */
function restoreReplacements(filesystem, replacements) {
  for (const item of [...replacements].reverse()) {
    try {
      filesystem.renameSync(item.backupPath, item.originalPath);
    } catch {
      // La restauration est best-effort ; l'état actif reste celui d'avant l'échec.
    }
  }
}

/**
 * Origine reboot effective écrite dans le bootstrap : IP source de la route
 * vers l'hôte de la Centrale + port ServerCOM porté par l'URL fournie à
 * l'installation (repli : cette URL, jamais une IP inventée).
 */
function resolveRebootBaseUrl({ rebootUrl, centralHost, determineSource }) {
  const provided = normalizeRebootBaseUrl(rebootUrl);
  let computed;
  try {
    computed = composeRebootBaseUrl({ rebootUrl: provided, centralHost, determineSource });
  } catch {
    return provided;
  }
  return normalizeRebootBaseUrl(computed);
}

/**
 * Dépose l'invitation d'enrôlement et active l'agent.
 *
 * 1. décode le code (jeton + URL + CA) et refuse toute divergence avec l'URL
 *    saisie par l'opérateur — un code d'un autre Central ne doit jamais être pris ;
 * 2. si une invitation ou une identité existe déjà, REFUSE tant que
 *    `confirm !== true` : aucun écrasement silencieux n'est possible ;
 * 3. avec confirmation explicite, déplace l'ancien état (bootstrap.json et
 *    répertoire d'identité — certificats/clés) vers des sauvegardes, installe
 *    la nouvelle invitation, puis supprime les sauvegardes ;
 * 4. écrit `/var/lib/mlc-agent/bootstrap.json` en `0600` `mlc-agent:mlc-agent`
 *    par staging puis `rename` atomique ;
 * 5. publie `enabled:true` et l'URL retenue dans `agent.json`, sans quoi le
 *    runtime resterait `disabled` et n'enrôlerait jamais.
 *
 * L'origine reboot (`reboot.baseUrl`) n'est pas l'URL du formulaire : elle est
 * recomposée ici avec l'IP source de la route vers l'hôte de la Centrale, pour
 * que la Centrale joigne le bon port ServerCOM (Pi multi-interfaces).
 *
 * Tout échec entre 3 et 5 restaure l'ancien état : jamais d'agent à moitié
 * enrôlé. Aucune valeur secrète n'est renvoyée : seulement la projection
 * publique et la liste des éléments remplacés.
 */
function installBootstrap({
  host,
  port,
  code,
  confirm = false,
  rebootUrl = null,
  filesystem,
  resolveIds,
  resolveServercomGid: resolveServercomGroupId = resolveServercomGid,
  determineSourceAddress: resolveSource = defaultDetermineSourceAddress,
  store,
  bootstrapPath = BOOTSTRAP_PATH,
  identityDirectory = IDENTITY_DIRECTORY,
} = {}) {
  // Le code fournit l'invitation et l'ancre de confiance ; l'adresse est
  // saisie par l'opérateur sous forme d'IP + port et composée ici en HTTPS.
  const parsed = toBootstrapDocument(code);
  const centralUrl = resolveCentralOrigin(host, port);
  // Jeton reboot : secret ServerCOM↔Centrale, généré ici (root), stocké en
  // 0600 root:servercom, et remonté à Centrale une seule fois via le
  // bootstrap d'enrôlement de l'agent. Absent si aucune URL reboot n'est
  // fournie (installation sans redémarrage distant).
  const reboot = rebootUrl === null
    ? null
    : Object.freeze({
      baseUrl: resolveRebootBaseUrl({ rebootUrl, centralHost: host, determineSource: resolveSource }),
      token: randomBytes(32).toString("hex"),
    });
  const document = Object.freeze({
    formatVersion: 1,
    token: parsed.token,
    central: Object.freeze({ baseUrl: centralUrl }),
    enrollmentCa: parsed.enrollmentCa,
    ...(reboot ? { reboot } : {}),
  });
  const directory = path.posix.dirname(bootstrapPath);
  const stagingPath = `${bootstrapPath}.staging-${randomUUID()}`;

  let directoryStats;
  try {
    directoryStats = filesystem.lstatSync(directory);
  } catch {
    throw unavailable();
  }
  if (!directoryStats.isDirectory() || directoryStats.isSymbolicLink()) throw unavailable();

  const hasIdentity = filesystem.existsSync(identityDirectory);
  const hasBootstrap = filesystem.existsSync(bootstrapPath);

  // Sans confirmation explicite, un enrôlement effectué ou une invitation déjà
  // déposée ne sont jamais écrasés : refus inchangés.
  if ((hasIdentity || hasBootstrap) && confirm !== true) {
    if (hasIdentity) throw alreadyEnrolled();
    throw bootstrapPresent();
  }

  const current = store.readProjection();
  const replaced = [];
  const replacements = [];
  const backupSuffix = `.backup-${randomUUID()}`;

  // Jeton reboot : écrit avant toute mutation d'état ; un échec ici refuse
  // l'installation sans toucher l'invitation ni l'identité existantes.
  if (reboot) {
    writeRebootToken({ filesystem, resolveServercomGid: resolveServercomGroupId, token: reboot.token });
  }

  // 1. Mise en quarantaine atomique de l'ancien état (renommages réversibles).
  try {
    if (hasIdentity) {
      const backupPath = `${identityDirectory}${backupSuffix}`;
      filesystem.renameSync(identityDirectory, backupPath);
      replacements.push({ kind: "identity", originalPath: identityDirectory, backupPath });
      replaced.push("identity");
    }
    if (hasBootstrap) {
      const backupPath = `${bootstrapPath}${backupSuffix}`;
      filesystem.renameSync(bootstrapPath, backupPath);
      replacements.push({ kind: "bootstrap", originalPath: bootstrapPath, backupPath });
      replaced.push("bootstrap");
    }
  } catch {
    restoreReplacements(filesystem, replacements);
    throw unavailable();
  }

  // 2. Nouvelle invitation puis publication de la configuration.
  try {
    const ids = resolveIds();
    filesystem.writeFileSync(stagingPath, `${JSON.stringify(document)}\n`, {
      encoding: "utf8",
      mode: BOOTSTRAP_MODE,
      flag: "wx",
    });
    filesystem.chownSync(stagingPath, ids.uid, ids.gid);
    filesystem.renameSync(stagingPath, bootstrapPath);
  } catch {
    try {
      filesystem.rmSync(stagingPath, { force: true });
    } catch {
      // Le refus expurgé prévaut.
    }
    restoreReplacements(filesystem, replacements);
    throw unavailable();
  }

  let projection;
  try {
    projection = store.updateConfiguration({
      expectedRevision: current.revision,
      configuration: { enabled: true, central: { baseUrl: document.central.baseUrl } },
    });
  } catch (error) {
    // Rollback : retirer la nouvelle invitation et restaurer l'ancien état.
    try {
      filesystem.rmSync(bootstrapPath, { force: true });
    } catch {
      // Le refus expurgé prévaut.
    }
    restoreReplacements(filesystem, replacements);
    throw error;
  }

  // 3. Destruction définitive des sauvegardes. Un échec de nettoyage ne remet
  //    pas en cause l'état actif, qui est déjà cohérent et enrôlable.
  for (const item of replacements) {
    try {
      filesystem.rmSync(item.backupPath, { recursive: true, force: true });
    } catch {
      // Sauvegarde orpheline : l'agent reste dans un état cohérent.
    }
  }

  return { ok: true, projection, replaced };
}

function createMlcAgentConfigPrivilegedHelper({
  resolveExpectedOwner: resolveOwner = resolveExpectedOwner,
  resolveMlcAgentIds: resolveIds = resolveMlcAgentIds,
  resolveServercomGid: resolveServercomGroupId = resolveServercomGid,
  createStore = createMlcAgentConfigProjectionStore,
  filesystem = fs,
  rebootTokenPath = REBOOT_TOKEN_PATH,
  determineSourceAddress: resolveSource = defaultDetermineSourceAddress,
} = {}) {
  return {
    execute({ action, payload }) {
      try {
        if (action === READ_ACTION) {
          if (payload === null || typeof payload !== "object" || Array.isArray(payload)
            || Object.keys(payload).length !== 0) throw unavailable();
          const store = createStore({ configPath: CONFIG_PATH, expectedOwner: resolveOwner() });
          return { ok: true, projection: store.readProjection() };
        }
        if (action === UPDATE_ACTION) {
          const mutation = normalizeMutation(payload);
          const store = createStore({ configPath: CONFIG_PATH, expectedOwner: resolveOwner() });
          return { ok: true, projection: store.updateConfiguration(mutation) };
        }
        if (action === INSTALL_BOOTSTRAP_ACTION) {
          const payloadKeys = payload !== null && typeof payload === "object" && !Array.isArray(payload)
            ? Object.keys(payload).sort().join(",")
            : "";
          const withConfirm = payloadKeys === "code,confirm,host,port" || payloadKeys === "code,confirm,host,port,rebooturl";
          const baseKeys = withConfirm ? "code,confirm,host,port" : "code,host,port";
          const allowedKeys = new Set([baseKeys, "code,host,port,rebooturl", "code,confirm,host,port,rebooturl"]);
          if (!allowedKeys.has(payloadKeys)
            || typeof payload.code !== "string"
            || typeof payload.host !== "string"
            || typeof payload.port !== "number"
            || (withConfirm && typeof payload.confirm !== "boolean")
            || (Object.prototype.hasOwnProperty.call(payload, "rebooturl") && typeof payload.rebooturl !== "string")) throw unavailable();
          const store = createStore({ configPath: CONFIG_PATH, expectedOwner: resolveOwner() });
          return installBootstrap({
            host: payload.host,
            port: payload.port,
            code: payload.code,
            confirm: payload.confirm === true,
            rebootUrl: Object.prototype.hasOwnProperty.call(payload, "rebooturl") ? payload.rebooturl : null,
            filesystem,
            resolveIds,
            resolveServercomGid: resolveServercomGroupId,
            determineSourceAddress: resolveSource,
            store,
          });
        }
        if (action === VERIFY_REALTIME_VARIABLES_TOKEN_ACTION) {
          if (payload === null || typeof payload !== "object" || Array.isArray(payload)
            || Object.keys(payload).join(",") !== "token" || typeof payload.token !== "string") throw unavailable();
          return verifyRealtimeVariablesToken({ token: payload.token, filesystem });
        }
        if (action === VERIFY_REBOOT_TOKEN_ACTION) {
          if (payload === null || typeof payload !== "object" || Array.isArray(payload)
            || Object.keys(payload).join(",") !== "token" || typeof payload.token !== "string") throw unavailable();
          return verifyRebootToken({ token: payload.token, filesystem, rebootTokenPath });
        }
        throw unavailable();
      } catch (error) {
        if (error?.code === "MLC_REBOOT_TOKEN_UNAVAILABLE") {
          return { ok: false, error: { code: "MLC_REBOOT_TOKEN_UNAVAILABLE" } };
        }
        if (error?.code === "MLC_AGENT_CONFIG_CONFLICT"
          && typeof error.currentRevision === "string"
          && /^[a-f0-9]{64}$/.test(error.currentRevision)) {
          return { ok: false, error: { code: "MLC_AGENT_CONFIG_CONFLICT", currentRevision: error.currentRevision } };
        }
        if (error?.code === "MLC_AGENT_BOOTSTRAP_PRESENT"
          || error?.code === "MLC_AGENT_ALREADY_ENROLLED"
          || error?.code === "MLC_AGENT_ENROLLMENT_HOST_INVALID"
          || error?.code === "MLC_AGENT_ENROLLMENT_CODE_INVALID") {
          return { ok: false, error: { code: error.code } };
        }
        throw unavailable();
      }
    },
  };
}

module.exports = {
  BOOTSTRAP_PATH,
  CONFIG_PATH,
  IDENTITY_DIRECTORY,
  REBOOT_TOKEN_DIRECTORY,
  REBOOT_TOKEN_PATH,
  REALTIME_VARIABLES_TOKEN_PATH,
  VERIFY_REBOOT_TOKEN_ACTION,
  VERIFY_REALTIME_VARIABLES_TOKEN_ACTION,
  createMlcAgentConfigPrivilegedHelper,
  installBootstrap,
  normalizeRebootBaseUrl,
  resolveExpectedOwner,
  verifyRebootToken,
};

