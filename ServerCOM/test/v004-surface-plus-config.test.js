"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { once } = require("node:events");
const { createApp } = require("../src/server/createApp");

async function request(server, method, route, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      path: route,
      method,
      headers: body ? { "content-type": "application/json" } : {},
    }, (response) => {
      let value = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { value += chunk; });
      response.on("end", () => resolve({ statusCode: response.statusCode, body: JSON.parse(value) }));
    });
    request.once("error", reject);
    request.end(body ? JSON.stringify(body) : undefined);
  });
}

test("le réglage Surface Plus persiste les états désactivé et activé", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-v004-surface-plus-"));
  const configPath = path.join(directory, "config.json");
  fs.writeFileSync(configPath, JSON.stringify({ surfacePlusAutostart: true }));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const app = createApp(path.join(__dirname, ".."), { configPath, config: {} });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const disabled = await request(server, "POST", "/manager/config", { surfacePlusAutostart: false });
  assert.equal(disabled.statusCode, 200);
  assert.equal(disabled.body.surfacePlusAutostart, false);
  assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).surfacePlusAutostart, false);

  const enabled = await request(server, "POST", "/manager/config", { surfacePlusAutostart: true });
  assert.equal(enabled.statusCode, 200);
  assert.equal(enabled.body.surfacePlusAutostart, true);
  assert.equal(JSON.parse(fs.readFileSync(configPath, "utf8")).surfacePlusAutostart, true);
});
