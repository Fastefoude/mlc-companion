"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = fs.readFileSync(path.join(__dirname, "..", "tools", "mlc-agent-manager", "public", "mlc-agent-manager.js"), "utf8");
const projection = {
  configuration: { enabled: true, central: { baseUrl: "https://central.example.test" }, device: null },
  revision: "a".repeat(64),
};

function ui({ fetch, confirm = () => true }) {
  const listeners = new Map();
  const node = () => ({ textContent: "", className: "", disabled: false, checked: false, value: "", addEventListener(type, handler) { listeners.set(this, handler); } });
  const ids = ["statusBadge", "enabledValue", "centralUrlValue", "deviceIdValue", "revisionValue", "message", "refreshButton", "configurationForm", "enabledInput", "centralUrlInput", "saveButton", "enrollmentForm", "enrollmentHostInput", "enrollmentPortInput", "enrollmentCodeInput", "enrollmentButton", "enrollmentMessage"];
  const nodes = Object.fromEntries(ids.map((id) => [id, node()]));
  nodes.enrollmentHostInput.value = "192.0.2.1";
  nodes.enrollmentPortInput.value = "8443";
  nodes.enrollmentCodeInput.value = "mlc1.fixture";
  const context = {
    document: { getElementById: (id) => nodes[id] },
    window: { confirm },
    fetch,
    URL,
    TextDecoder,
    Uint8Array,
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
  };
  vm.runInNewContext(script, context, { filename: "mlc-agent-manager.js" });
  return { nodes, submitEnrollment: () => listeners.get(nodes.enrollmentForm)({ preventDefault() {} }), submitConfig: () => listeners.get(nodes.configurationForm)({ preventDefault() {} }) };
}

const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });

test("UI bootstrap redémarre exactement une fois et affiche l échec de redémarrage", async () => {
  const calls = [];
  const page = ui({ fetch: async (url) => {
    calls.push(url);
    if (url === "config") return json({ ok: true, projection });
    if (url === "bootstrap") return json({ ok: true, projection, rebootChannelRequested: true });
    if (url === "agent/restart") return json({ ok: false }, false, 503);
    throw new Error("unexpected request");
  } });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitEnrollment();
  assert.equal(calls.filter((url) => url === "bootstrap").length, 1);
  assert.equal(calls.filter((url) => url === "agent/restart").length, 1);
  assert.match(page.nodes.enrollmentMessage.textContent, /Demande de canal reboot déposée dans l’invitation/);
  assert.match(page.nodes.enrollmentMessage.textContent, /n’est pas confirmée par Centrale/);
  assert.doesNotMatch(page.nodes.enrollmentMessage.textContent, /provisionné automatiquement/);
  assert.match(page.nodes.enrollmentMessage.textContent, /Redémarrage indisponible/);
});

test("UI bootstrap laisse l'origine reboot à l'autorité serveur", async () => {
  const bodies = [];
  let bootstrapCount = 0;
  const page = ui({ fetch: async (url, init = {}) => {
    if (url === "config") return json({ ok: true, projection });
    if (url === "bootstrap") {
      bootstrapCount += 1;
      bodies.push(JSON.parse(init.body));
      if (bootstrapCount === 1) return json({ ok: false, error: { code: "MLC_AGENT_BOOTSTRAP_PRESENT" } }, false, 409);
      return json({ ok: true, projection, rebootChannelRequested: true }, true, 201);
    }
    if (url === "agent/restart") return json({ ok: true, restarted: true });
    throw new Error("unexpected request");
  } });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitEnrollment();

  assert.deepEqual(bodies, [
    { host: "192.0.2.1", port: 8443, code: "mlc1.fixture" },
    { host: "192.0.2.1", port: 8443, code: "mlc1.fixture", confirm: true },
  ]);
  assert.equal(page.nodes.enrollmentMessage.textContent,
    "Invitation installée, agent activé et redémarré. Demande de canal reboot déposée dans l’invitation. La disponibilité du canal n’est pas confirmée par Centrale. L’enrôlement se déroule maintenant.");
  assert.doesNotMatch(page.nodes.enrollmentMessage.textContent, /provisionné automatiquement/);
});

