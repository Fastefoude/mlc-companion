const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const packageJson = require('../package.json');

test('ServerCOM release metadata is frozen at v4', () => {
  assert.equal(packageJson.name, 'servercom');
  assert.equal(packageJson.version, '4.0.0');
  assert.equal(packageJson.description, 'Runtime local MLC Companion avec Éditeur, kiosk et bridge Satellite');
  assert.equal(packageJson.engines?.node, '>=18');
  assert.equal(
    fs.readFileSync(path.join(__dirname, '..', 'VERSION'), 'utf8').trim(),
    '4.0.0'
  );
});
