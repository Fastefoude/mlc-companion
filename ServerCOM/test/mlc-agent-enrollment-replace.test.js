"use strict";

// Remplacement d'invitation d'enrôlement : confirmation explicite obligatoire.
//
// Contrat couvert (demande administrateur 2026-12-08) :
//  - invitation ou identité existante SANS confirmation → refus inchangé, rien ne change ;
//  - confirmation explicite → ancien état détruit (bootstrap + identité), nouvelle
//    invitation installée, agent activé, remplacement journalisé ;
//  - échec à mi-chemin → rollback vers l'ancien état, jamais d'agent à moitié enrôlé ;
//  - la route POST /bootstrap transmet le drapeau `confirm` et journalise.
//
// Doubles uniquement : aucun service réel, aucun sudo, aucun réseau, aucun socket.

const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const test = require("node:test");

const {
  createMlcAgentManagerLoopbackApp,
  isAllowedBootstrap,
} = require("../tools/mlc-agent-manager/app");
const { createMlcAgentConfigPrivilegedHelper } = require("../tools/mlc-agent-manager/privileged-helper");

const CA = ["-----BEGIN CERTIFICATE-----", "MIIBmTCCAU+gAwIBAgIUexemple", "-----END CERTIFICATE-----"].join("\n") + "\n";
const TOKEN = "Zx9".repeat(14) + "A";
const NEW_TOKEN = "Qa7".repeat(14) + "B";
const URL_BASE = "https://mlc-central.exemple.lan:8443";
const NEW_URL_BASE = "https://mlc-central-nouveau.exemple.lan:8443";
const HOST = "mlc-central-nouveau.exemple.lan";
const PORT = 8443;
const BOOTSTRAP = "/var/lib/mlc-agent/bootstrap.json";
const IDENTITY = "/var/lib/mlc-agent/identity";
const STATE_DIR = "/var/lib/mlc-agent";

function encodeLocal({ centralBaseUrl = NEW_URL_BASE, token = NEW_TOKEN, caCertificatePem = CA } = {}) {
  const payload = JSON.stringify({ v: 1, u: centralBaseUrl, t: token, c: caCertificatePem });
  return `mlc1.${Buffer.from(payload, "utf8").toString("base64url")}`;
}

/**
 * Double de filesystem avec un vrai arbre minimal : répertoire d'état, fichier
 * bootstrap et répertoire d'identité contenant certificat + clé privée.
 * `failOn` injecte un échec à l'étape nommée pour prouver le rollback.
 */
function fakeFilesystem({ bootstrapPresent = false, identityPresent = false, failOn = null } = {}) {
  const files = new Map();
  const dirs = new Set([STATE_DIR]);
  const calls = { chown: [], renamed: [], removed: [] };
  if (bootstrapPresent) files.set(BOOTSTRAP, "ancienne-invitation");
  if (identityPresent) {
    dirs.add(IDENTITY);
    files.set(`${IDENTITY}/device.crt`, "ancien-certificat");
    files.set(`${IDENTITY}/device.key`, "ancienne-cle-privee");
  }
  const move = (from, to) => {
    if (dirs.has(from)) {
      dirs.delete(from);
      dirs.add(to);
      for (const key of [...files.keys()]) {
        if (key.startsWith(`${from}/`)) {
          files.set(`${to}${key.slice(from.length)}`, files.get(key));
          files.delete(key);
        }
      }
      return;
    }
    if (!files.has(from)) throw new Error("absent");
    files.set(to, files.get(from));
    files.delete(from);
  };
  return {
    files,
    dirs,
    calls,
    lstatSync(target) {
      if (dirs.has(target)) return { isDirectory: () => true, isSymbolicLink: () => false };
      throw new Error("absent");
    },
    existsSync(target) {
      return files.has(target) || dirs.has(target);
    },
    writeFileSync(target, content, options) {
      if (failOn === "write") throw new Error("échec injecté (écriture)");
      assert.equal(options.mode, 0o600);
      assert.equal(options.flag, "wx");
      files.set(target, String(content));
    },
    chownSync(target, uid, gid) {
      calls.chown.push([target, uid, gid]);
    },
    renameSync(from, to) {
      if (failOn === "identity-rename" && from === IDENTITY) throw new Error("échec injecté (identité)");
      if (failOn === "bootstrap-install" && from.startsWith(`${BOOTSTRAP}.staging-`)) throw new Error("échec injecté (bootstrap)");
      calls.renamed.push([from, to]);
      move(from, to);
    },
    rmSync(target, options) {
      calls.removed.push([target, options]);
      if (failOn === "cleanup" && target.includes(".backup-")) throw new Error("échec injecté (nettoyage)");
      files.delete(target);
      dirs.delete(target);
      for (const key of [...files.keys()]) if (key.startsWith(`${target}/`)) files.delete(key);
      for (const dir of [...dirs]) if (dir.startsWith(`${target}/`)) dirs.delete(dir);
    },
  };
}

