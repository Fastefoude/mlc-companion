'use strict';
// Release ServerCOM : le script de publication GitHub Release (parcours « Pi seul »,
// décision admin 2026-12-12) — contenu et garde-fous statiques (aucun réseau).
const { readFileSync } = require('node:fs');
const path = require('node:path');

const test = require('node:test');
const assert = require('node:assert');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'release-servercom.sh');
const script = readFileSync(SCRIPT, 'utf8');

test('release : le script existe et exige un tag explicite', () => {
  assert.match(script, /set -eu/);
  assert.match(script, /TAG=\$\{1:-\}/);
  assert.match(script, /usage: sh scripts\/release-servercom\.sh <tag>/);
});

test('release : bundle toujours construit depuis le tag, jamais depuis un arbre local', () => {
  assert.match(script, /sh scripts\/bundle-servercom\.sh "\$TAG"/);
  // Le tag doit exister sur le distant AVANT toute publication.
  assert.match(script, /git ls-remote --tags .* "refs\/tags\/\$TAG"/);
});

test('release : noms de pièces stables (URL de téléchargement déterministe)', () => {
  assert.match(script, /servercom-bundle-\$TAG\.tar\.gz\b/);
  assert.match(script, /servercom-bundle-\$TAG\.tar\.gz\.sha256/);
});

test('release : vérification post-publication — empreinte distante == locale', () => {
  // L'asset public est re-téléchargé et comparé, échec explicite sinon.
  assert.match(script, /curl -fsSL -o "\$VERIFY\/remote\.tar\.gz" "\$DL\/servercom-bundle-\$TAG\.tar\.gz"/);
  assert.match(script, /REMOTE_SHA=\$\(sha256sum "\$VERIFY\/remote\.tar\.gz"/);
  assert.match(script, /\[ "\$REMOTE_SHA" = "\$LOCAL_SHA" \]/);
});

test('release : aucun token écrit dans un fichier par le script', () => {
  // Le token vient du credential helper git, jamais d'une valeur en dur.
  assert.match(script, /git credential fill/);
  assert.doesNotMatch(script, /ghp_[A-Za-z0-9]/);
  assert.doesNotMatch(script, /github_pat_[A-Za-z0-9_]/);
});

test('release : reprise idempotente — release existante réutilisée, assets remplacés', () => {
  assert.match(script, /releases\/tags\/\$TAG/);
  assert.match(script, /-X DELETE/);
});