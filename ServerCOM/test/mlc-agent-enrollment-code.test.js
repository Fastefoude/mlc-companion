"use strict";

// Enrôlement : code d'enrôlement → bootstrap.json → agent activé.
//
// Le code est produit par MLC Centrale et collé par l'opérateur dans l'UI
// /mlc-agent/. Ce contrat couvre le décodage côté Pi, l'interopérabilité avec
// l'encodeur du Central, l'écriture atomique du bootstrap et la route HTTP.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");

const {
  createMlcAgentManagerLoopbackApp,
  createMlcAgentConfigProjectionStore,
  isAllowedBootstrap,
} = require("../tools/mlc-agent-manager/app");
const { parseEnrollmentCode, toBootstrapDocument } = require("../tools/mlc-agent-manager/enrollment-code");
const { createMlcAgentConfigPrivilegedHelper } = require("../tools/mlc-agent-manager/privileged-helper");

const CA = ["-----BEGIN CERTIFICATE-----", "MIIBmTCCAU+gAwIBAgIUexemple", "-----END CERTIFICATE-----"].join("\n") + "\n";
const TOKEN = "Zx9".repeat(14) + "A";
const URL_BASE = "https://mlc-central.exemple.lan:8443";
const HOST = "mlc-central.exemple.lan";
const PORT = 8443;

function encodeLocal({ centralBaseUrl = URL_BASE, token = TOKEN, caCertificatePem = CA } = {}) {
  const payload = JSON.stringify({ v: 1, u: centralBaseUrl, t: token, c: caCertificatePem });
  return `mlc1.${Buffer.from(payload, "utf8").toString("base64url")}`;
}

function fakeFilesystem({ identityPresent = false, bootstrapPresent = false } = {}) {
  const files = new Map();
  const calls = { chown: [], renamed: [] };
  if (bootstrapPresent) files.set("/var/lib/mlc-agent/bootstrap.json", "existant");
  return {
    files,
    calls,
    lstatSync(target) {
      if (target === "/var/lib/mlc-agent") {
        return { isDirectory: () => true, isSymbolicLink: () => false };
      }
      throw new Error("absent");
    },
    existsSync(target) {
      if (target === "/var/lib/mlc-agent/identity") return identityPresent;
      return files.has(target);
    },
    writeFileSync(target, content, options) {
      assert.equal(options.mode, 0o600);
      assert.equal(options.flag, "wx");
      files.set(target, String(content));
    },
    chownSync(target, uid, gid) {
      calls.chown.push([target, uid, gid]);
    },
    renameSync(from, to) {
      calls.renamed.push([from, to]);
      files.set(to, files.get(from));
      files.delete(from);
    },
    rmSync(target) {
      files.delete(target);
    },
  };
}

function unifiedFilesystem({ failConfigChown = false } = {}) {
  const configPath = "/etc/mlc-agent/agent.json";
  const stateDirectory = "/var/lib/mlc-agent";
  const files = new Map([[configPath, JSON.stringify({
    formatVersion: 1,
    enabled: false,
    central: { baseUrl: "https://mlc-central.invalid" },
  })]]);
  const metadata = new Map([[configPath, fileMetadata(0o640, 0, 984)]]);
  return {
    files,
    metadata,
    lstatSync(target) {
      if (target === stateDirectory) return { isDirectory: () => true, isSymbolicLink: () => false };
      const value = metadata.get(target);
      if (!value) throw new Error("absent");
      return value;
    },
    existsSync(target) {
      return files.has(target);
    },
    readFileSync(target) {
      if (!files.has(target)) throw new Error("absent");
      return files.get(target);
    },
    writeFileSync(target, content) {
      files.set(target, String(content));
      metadata.set(target, fileMetadata(0o600, 0, 0));
    },
    chmodSync(target, mode) {
      const current = metadata.get(target);
      metadata.set(target, fileMetadata(mode, current.uid, current.gid));
    },
    chownSync(target, uid, gid) {
      if (failConfigChown && target.startsWith(`${configPath}.staging-`)) throw new Error("échec injecté");
      const current = metadata.get(target);
      metadata.set(target, fileMetadata(current.mode & 0o777, uid, gid));
    },
    renameSync(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
      metadata.set(to, metadata.get(from));
      metadata.delete(from);
    },
    rmSync(target) {
      files.delete(target);
      metadata.delete(target);
    },
  };
}

