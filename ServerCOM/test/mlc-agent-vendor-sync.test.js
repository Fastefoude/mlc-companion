"use strict";

// Contrat de non-divergence de l'agent vendorisé.
//
// L'agent est livré DANS l'artefact ServerCOM (`mlc-agent/`) pour qu'un seul
// dossier soit transféré et qu'un seul installateur suffise. La source de
// vérité reste `MLC Centrale/mlc-agent` : ce contrat échoue dès que la copie
// vendorisée s'en écarte, ce qui rend toute dérive visible avant transfert.

const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const rootDir = path.resolve(__dirname, "..");
const vendored = path.join(rootDir, "mlc-agent");
const upstream = path.resolve(rootDir, "..", "MLC Centrale", "mlc-agent");

// Contrats d'intégration Central, sans objet dans l'artefact ServerCOM.
// `boot-identity.test.mjs` vérifie le magasin d'identité propre à ServerCOM et
// n'existe volontairement pas dans la source amont.
const EXCLUDED_TESTS = new Set(["enrollment-loopback-tls.test.mjs", "boot-identity.test.mjs"]);

function listFiles(directory, base = directory) {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(absolute, base));
    } else {
      files.push(path.relative(base, absolute).split(path.sep).join("/"));
    }
  }
  return files.sort();
}

test("l agent est livré dans l artefact ServerCOM avec ses dépendances pré-bundlées", () => {
  assert.equal(fs.existsSync(vendored), true, "ServerCOM/mlc-agent doit exister");
  for (const required of ["src/main.mjs", "helper/mlc-centralctl.mjs", "helper/mlc-agent-servicectl.mjs", "deploy/systemd/mlc-agent.service", "package.json"]) {
    assert.equal(fs.existsSync(path.join(vendored, required)), true, `élément vendorisé manquant : ${required}`);
  }
  const modules = path.join(vendored, "node_modules");
  assert.equal(fs.existsSync(modules), true, "node_modules de l agent doit être livré (aucun npm sur Pi)");
  for (const dependency of Object.keys(require(path.join(vendored, "package.json")).dependencies)) {
    assert.equal(fs.existsSync(path.join(modules, dependency)), true, `dépendance absente : ${dependency}`);
  }
});

test("l unité vendorisée et l installateur s accordent sur le point d entrée", () => {
  const unit = fs.readFileSync(path.join(vendored, "deploy", "systemd", "mlc-agent.service"), "utf8");
  const execStart = unit.split("\n").map((line) => line.trim()).find((line) => line.startsWith("ExecStart="));
  assert.equal(execStart, "ExecStart=/usr/bin/node /usr/local/lib/mlc-agent/src/main.mjs");

  const installer = fs.readFileSync(path.join(rootDir, "installateur", "install-mlc-agent.sh"), "utf8");
  assert.match(installer, /cp -R "\$MLC_AGENT_SOURCE_DIR\/src\/\." "\$LIB_PATH\/src\/"/);
});

test("l artefact vendorisé contient un manifeste pré-bundlé intègre", () => {
  const manifest = path.join(vendored, "prebundle-manifest.sha256");
  assert.equal(fs.existsSync(manifest), true, "manifeste pré-bundlé manquant");
  childProcess.execFileSync("sha256sum", ["-c", "prebundle-manifest.sha256"], {
    cwd: vendored,
    stdio: "pipe",
  });
});

test("la copie vendorisée ne diverge pas de la source de vérité MLC Centrale", (t) => {
  if (!fs.existsSync(path.join(upstream, "src"))) {
    t.skip("source amont absente (poste sans MLC Centrale) — contrôle de dérive non applicable");
    return;
  }

  for (const directory of ["src", "helper", "deploy", "test"]) {
    const skip = (relative) => directory === "test" && EXCLUDED_TESTS.has(relative);
    const upstreamFiles = listFiles(path.join(upstream, directory)).filter((relative) => !skip(relative));
    const vendoredFiles = listFiles(path.join(vendored, directory)).filter((relative) => !skip(relative));
    assert.deepEqual(vendoredFiles, upstreamFiles, `liste de fichiers divergente dans ${directory}`);
    for (const relative of upstreamFiles) {
      const a = fs.readFileSync(path.join(upstream, directory, relative));
      const b = fs.readFileSync(path.join(vendored, directory, relative));
      assert.equal(b.equals(a), true, `contenu divergent : ${directory}/${relative}`);
    }
  }

  const upstreamPackage = require(path.join(upstream, "package.json"));
  const vendoredPackage = require(path.join(vendored, "package.json"));
  assert.deepEqual(vendoredPackage.dependencies, upstreamPackage.dependencies);
  assert.deepEqual(vendoredPackage.engines, upstreamPackage.engines);
  assert.equal(vendoredPackage.type, upstreamPackage.type);
});
