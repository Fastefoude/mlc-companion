"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { parseAutostart } = require("../lib/config-parser");

test("parseAutostart extrait la sortie, la rotation et la veille depuis l'autostart kiosk validé", () => {
  const input = [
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

  const result = parseAutostart(input);

  assert.equal(result.outputName, "DSI-1");
  assert.equal(result.rotation, 270);
  assert.equal(result.sleep.enabled, true);
  assert.equal(result.sleep.timeoutSeconds, 300);
  assert.equal(result.sleep.timeoutMinutes, 5);
  assert.equal(result.sleep.resumeRestoresTransform, true);
  assert.equal(result.blocks.rotation.lineIndex, 0);
  assert.deepEqual(result.blocks.swayidle.lineRange, [2, 5]);
});

test("parseAutostart supporte la veille désactivée si aucun bloc swayidle n'est présent", () => {
  const input = [
    "wlr-randr --output HDMI-A-1 --transform 90",
    "/home/mlcomp/kiosk.sh &",
    "",
  ].join("\n");

  const result = parseAutostart(input);

  assert.equal(result.outputName, "HDMI-A-1");
  assert.equal(result.rotation, 90);
  assert.equal(result.sleep.enabled, false);
  assert.equal(result.sleep.timeoutSeconds, null);
  assert.equal(result.sleep.timeoutMinutes, null);
});

test("parseAutostart refuse une structure ambiguë avec plusieurs lignes de rotation", () => {
  const input = [
    "wlr-randr --output DSI-1 --transform 270",
    "wlr-randr --output DSI-1 --transform 0",
    "/home/mlcomp/kiosk.sh &",
  ].join("\n");

  assert.throws(() => parseAutostart(input), (error) => {
    assert.equal(error.code, "DISPLAY_CONFIG_INVALID");
    return true;
  });
});