function fileMetadata(mode, uid, gid) {
  return {
    isFile: () => true,
    isSymbolicLink: () => false,
    mode: 0o100000 | mode,
    uid,
    gid,
  };
}

function fakeStore({ enabled = false, baseUrl = "https://mlc-central.invalid" } = {}) {
  const state = { enabled, baseUrl, revision: "a".repeat(64) };
  return {
    state,
    readProjection() {
      return { schemaVersion: 1, revision: state.revision, configuration: { enabled: state.enabled, central: { baseUrl: state.baseUrl }, device: null } };
    },
    updateConfiguration(mutation) {
      assert.equal(mutation.expectedRevision, state.revision);
      state.enabled = mutation.configuration.enabled;
      state.baseUrl = mutation.configuration.central.baseUrl;
      return { schemaVersion: 1, revision: "b".repeat(64), configuration: { enabled: state.enabled, central: { baseUrl: state.baseUrl }, device: null } };
    },
  };
}

test("le code d'enrôlement se décode en document bootstrap exactement conforme à l'agent", () => {
  const parsed = parseEnrollmentCode(encodeLocal());
  assert.deepEqual(parsed, { centralBaseUrl: URL_BASE, token: TOKEN, caCertificatePem: CA });
  assert.deepEqual(toBootstrapDocument(encodeLocal()), {
    formatVersion: 1,
    token: TOKEN,
    central: { baseUrl: URL_BASE },
    enrollmentCa: { certificatePem: CA },
  });
});

test("le décodeur Pi relit un code produit par l'encodeur de MLC Centrale", async (t) => {
  const centralModule = path.resolve(__dirname, "..", "..", "MLC Centrale", "src", "enrollment-code.mjs");
  if (!fs.existsSync(centralModule)) {
    t.skip("MLC Centrale absent (poste de transfert) — interopérabilité non vérifiable ici");
    return;
  }
  const { encodeEnrollmentCode } = await import(`file://${centralModule.split(path.sep).join("/")}`);
  const code = encodeEnrollmentCode({ centralBaseUrl: URL_BASE, token: TOKEN, caCertificatePem: CA });
  assert.deepEqual(toBootstrapDocument(code).central.baseUrl, URL_BASE);
  assert.equal(toBootstrapDocument(code).token, TOKEN);
});

test("le décodeur refuse un code altéré sans jamais exposer le jeton", () => {
  for (const candidate of ["", "mlc1.", "mlc1.pas!base64", encodeLocal().slice(0, -6), null, 42]) {
    assert.throws(() => parseEnrollmentCode(candidate), { code: "MLC_AGENT_ENROLLMENT_CODE_INVALID" });
  }
});

test("le helper écrit le bootstrap en 0600 au nom de mlc-agent et active l'agent", () => {
  const filesystem = fakeFilesystem();
  const store = fakeStore();
  const helper = createMlcAgentConfigPrivilegedHelper({
    createStore: () => store,
    filesystem,
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
  });

  const result = helper.execute({ action: "install-bootstrap", payload: { host: HOST, port: PORT, code: encodeLocal() } });

  assert.equal(result.ok, true);
  assert.equal(result.projection.configuration.enabled, true);
  assert.equal(result.projection.configuration.central.baseUrl, URL_BASE);
  const written = JSON.parse(filesystem.files.get("/var/lib/mlc-agent/bootstrap.json"));
  assert.deepEqual(written, {
    formatVersion: 1,
    token: TOKEN,
    central: { baseUrl: URL_BASE },
    enrollmentCa: { certificatePem: CA },
  });
  assert.equal(filesystem.calls.chown.length, 1);
  const [chownTarget, chownUid, chownGid] = filesystem.calls.chown[0];
  assert.match(chownTarget, /^\/var\/lib\/mlc-agent\/bootstrap\.json\.staging-[0-9a-f-]{36}$/);
  assert.deepEqual([chownUid, chownGid], [997, 984]);
  assert.equal(JSON.stringify(result).includes(TOKEN), false, "le jeton ne doit jamais sortir du helper");
});

