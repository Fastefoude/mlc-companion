"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const test = require("node:test");
const { createMlcAgentManagerLoopbackApp } = require("../tools/mlc-agent-manager/app");

function request(server, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.once("error", reject);
    req.end();
  });
}

test("UI mlc-agent servie en loopback expose une surface de configuration non secrète", async (t) => {
  const server = http.createServer(createMlcAgentManagerLoopbackApp({
    authMiddleware: (_request, _response, next) => next(),
    agentConfigStore: { readProjection: () => ({}) },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await request(server, "/");
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["content-type"], /^text\/html/);
  assert.match(response.body, /Configuration mlc-agent/);
  assert.match(response.body, /Confirmation requise/);
  // Aucune matière secrète ne doit être servie : ni jeton, ni clé, ni certificat.
  assert.doesNotMatch(response.body, /BEGIN [A-Z ]*PRIVATE KEY|BEGIN CERTIFICATE|bootstrapToken|mot de passe/i);
});

test("UI mlc-agent expose un formulaire de mutation bornée derrière confirmation explicite", () => {
  const publicDir = path.join(__dirname, "..", "tools", "mlc-agent-manager", "public");
  const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  const script = fs.readFileSync(path.join(publicDir, "mlc-agent-manager.js"), "utf8");

  assert.match(html, /<form id="configurationForm"/);
  assert.match(html, /id="enabledInput"/);
  assert.match(html, /id="centralUrlInput"/);
  assert.match(html, /id="saveButton"/);
  assert.match(html, /Canal reboot : l’état affiché après l’installation indique si une demande a été déposée ; sa disponibilité reste à confirmer dans Centrale après l’enrôlement\./);
  assert.doesNotMatch(html, /Canal reboot : provisionné automatiquement/);
  assert.doesNotMatch(html, /name="rebootUrl"/);
  assert.doesNotMatch(html, /enrollmentRebootUrlInput/);
  assert.match(script, /Aucun canal reboot n’a été demandé/);
  assert.match(script, /n’est pas confirmée par Centrale/);
  assert.doesNotMatch(script, /provisionné automatiquement/);
  assert.match(script, /window\.confirm\(/);
  assert.match(script, /method:\s*"PATCH"/);
  assert.match(script, /expectedRevision/);
  // Aucun bouton ni champ d'apply/restart : la page documente seulement la
  // commande de redémarrage, elle ne la déclenche pas.
  assert.doesNotMatch(html, /id="[^"]*(apply|restart|restartButton)/i);
});

test("UI mlc-agent expose un conflit de révision sans réessai automatique", () => {
  const publicDir = path.join(__dirname, "..", "tools", "mlc-agent-manager", "public");
  const script = fs.readFileSync(path.join(publicDir, "mlc-agent-manager.js"), "utf8");

  assert.match(script, /response\.status === 409/);
  assert.match(script, /La configuration a changé ailleurs\. Actualiser avant de recommencer\./);
});

test("UI mlc-agent rend une projection sans device comme « — » sans casser la surface", async () => {
  const vm = require("node:vm");
  const publicDir = path.join(__dirname, "..", "tools", "mlc-agent-manager", "public");
  const script = fs.readFileSync(path.join(publicDir, "mlc-agent-manager.js"), "utf8");

  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) {
      elements.set(id, { textContent: "", className: "", value: "", checked: false, disabled: false, addEventListener() {} });
    }
    return elements.get(id);
  };
  const projection = {
    schemaVersion: 1,
    revision: "a".repeat(64),
    configuration: {
      enabled: false,
      central: { baseUrl: "https://mlc-central.invalid" },
      device: null,
    },
  };
  const context = {
    document: { getElementById: get },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, projection }) }),
    window: { confirm: () => true },
    console,
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(get("deviceIdValue").textContent, "—");
  assert.equal(get("centralUrlValue").textContent, "https://mlc-central.invalid");
  assert.equal(get("enabledValue").textContent, "Désactivé");
  assert.equal(get("statusBadge").textContent, "Disponible");
  assert.equal(get("saveButton").disabled, false);
});

test("UI mlc-agent résout les API de configuration et d’enrôlement sous son préfixe proxyfié", async () => {
  const vm = require("node:vm");
  const publicDir = path.join(__dirname, "..", "tools", "mlc-agent-manager", "public");
  const script = fs.readFileSync(path.join(publicDir, "mlc-agent-manager.js"), "utf8");
  const events = new Map();
  const elements = new Map();
  const projection = {
    schemaVersion: 1,
    revision: "d".repeat(64),
    configuration: {
      enabled: true,
      central: { baseUrl: "https://mlc-central.example.invalid" },
      device: null,
    },
  };
  const get = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        textContent: "", className: "", value: "", checked: false, disabled: false,
        addEventListener(event, handler) { events.set(`${id}:${event}`, handler); },
      });
    }
    return elements.get(id);
  };
  const pageUrl = "http://servercom.test/mlc-agent/";
  const requests = [];
  const context = {
    document: { getElementById: get },
    URL,
    fetch: async (input, init = {}) => {
      requests.push({ url: new URL(input, pageUrl).pathname, method: init.method || "GET" });
      return { ok: true, status: 200, json: async () => ({ ok: true, projection }) };
    },
    window: { confirm: () => true, location: { href: pageUrl } },
    console,
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  await new Promise((resolve) => setImmediate(resolve));
  await events.get("configurationForm:submit")({ preventDefault() {} });
  get("enrollmentHostInput").value = "mlc-central.example.invalid";
  get("enrollmentPortInput").value = "443";
  get("enrollmentCodeInput").value = "fixture-code";
  await events.get("enrollmentForm:submit")({ preventDefault() {} });

  assert.deepEqual(requests, [
    { url: "/mlc-agent/config", method: "GET" },
    { url: "/mlc-agent/config", method: "PATCH" },
    { url: "/mlc-agent/bootstrap", method: "POST" },
    { url: "/mlc-agent/agent/restart", method: "POST" },
  ]);
});

test("Manager rend l’Agent MLC accessible dans l’onglet Configuration via le préfixe proxyfié", () => {
  const managerDir = path.join(__dirname, "..", "tools", "manager");
  const html = fs.readFileSync(path.join(managerDir, "index.html"), "utf8");
  const script = fs.readFileSync(path.join(managerDir, "manager.js"), "utf8");

  assert.match(html, /id="configurationTab-agent"[^>]+role="tab"[^>]+aria-controls="configurationPanel-agent"/);
  assert.match(html, /id="configurationPanel-agent"[^>]+role="tabpanel"[^>]+aria-labelledby="configurationTab-agent"/);
  assert.match(html, /<iframe title="Agent MLC" src="\/mlc-agent\/" loading="lazy"><\/iframe>/);
  assert.match(script, /activateConfigurationTab\(tab\.dataset\.configurationTab\)/);
  assert.doesNotMatch(html, /id="openMlcAgentManagerBtn"/);
  assert.doesNotMatch(script, /window\.open\("\/mlc-agent\//);
});
