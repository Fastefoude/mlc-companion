'use strict';
// Pin strict de version Companion (manifeste installateur/compat.json, admin
// 2026-12-12) — garde-fous statiques.
const { readFileSync } = require('node:fs');
const path = require('node:path');

const test = require('node:test');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const INSTALLER = path.join(ROOT, 'installateur', 'install-pi5-lite.sh');
const script = readFileSync(INSTALLER, 'utf8');

test('0b pin strict : manifeste compat.json déclaré et version lisible', () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'installateur', 'compat.json'), 'utf8'));
  assert.ok(/^\d+\.\d+\.\d+$/.test(manifest.companion), 'companion doit être en semver strict');
  assert.match(script, /compat\.json/);
});

test('0b pin strict : épinglage non interactif par companion-update stable <version>', () => {
  // companion-update accepte `<branch> [version]` en arguments (vérifié
  // dans bitfocus/companion-pi update-prompt/main.py) : pas de menu interactif.
  assert.match(script, /companion-update stable "\$PINNED_COMPANION"/);
});

test('0b pin strict : échec explicite si divergence non alignable', () => {
  // STRICte : toute version != manifeste refuse de continuer, jamais un
  // avertissement muet.
  assert.match(script, /installation refusée \(pin strict/);
  assert.doesNotMatch(script, /pin souple|warning.*companion version/i);
});

test('0b pin strict : relecture après épinglage avant de valider', () => {
  // Le BUILD installé est relu et comparé au manifeste avant le OK.
  assert.match(script, /\/opt\/companion\/BUILD/);
  assert.match(script, /\[ "\$INSTALLED_COMPANION" = "\$PINNED_COMPANION" \]/);
});