test("bootstrap et mises à jour successives conservent le groupe de la configuration", () => {
  const filesystem = unifiedFilesystem();
  const helper = createMlcAgentConfigPrivilegedHelper({
    filesystem,
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
    createStore: ({ configPath, expectedOwner }) => createMlcAgentConfigProjectionStore({
      configPath,
      expectedOwner,
      filesystem,
    }),
  });

  const installed = helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal() },
  });
  assert.equal(installed.ok, true);
  assert.deepEqual(filesystem.metadata.get("/etc/mlc-agent/agent.json").gid, 984);
  assert.equal(filesystem.metadata.get("/etc/mlc-agent/agent.json").mode & 0o777, 0o640);
  assert.deepEqual(filesystem.metadata.get("/var/lib/mlc-agent/bootstrap.json").gid, 984);
  assert.equal(filesystem.metadata.get("/var/lib/mlc-agent/bootstrap.json").mode & 0o777, 0o600);

  const updated = helper.execute({
    action: "update-configuration",
    payload: {
      expectedRevision: installed.projection.revision,
      configuration: { enabled: false, central: { baseUrl: URL_BASE } },
    },
  });
  assert.equal(updated.ok, true);
  const configMetadata = filesystem.metadata.get("/etc/mlc-agent/agent.json");
  assert.deepEqual([configMetadata.uid, configMetadata.gid, configMetadata.mode & 0o777], [0, 984, 0o640]);
});

test("échec de préparation de configuration annule le bootstrap sans publier de groupe erroné", () => {
  const filesystem = unifiedFilesystem({ failConfigChown: true });
  const original = filesystem.files.get("/etc/mlc-agent/agent.json");
  const helper = createMlcAgentConfigPrivilegedHelper({
    filesystem,
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
    createStore: ({ configPath, expectedOwner }) => createMlcAgentConfigProjectionStore({
      configPath,
      expectedOwner,
      filesystem,
    }),
  });

  assert.throws(() => helper.execute({
    action: "install-bootstrap",
    payload: { host: HOST, port: PORT, code: encodeLocal() },
  }), { code: "MLC_AGENT_CONFIG_UNAVAILABLE" });
  assert.equal(filesystem.files.get("/etc/mlc-agent/agent.json"), original);
  assert.equal(filesystem.files.has("/var/lib/mlc-agent/bootstrap.json"), false);
  assert.deepEqual(
    [...filesystem.files.keys()].filter((target) => target.includes(".staging-")),
    [],
  );
});

test("le helper refuse un code d'un autre Central ou une invitation déjà déposée", () => {
  const mismatch = createMlcAgentConfigPrivilegedHelper({
    createStore: () => fakeStore(),
    filesystem: fakeFilesystem(),
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
  });
  assert.deepEqual(
    mismatch.execute({ action: "install-bootstrap", payload: { host: "pas une adresse !", port: PORT, code: encodeLocal() } }),
    { ok: false, error: { code: "MLC_AGENT_ENROLLMENT_HOST_INVALID" } },
  );
  assert.deepEqual(
    mismatch.execute({ action: "install-bootstrap", payload: { host: HOST, port: 70000, code: encodeLocal() } }),
    { ok: false, error: { code: "MLC_AGENT_ENROLLMENT_HOST_INVALID" } },
  );

  const present = createMlcAgentConfigPrivilegedHelper({
    createStore: () => fakeStore(),
    filesystem: fakeFilesystem({ bootstrapPresent: true }),
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
  });
  assert.deepEqual(
    present.execute({ action: "install-bootstrap", payload: { host: HOST, port: PORT, code: encodeLocal() } }),
    { ok: false, error: { code: "MLC_AGENT_BOOTSTRAP_PRESENT" } },
  );

  const enrolled = createMlcAgentConfigPrivilegedHelper({
    createStore: () => fakeStore(),
    filesystem: fakeFilesystem({ identityPresent: true }),
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
  });
  assert.deepEqual(
    enrolled.execute({ action: "install-bootstrap", payload: { host: HOST, port: PORT, code: encodeLocal() } }),
    { ok: false, error: { code: "MLC_AGENT_ALREADY_ENROLLED" } },
  );
});

