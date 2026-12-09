"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const helper = path.join(__dirname, "..", "privileged", "mlc-displayctl.py");

function createFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-displayctl-"));
  const autostartPath = path.join(root, "autostart");
  const rcXmlPath = path.join(root, "rc.xml");
  fs.writeFileSync(autostartPath, [
    "wlr-randr --output DSI-1 --transform 270",
    "",
    "pkill swayidle 2>/dev/null || true",
    "swayidle -w \\",
    "  timeout 300 'wlr-randr --output DSI-1 --off' \\",
    "  resume 'wlr-randr --output DSI-1 --on --transform 270' &",
    "",
    "/home/mlcomp/kiosk.sh &",
    "",
  ].join("\n"));
  fs.writeFileSync(rcXmlPath, "<labwc_config>\n  <keyboard />\n</labwc_config>\n");
  return { root, autostartPath, rcXmlPath };
}

function runHelper(fixture, action, payload) {
  return spawnSync("python", [helper, action], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: {
      ...process.env,
      MLC_DISPLAY_AUTOSTART_PATH: fixture.autostartPath,
      MLC_DISPLAY_RC_XML_PATH: fixture.rcXmlPath,
    },
  });
}

test("mlc-displayctl modifie uniquement la rotation et le calibrage kiosk autorisés", () => {
  const fixture = createFixture();
  const result = runHelper(fixture, "set-rotation", { rotation: 90, path: "/tmp/ignored" });

  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.display.rotation, 90);
  assert.match(fs.readFileSync(fixture.autostartPath, "utf8"), /wlr-randr --output DSI-1 --transform 90/);
  assert.match(fs.readFileSync(fixture.rcXmlPath, "utf8"), /<device category="touch">/);
  assert.match(fs.readFileSync(fixture.rcXmlPath, "utf8"), /<calibrationMatrix>0 -1 1 1 0 0<\/calibrationMatrix>/);
  assert.equal(fs.existsSync(path.join(fixture.root, "ignored")), false);

  fs.rmSync(fixture.root, { recursive: true, force: true });
});

test("mlc-displayctl limite la veille aux durées autorisées et expose le statut sans chemin client", () => {
  const fixture = createFixture();
  const update = runHelper(fixture, "set-sleep", { enabled: true, timeoutMinutes: 10, autostartPath: "/tmp/ignored" });

  assert.equal(update.status, 0, update.stderr);
  assert.equal(JSON.parse(update.stdout).display.sleep.timeoutMinutes, 10);
  assert.match(fs.readFileSync(fixture.autostartPath, "utf8"), /timeout 600 'wlr-randr --output DSI-1 --off'/);

  const status = runHelper(fixture, "status", { path: "/tmp/ignored" });
  assert.equal(status.status, 0, status.stderr);
  const body = JSON.parse(status.stdout);
  assert.equal(body.display.rotation, 270);
  assert.equal(body.display.sleep.timeoutSeconds, 600);

  const rejected = runHelper(fixture, "set-sleep", { enabled: true, timeoutMinutes: 2 });
  assert.equal(rejected.status, 1);
  assert.equal(JSON.parse(rejected.stdout).error.code, "DISPLAY_SLEEP_INVALID");

  fs.rmSync(fixture.root, { recursive: true, force: true });
});

test("mlc-displayctl distingue le kiosk non initialisé d'une configuration invalide", () => {
  const fixture = createFixture();
  fs.rmSync(fixture.autostartPath);

  const result = runHelper(fixture, "status", {});

  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).error.code, "DISPLAY_CONFIG_NOT_READY");
  fs.rmSync(fixture.root, { recursive: true, force: true });
});

test("mlc-displayctl supprime le bloc historique Goodix lors de la prochaine rotation", () => {
  const fixture = createFixture();
  fs.writeFileSync(fixture.rcXmlPath, [
    "<labwc_config>",
    "  <libinput>",
    '    <device category="Goodix Capacitive TouchScreen">',
    "      <calibrationMatrix>0 1 0 -1 0 1</calibrationMatrix>",
    "    </device>",
    "  </libinput>",
    "  <!-- display-manager-touch:start -->",
    "  <libinput>",
    '    <device category="Goodix Capacitive TouchScreen">',
    "      <calibrationMatrix>0 1 0 -1 0 1</calibrationMatrix>",
    "    </device>",
    "  </libinput>",
    "  <!-- display-manager-touch:end -->",
    "</labwc_config>",
    "",
  ].join("\n"));

  const result = runHelper(fixture, "set-rotation", { rotation: 270 });
  const xml = fs.readFileSync(fixture.rcXmlPath, "utf8");

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(xml, /Goodix Capacitive TouchScreen/);
  assert.equal((xml.match(/<device category="touch">/g) || []).length, 1);
  fs.rmSync(fixture.root, { recursive: true, force: true });
});