test("UI configuration seule ne redémarre pas l agent", async () => {
  const calls = [];
  const page = ui({ fetch: async (url) => {
    calls.push(url);
    if (url === "config") return json({ ok: true, projection });
    throw new Error("unexpected request");
  } });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitConfig();
  assert.equal(calls.filter((url) => url === "agent/restart").length, 0);
  assert.equal(calls.filter((url) => url === "config").length, 2);
});

test("UI remplacement : 409 invitation existante → confirmation détaillée → POST confirmé et redémarrage unique", async () => {
  const calls = [];
  const bodies = [];
  const confirmations = [];
  let bootstrapCount = 0;
  const page = ui({
    confirm: (message) => { confirmations.push(message); return true; },
    fetch: async (url, init = {}) => {
      calls.push(url);
      if (url === "config") return json({ ok: true, projection });
      if (url === "bootstrap") {
        bootstrapCount += 1;
        bodies.push(JSON.parse(init.body));
        if (bootstrapCount === 1) return json({ ok: false, error: { code: "MLC_AGENT_BOOTSTRAP_PRESENT" } }, false, 409);
        return json({ ok: true, projection, replaced: ["bootstrap"], rebootChannelRequested: true }, true, 201);
      }
      if (url === "agent/restart") return json({ ok: true, restarted: true });
      throw new Error("unexpected request");
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitEnrollment();

  assert.equal(bootstrapCount, 2);
  assert.deepEqual(bodies[1], { host: "192.0.2.1", port: 8443, code: "mlc1.fixture", confirm: true });
  assert.equal(calls.filter((url) => url === "agent/restart").length, 1);
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /SUPPRIMERA/);
  assert.match(confirmations[0], /bootstrap\.json/);
  assert.match(page.nodes.enrollmentMessage.textContent, /Ancien état supprimé/);
});

test("UI bootstrap sans canal reboot ne prétend ni demande ni confirmation Centrale", async () => {
  const page = ui({ fetch: async (url) => {
    if (url === "config") return json({ ok: true, projection });
    if (url === "bootstrap") return json({ ok: true, projection, rebootChannelRequested: false }, true, 201);
    if (url === "agent/restart") return json({ ok: true, restarted: true });
    throw new Error("unexpected request");
  } });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitEnrollment();

  assert.equal(page.nodes.enrollmentMessage.textContent,
    "Invitation installée, agent activé et redémarré. Aucun canal reboot n’a été demandé : aucune IPv4 externe n’était disponible. La disponibilité du canal n’est pas confirmée par Centrale. L’enrôlement se déroule maintenant.");
});

test("UI remplacement : refus de la confirmation → aucun second POST, aucun redémarrage, état conservé", async () => {
  const calls = [];
  let bootstrapCount = 0;
  const page = ui({
    confirm: () => false,
    fetch: async (url) => {
      calls.push(url);
      if (url === "config") return json({ ok: true, projection });
      if (url === "bootstrap") {
        bootstrapCount += 1;
        return json({ ok: false, error: { code: "MLC_AGENT_BOOTSTRAP_PRESENT" } }, false, 409);
      }
      throw new Error("unexpected request");
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitEnrollment();

  assert.equal(bootstrapCount, 1);
  assert.equal(calls.filter((url) => url === "agent/restart").length, 0);
  assert.match(page.nodes.enrollmentMessage.textContent, /Remplacement annulé/);
});

test("UI remplacement d'identité : le message cite la perte de connexion et la révocation", async () => {
  const confirmations = [];
  const page = ui({
    confirm: (message) => { confirmations.push(message); return false; },
    fetch: async (url) => {
      if (url === "config") return json({ ok: true, projection });
      if (url === "bootstrap") return json({ ok: false, error: { code: "MLC_AGENT_ALREADY_ENROLLED" } }, false, 409);
      throw new Error("unexpected request");
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  await page.submitEnrollment();

  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /identité/);
  assert.match(confirmations[0], /https:\/\/central\.example\.test/);
  assert.match(confirmations[0], /révocation/);
  assert.match(confirmations[0], /redémarré/);
});