test("la mutation d'enrôlement admet rebootUrl optionnelle et refuse les clés invalides", () => {
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc" }), true);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", rebootUrl: "http://192.0.2.42:3000" }), true);
  assert.equal(isAllowedBootstrap({ host: "192.168.1.50", port: 8780, code: "mlc1.abc" }), true);
  assert.equal(isAllowedBootstrap({ host: HOST, port: 0, code: "mlc1.abc" }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: 70000, code: "mlc1.abc" }), false);
  assert.equal(isAllowedBootstrap({ host: "", port: PORT, code: "mlc1.abc" }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "" }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", extra: 1 }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", rebootUrl: "" }), false);
  assert.equal(isAllowedBootstrap({ host: HOST, port: PORT, code: "mlc1.abc", rebootUrl: "http://192.0.2.42:3000", extra: 1 }), false);
  assert.equal(isAllowedBootstrap({ url: URL_BASE, code: "mlc1.abc" }), false);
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

test("le bootstrap écrit par le helper est accepté par le chargeur réel de l'agent", async (t) => {
  const agentLoaderPath = path.resolve(__dirname, "..", "mlc-agent", "src", "bootstrap.mjs");
  if (!fs.existsSync(agentLoaderPath)) {
    t.skip("arbre agent vendorisé absent — acceptation par le chargeur non vérifiable ici");
    return;
  }
  const { loadBootstrapInvitation } = await import(`file://${agentLoaderPath.split(path.sep).join("/")}`);

  const filesystem = fakeFilesystem();
  const helper = createMlcAgentConfigPrivilegedHelper({
    createStore: () => fakeStore(),
    filesystem,
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
  });
  helper.execute({ action: "install-bootstrap", payload: { host: HOST, port: PORT, code: encodeLocal() } });

  const written = "/var/lib/mlc-agent/bootstrap.json";
  const content = filesystem.files.get(written);
  assert.equal(typeof content, "string", "le helper doit avoir déposé le bootstrap");

  // Chargeur réel de l'agent : mêmes contrôles de mode, propriétaire et schéma.
  const agentFilesystem = {
    lstatSync() {
      return { isFile: () => true, isSymbolicLink: () => false, mode: 0o100600, uid: 997, gid: 984 };
    },
    readFileSync() {
      return content;
    },
  };

  const loaded = loadBootstrapInvitation({
    filesystem: agentFilesystem,
    bootstrapPath: written,
    expectedUserId: 997,
    expectedGroupId: 984,
  });

  assert.deepEqual(loaded, {
    formatVersion: 1,
    token: TOKEN,
    central: { baseUrl: URL_BASE },
    enrollmentCa: { certificatePem: CA },
  });
  assert.ok(Object.isFrozen(loaded));
  assert.ok(Object.isFrozen(loaded.enrollmentCa));

  // Un mode relâché doit toujours être refusé par l'agent, même si le contenu est bon.
  assert.throws(() => loadBootstrapInvitation({
    filesystem: {
      lstatSync() {
        return { isFile: () => true, isSymbolicLink: () => false, mode: 0o100644, uid: 997, gid: 984 };
      },
      readFileSync() {
        return content;
      },
    },
    bootstrapPath: written,
    expectedUserId: 997,
    expectedGroupId: 984,
  }), { code: "MLC_AGENT_BOOTSTRAP_UNAVAILABLE" });
});

test("POST /agent/restart redémarre par le helper dédié et journalise sans détail système", async (t) => {
  const audit = [];
  let restarts = 0;
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => ({}) },
    bootstrapInstaller: { restartAgent: async () => { restarts += 1; return { restarted: true }; } },
    getActor: () => "operateur",
    audit: { record: async (event) => { audit.push(event); } },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const ok = await request(server, { method: "POST", path: "/agent/restart" });
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body), { ok: true, restarted: true });
  assert.equal(restarts, 1);
  assert.deepEqual(audit, [{ event: "mlc_agent.service.restarted", actor: "operateur", result: "success" }]);

  const wrongMethod = await request(server, { method: "GET", path: "/agent/restart" });
  assert.equal(wrongMethod.status, 405);
});

test("POST /agent/restart renvoie 503 si le helper de service est absent", async (t) => {
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => ({}) },
    getActor: () => "operateur",
    audit: { record: async () => {} },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await request(server, { method: "POST", path: "/agent/restart" });
  assert.equal(response.status, 503);
  assert.match(response.body, /MLC_AGENT_CONFIG_UNAVAILABLE/);
});