function fakeStore({ enabled = false, baseUrl = "https://mlc-central.invalid", failUpdate = false } = {}) {
  const state = { enabled, baseUrl, revision: "a".repeat(64) };
  return {
    state,
    readProjection() {
      return { schemaVersion: 1, revision: state.revision, configuration: { enabled: state.enabled, central: { baseUrl: state.baseUrl }, device: null } };
    },
    updateConfiguration(mutation) {
      if (failUpdate) throw Object.assign(new Error("échec injecté (configuration)"), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });
      assert.equal(mutation.expectedRevision, state.revision);
      state.enabled = mutation.configuration.enabled;
      state.baseUrl = mutation.configuration.central.baseUrl;
      return { schemaVersion: 1, revision: "b".repeat(64), configuration: { enabled: state.enabled, central: { baseUrl: state.baseUrl }, device: null } };
    },
  };
}

function helperWith({ filesystem, store, failUpdate = false }) {
  const effectiveStore = store || fakeStore({ failUpdate });
  return {
    store: effectiveStore,
    helper: createMlcAgentConfigPrivilegedHelper({
      createStore: () => effectiveStore,
      filesystem,
      resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
      resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
    }),
  };
}

test("invitation existante sans confirmation → refus inchangé et aucun fichier touché", () => {
  const filesystem = fakeFilesystem({ bootstrapPresent: true });
  const { helper } = helperWith({ filesystem });

  const result = helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal() },
  });

  assert.deepEqual(result, { ok: false, error: { code: "MLC_AGENT_BOOTSTRAP_PRESENT" } });
  assert.equal(filesystem.files.get(BOOTSTRAP), "ancienne-invitation");
  assert.deepEqual(filesystem.calls.renamed, []);
  assert.deepEqual(filesystem.calls.removed, []);
});

test("identité existante sans confirmation → refus ALREADY_ENROLLED et identité intacte", () => {
  const filesystem = fakeFilesystem({ identityPresent: true });
  const { helper } = helperWith({ filesystem });

  const result = helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal() },
  });

  assert.deepEqual(result, { ok: false, error: { code: "MLC_AGENT_ALREADY_ENROLLED" } });
  assert.equal(filesystem.files.get(`${IDENTITY}/device.key`), "ancienne-cle-privee");
  assert.deepEqual(filesystem.calls.renamed, []);
});

test("confirmation + invitation existante → ancienne supprimée, nouvelle installée, activation", () => {
  const filesystem = fakeFilesystem({ bootstrapPresent: true });
  const { helper, store } = helperWith({ filesystem });

  const result = helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal(), confirm: true },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.replaced, ["bootstrap"]);
  assert.equal(result.projection.configuration.enabled, true);
  assert.equal(result.projection.configuration.central.baseUrl, NEW_URL_BASE);
  assert.equal(store.state.baseUrl, NEW_URL_BASE);

  const written = JSON.parse(filesystem.files.get(BOOTSTRAP));
  assert.equal(written.token, NEW_TOKEN);
  assert.equal(written.central.baseUrl, NEW_URL_BASE);
  assert.equal(JSON.stringify(result).includes(NEW_TOKEN), false, "le jeton ne doit jamais sortir du helper");

  // Aucune sauvegarde de l'ancienne invitation ne subsiste après succès.
  assert.deepEqual([...filesystem.files.keys()].filter((key) => key.includes(".backup-")), []);
});

test("confirmation + identité existante → certificats/clés détruits et nouvelle invitation installée", () => {
  const filesystem = fakeFilesystem({ identityPresent: true, bootstrapPresent: true });
  const { helper } = helperWith({ filesystem });

  const result = helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal(), confirm: true },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.replaced, ["identity", "bootstrap"]);
  assert.equal(filesystem.existsSync(IDENTITY), false);
  assert.equal(filesystem.existsSync(`${IDENTITY}/device.key`), false);
  assert.deepEqual([...filesystem.files.keys()].filter((key) => key.includes(".backup-")), []);
  assert.equal(JSON.parse(filesystem.files.get(BOOTSTRAP)).token, NEW_TOKEN);
});

test("échec pendant la destruction → rollback complet vers l'ancien état", () => {
  const filesystem = fakeFilesystem({ identityPresent: true, bootstrapPresent: true, failOn: "identity-rename" });
  const { helper, store } = helperWith({ filesystem });
  const originalConfig = JSON.stringify(store.readProjection());

  assert.throws(() => helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal(), confirm: true },
  }), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });

  assert.equal(filesystem.files.get(BOOTSTRAP), "ancienne-invitation");
  assert.equal(filesystem.files.get(`${IDENTITY}/device.key`), "ancienne-cle-privee");
  assert.equal(filesystem.existsSync(IDENTITY), true);
  assert.equal(JSON.stringify(store.readProjection()), originalConfig);
});

