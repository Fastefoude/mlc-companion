"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutostartProvider } = require("../lib/autostart-provider");

function createRcXmlText() {
  return [
    '<labwc_config>',
    '  <keyboard />',
    '</labwc_config>',
    '',
  ].join("\n");
}

test("autostartProvider relit la config rotation + veille depuis le fichier", async () => {
  const autostartText = [
    "wlr-randr --output DSI-1 --transform 270",
    "",
    "pkill swayidle 2>/dev/null || true",
    "swayidle -w \\",
    "  timeout 300 'wlr-randr --output DSI-1 --off' \\",
    "  resume 'wlr-randr --output DSI-1 --on --transform 270' &",
    "",
    "/home/mlcomp/kiosk.sh &",
    "",
  ].join("\n");

  const provider = createAutostartProvider({
    autostartPath: "/home/mlcomp/.config/labwc/autostart",
    rcXmlPath: "/home/mlcomp/.config/labwc/rc.xml",
    readFile: async (filePath) => filePath.endsWith("autostart") ? autostartText : createRcXmlText(),
    writeFile: async () => {
      throw new Error("writeFile ne doit pas être appelée");
    },
  });

  const result = await provider.readConfig();

  assert.equal(result.ok, true);
  assert.equal(result.display.outputName, "DSI-1");
  assert.equal(result.display.rotation, 270);
  assert.equal(result.display.touch.targetDevice, "touch");
  assert.equal(result.display.sleep.timeoutMinutes, 5);
});

test("autostartProvider met à jour la rotation et conserve la veille tout en réalignant le tactile", async () => {
  const writes = new Map();
  const provider = createAutostartProvider({
    autostartPath: "/home/mlcomp/.config/labwc/autostart",
    rcXmlPath: "/home/mlcomp/.config/labwc/rc.xml",
    readFile: async (filePath) => filePath.endsWith("autostart") ? [
      "wlr-randr --output DSI-1 --transform 270",
      "",
      "pkill swayidle 2>/dev/null || true",
      "swayidle -w \\",
      "  timeout 300 'wlr-randr --output DSI-1 --off' \\",
      "  resume 'wlr-randr --output DSI-1 --on --transform 270' &",
      "",
      "/home/mlcomp/kiosk.sh &",
      "",
    ].join("\n") : createRcXmlText(),
    writeFile: async (filePath, content) => {
      writes.set(filePath, content);
    },
  });

  const result = await provider.updateRotation({ rotation: 90 });

  assert.match(writes.get('/home/mlcomp/.config/labwc/autostart'), /wlr-randr --output DSI-1 --transform 90/);
  assert.doesNotMatch(writes.get('/home/mlcomp/.config/labwc/rc.xml'), /<touch mapToOutput=/);
  assert.match(writes.get('/home/mlcomp/.config/labwc/rc.xml'), /<device category="touch">/);
  assert.match(writes.get('/home/mlcomp/.config/labwc/rc.xml'), /<calibrationMatrix>0 -1 1 1 0 0<\/calibrationMatrix>/);
  assert.equal(result.display.rotation, 90);
  assert.equal(result.requiresKioskRestart, true);
});

test("autostartProvider désactive la veille en supprimant le bloc swayidle", async () => {
  const writes = new Map();
  const provider = createAutostartProvider({
    autostartPath: "/home/mlcomp/.config/labwc/autostart",
    rcXmlPath: "/home/mlcomp/.config/labwc/rc.xml",
    readFile: async (filePath) => filePath.endsWith("autostart") ? [
      "wlr-randr --output DSI-1 --transform 270",
      "",
      "pkill swayidle 2>/dev/null || true",
      "swayidle -w \\",
      "  timeout 300 'wlr-randr --output DSI-1 --off' \\",
      "  resume 'wlr-randr --output DSI-1 --on --transform 270' &",
      "",
      "/home/mlcomp/kiosk.sh &",
      "",
    ].join("\n") : createRcXmlText(),
    writeFile: async (filePath, content) => {
      writes.set(filePath, content);
    },
  });

  const result = await provider.updateSleep({ enabled: false });

  assert.equal(/swayidle/.test(writes.get('/home/mlcomp/.config/labwc/autostart')), false);
  assert.equal(result.display.sleep.enabled, false);
  assert.equal(result.display.sleep.timeoutMinutes, null);
});