test("POST /bootstrap dépose l'invitation et ne renvoie jamais le jeton", async (t) => {
  const audit = [];
  const store = fakeStore();
  const helper = createMlcAgentConfigPrivilegedHelper({
    createStore: () => store,
    filesystem: fakeFilesystem(),
    resolveMlcAgentIds: () => ({ uid: 997, gid: 984 }),
    resolveExpectedOwner: () => ({ uid: 0, gid: 984 }),
  });
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => store.readProjection() },
    bootstrapInstaller: { installBootstrap: async ({ host, port, code }) => helper.execute({ action: "install-bootstrap", payload: { host, port, code } }).projection },
    getActor: () => "operateur",
    audit: { record: async (event) => { audit.push(event); } },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const code = encodeLocal();
  const response = await request(server, {
    method: "POST",
    path: "/bootstrap",
    headers: { "content-type": "application/json" },
  }, JSON.stringify({ host: HOST, port: PORT, code }));

  assert.equal(response.status, 201);
  assert.equal(response.body.includes(TOKEN), false, "le jeton ne doit jamais revenir au navigateur");
  const parsed = JSON.parse(response.body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.projection.configuration.enabled, true);
  assert.deepEqual(audit, [
    { event: "mlc_agent.enrollment.bootstrap_installed", actor: "operateur", revision: "b".repeat(64), fields: ["central.baseUrl", "enabled"], result: "success" },
  ]);
});

test("POST /bootstrap accepte rebootUrl optionnelle, reste compatible sans elle et refuse les clés invalides", async (t) => {
  const calls = [];
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => ({}) },
    bootstrapInstaller: {
      installBootstrap: async (input) => {
        calls.push(input);
        return {
          projection: { schemaVersion: 1, revision: "b".repeat(64), configuration: { enabled: true, central: { baseUrl: URL_BASE }, device: null } },
          rebootChannelRequested: input.rebootUrl !== undefined,
        };
      },
    },
    getActor: () => "operateur",
    audit: { record: async () => {} },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const withReboot = await request(server, {
    method: "POST",
    path: "/bootstrap",
    headers: { "content-type": "application/json" },
  }, JSON.stringify({ host: HOST, port: PORT, code: "mlc1.fixture", rebootUrl: "http://192.0.2.42:3000" }));
  const withoutReboot = await request(server, {
    method: "POST",
    path: "/bootstrap",
    headers: { "content-type": "application/json" },
  }, JSON.stringify({ host: HOST, port: PORT, code: "mlc1.fixture" }));
  const invalid = await request(server, {
    method: "POST",
    path: "/bootstrap",
    headers: { "content-type": "application/json" },
  }, JSON.stringify({ host: HOST, port: PORT, code: "mlc1.fixture", extra: true }));

  assert.equal(withReboot.status, 201);
  assert.equal(withoutReboot.status, 201);
  assert.equal(invalid.status, 400);
  assert.equal(JSON.parse(withReboot.body).rebootChannelRequested, true);
  assert.equal(JSON.parse(withoutReboot.body).rebootChannelRequested, false);
  assert.deepEqual(calls, [
    { host: HOST, port: PORT, code: "mlc1.fixture", confirm: false, rebootUrl: "http://192.0.2.42:3000" },
    { host: HOST, port: PORT, code: "mlc1.fixture", confirm: false },
  ]);
});

test("POST /bootstrap refuse un code invalide et un contenu non JSON", async (t) => {
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => ({}) },
    bootstrapInstaller: { installBootstrap: async () => { throw new Error("ne doit pas être appelé"); } },
    getActor: () => "operateur",
    audit: { record: async () => {} },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const invalid = await request(server, { method: "POST", path: "/bootstrap", headers: { "content-type": "application/json" } }, JSON.stringify({ host: HOST, port: PORT }));
  assert.equal(invalid.status, 400);
  assert.match(invalid.body, /MLC_AGENT_ENROLLMENT_CODE_INVALID/);

  const wrongType = await request(server, { method: "POST", path: "/bootstrap", headers: { "content-type": "text/plain" } }, "x");
  assert.equal(wrongType.status, 415);

  const wrongMethod = await request(server, { method: "GET", path: "/bootstrap" });
  assert.equal(wrongMethod.status, 405);
});