test("échec après destruction mais avant publication → identité et invitation restaurées", () => {
  const filesystem = fakeFilesystem({ identityPresent: true, bootstrapPresent: true });
  const { helper, store } = helperWith({ filesystem, failUpdate: true });
  const originalConfig = JSON.stringify(store.readProjection());

  assert.throws(() => helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal(), confirm: true },
  }), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });

  assert.equal(filesystem.existsSync(BOOTSTRAP), true);
  assert.equal(filesystem.files.get(BOOTSTRAP), "ancienne-invitation");
  assert.equal(filesystem.existsSync(IDENTITY), true);
  assert.equal(filesystem.files.get(`${IDENTITY}/device.key`), "ancienne-cle-privee");
  assert.equal(JSON.stringify(store.readProjection()), originalConfig);
  assert.deepEqual([...filesystem.files.keys()].filter((key) => key.includes(".staging-")), []);
});

test("échec du nettoyage des sauvegardes → état actif cohérent (nouvelle invitation, agent activé)", () => {
  const filesystem = fakeFilesystem({ identityPresent: true, bootstrapPresent: true, failOn: "cleanup" });
  const { helper } = helperWith({ filesystem });

  const result = helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal(), confirm: true },
  });

  assert.equal(result.ok, true);
  assert.equal(result.projection.configuration.enabled, true);
  assert.equal(JSON.parse(filesystem.files.get(BOOTSTRAP)).token, NEW_TOKEN);
});

test("la mutation d'enrôlement admet le drapeau confirmé mais rien d'autre", () => {
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", confirm: true }), true);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", confirm: false }), true);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", confirm: "oui" }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", force: true }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", extra: 1 }), false);
});

function request(server, options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, ...options }, (res) => {
      let payload = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { payload += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body: payload }));
    });
    req.once("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const projection = {
  schemaVersion: 1,
  revision: "b".repeat(64),
  configuration: { enabled: true, central: { baseUrl: NEW_URL_BASE }, device: null },
};

function bootstrapServer(t, { received, audit, withReplacement = true }) {
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => projection },
    bootstrapInstaller: {
      async installBootstrap(payload) {
        received.push(payload);
        if (payload.confirm !== true) {
          throw Object.assign(new Error("MLC_AGENT_BOOTSTRAP_PRESENT"), { code: "MLC_AGENT_BOOTSTRAP_PRESENT" });
        }
        return withReplacement ? { projection, replaced: ["bootstrap"] } : projection;
      },
    },
    getActor: () => "operateur",
    audit: { record: async (event) => { audit.push(event); } },
  }));
  server.listen(0, "127.0.0.1");
  return once(server, "listening").then(() => {
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return server;
  });
}

test("POST /bootstrap sans confirm → 409 journalisé, aucune destruction", async (t) => {
  const received = [];
  const audit = [];
  const server = await bootstrapServer(t, { received, audit });

  const response = await request(server, { method: "POST", path: "/bootstrap", headers: { "content-type": "application/json" } },
    JSON.stringify({ host: HOST, port: PORT, code: encodeLocal() }));

  assert.equal(response.status, 409);
  assert.match(response.body, /MLC_AGENT_BOOTSTRAP_PRESENT/);
  assert.deepEqual(received, [{ host: HOST, port: PORT, code: encodeLocal(), confirm: false }]);
  assert.deepEqual(audit, [{ event: "mlc_agent.enrollment.bootstrap_refused", actor: "operateur", reason: "MLC_AGENT_BOOTSTRAP_PRESENT", result: "refused" }]);
});

test("POST /bootstrap confirmé → 201 et audit du remplacement (sans jeton)", async (t) => {
  const received = [];
  const audit = [];
  const server = await bootstrapServer(t, { received, audit });
  const code = encodeLocal();

  const response = await request(server, { method: "POST", path: "/bootstrap", headers: { "content-type": "application/json" } },
    JSON.stringify({ host: HOST, port: PORT, code, confirm: true }));

  assert.equal(response.status, 201);
  assert.equal(response.body.includes(NEW_TOKEN), false, "le jeton ne doit jamais revenir au navigateur");
  assert.deepEqual(received, [{ host: HOST, port: PORT, code, confirm: true }]);
  assert.deepEqual(audit, [{
    event: "mlc_agent.enrollment.bootstrap_replaced",
    actor: "operateur",
    revision: "b".repeat(64),
    replaced: ["bootstrap"],
    fields: ["central.baseUrl", "enabled"],
    result: "success",
  }]);
});

test("POST /bootstrap confirmé sans remplacement → audit d'installation standard", async (t) => {
  const received = [];
  const audit = [];
  const server = await bootstrapServer(t, { received, audit, withReplacement: false });

  const response = await request(server, { method: "POST", path: "/bootstrap", headers: { "content-type": "application/json" } },
    JSON.stringify({ host: HOST, port: PORT, code: encodeLocal(), confirm: true }));

  assert.equal(response.status, 201);
  assert.deepEqual(audit, [{
    event: "mlc_agent.enrollment.bootstrap_installed",
    actor: "operateur",
    revision: "b".repeat(64),
    fields: ["central.baseUrl", "enabled"],
    result: "success",
  }]);
});
