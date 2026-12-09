const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const publicDir = path.join(__dirname, "..", "tools", "surface-plus", "public");
const html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const script = fs.readFileSync(path.join(publicDir, "surface-plus.js"), "utf8");
const serverSource = fs.readFileSync(path.join(publicDir, "..", "server.js"), "utf8");

test("Surface Plus expose une bannière d'état runtime et ses actions opérationnelles", () => {
  assert.match(html, /id="runtimeBadge"/);
  assert.match(html, /id="runtimeDetail"/);
  assert.match(html, /id="startBtn"/);
  assert.match(html, /id="stopBtn"/);
  assert.match(script, /runtimeBadge/);
  assert.match(script, /runtimeDetail/);
});

test('Surface Plus utilise python sous Windows et python3 sur Linux sans configuration explicite', () => {
  assert.match(serverSource, /process\.platform === "win32" \? "python" : "python3"/);
});

test('Surface Plus sépare visuellement profil, mapping et diagnostic runtime', () => {
  assert.match(html, /Connexion et profil/);
  assert.match(html, /Surface et affectations/);
  assert.match(html, /Diagnostic runtime/);
  assert.match(html, /class="surface-summary"/);
});
