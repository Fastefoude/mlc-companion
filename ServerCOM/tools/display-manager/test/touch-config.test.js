"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { buildTouchConfig, updateRcXmlContent } = require("../lib/touch-config");

test("buildTouchConfig génère une config tactile identité pour 0°", () => {
  const xml = buildTouchConfig({ rotation: 0 });
  assert.match(xml, /<device category="touch">/);
  assert.doesNotMatch(xml, /<touch mapToOutput=/);
  assert.match(xml, /<calibrationMatrix>1 0 0 0 1 0<\/calibrationMatrix>/);
});

test("buildTouchConfig cible la catégorie tactile labwc plutôt qu’un nom Goodix instable", () => {
  const xml = buildTouchConfig({ rotation: 270 });
  assert.match(xml, /<device category="touch">/);
  assert.doesNotMatch(xml, /<device category="Goodix Capacitive TouchScreen">/);
});

test("buildTouchConfig génère la matrice 270° clockwise validée pour rotation écran 270", () => {
  const xml = buildTouchConfig({ rotation: 270 });
  assert.match(xml, /<device category="touch">/);
  assert.match(xml, /<calibrationMatrix>0 1 0 -1 0 1<\/calibrationMatrix>/);
});

test("buildTouchConfig refuse une rotation non supportée", () => {
  assert.throws(() => buildTouchConfig({ rotation: 45 }), /Rotation tactile invalide/);
});

test("updateRcXmlContent migre l'ancien bloc Goodix non balisé vers un unique bloc tactile labwc", () => {
  const current = [
    '<?xml version="1.0"?>',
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
  ].join("\n");

  const next = updateRcXmlContent(current, { rotation: 270 });

  assert.doesNotMatch(next, /Goodix Capacitive TouchScreen/);
  assert.equal((next.match(/display-manager-touch:start/g) || []).length, 1);
  assert.equal((next.match(/<device category="touch">/g) || []).length, 1);
  assert.match(next, /<calibrationMatrix>0 1 0 -1 0 1<\/calibrationMatrix>/);
});
