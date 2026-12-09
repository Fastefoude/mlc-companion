"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const helper = path.join(__dirname, "..", "privileged", "mlc-modulectl.py");

function makeModule(root, name, { entrypoint = "main.js", packageJson = true } = {}) {
  const moduleRoot = path.join(root, name);
  fs.mkdirSync(path.join(moduleRoot, "companion"), { recursive: true });
  fs.writeFileSync(path.join(moduleRoot, "companion", "manifest.json"), "{}\n");
  fs.writeFileSync(path.join(moduleRoot, entrypoint), "module.exports = {};\n");
  if (packageJson) {
    fs.writeFileSync(
      path.join(moduleRoot, "package.json"),
      JSON.stringify({ name: `@companion-module/${name}`, version: "1.2.3", description: "Module de test" })
    );
  }
  return moduleRoot;
}

test("mlc-modulectl ignore les racines de test lorsque le helper est root", async () => {
  const python = [
    "import importlib.util, os",
    `spec=importlib.util.spec_from_file_location('mlc_modulectl', r'''${helper}''')`,
    "module=importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    "module.os.geteuid=lambda: 0",
    "os.environ['MLC_MODULECTL_TEST_ROOTS']='1'",
    "os.environ['MLC_MODULECTL_INSTALLED_ROOT']='/tmp/attacker'",
    "os.environ['MLC_MODULECTL_EXTRA_ROOT']='/tmp/attacker-extra'",
    "print('|'.join(str(path) for path in module.resolve_roots()))",
  ].join("; ");

  const { stdout } = await execFileAsync("python", ["-c", python]);
  assert.equal(
    stdout.trim().replaceAll("\\", "/"),
    "/home/companion/.config/companion-nodejs/modules|/opt/companion-module-dev"
  );
});

test("mlc-modulectl importe un dossier module ZIP puis le place dans le stockage principal", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-module-import-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const installed = path.join(temp, "installed");
  const extra = path.join(temp, "extra");
  const state = path.join(temp, "state");
  const source = path.join(temp, "source");
  const token = "0123456789abcdef0123456789abcdef";
  fs.mkdirSync(installed);
  fs.mkdirSync(extra);
  fs.mkdirSync(path.join(state, "uploads"), { recursive: true });
  fs.mkdirSync(source);
  const moduleRoot = makeModule(source, "new-module-1.0.0");
  const archive = path.join(state, "uploads", `${token}.zip`);
  const zipScript = [
    "import pathlib, zipfile, sys",
    "root=pathlib.Path(sys.argv[1])",
    "archive=pathlib.Path(sys.argv[2])",
    "z=zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED)",
    "[(z.write(p, p.relative_to(root.parent))) for p in root.rglob('*') if p.is_file()]",
    "z.close()",
  ].join("; ");
  const zipResult = require("node:child_process").spawnSync(
    "python",
    ["-c", zipScript, moduleRoot, archive],
    { encoding: "utf8" }
  );
  assert.equal(zipResult.status, 0, zipResult.stderr);

  const result = require("node:child_process").spawnSync("python", [helper, "import"], {
    input: JSON.stringify({ token }),
    encoding: "utf8",
    env: {
      ...process.env,
      MLC_MODULECTL_TEST_ROOTS: "1",
      MLC_MODULECTL_INSTALLED_ROOT: installed,
      MLC_MODULECTL_EXTRA_ROOT: extra,
      MLC_MODULECTL_STATE_ROOT: state,
    },
  });
  const payload = JSON.parse(result.stdout);

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(payload.ok, true);
  assert.equal(payload.action, "import");
  assert.equal(payload.module.id, "new-module-1.0.0");
  assert.equal(payload.restartRequired, true);
  assert.equal(fs.existsSync(path.join(installed, "new-module-1.0.0", "main.js")), true);
  assert.equal(fs.existsSync(archive), false);
});

test("mlc-modulectl met un module installé en quarantaine sans le supprimer", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-module-quarantine-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const installed = path.join(temp, "installed");
  const extra = path.join(temp, "extra");
  const state = path.join(temp, "state");
  fs.mkdirSync(installed);
  fs.mkdirSync(extra);
  fs.mkdirSync(state);
  makeModule(installed, "module-to-remove-2.0.0");

  const result = require("node:child_process").spawnSync("python", [helper, "quarantine"], {
    input: JSON.stringify({ moduleId: "module-to-remove-2.0.0" }),
    encoding: "utf8",
    env: {
      ...process.env,
      MLC_MODULECTL_TEST_ROOTS: "1",
      MLC_MODULECTL_INSTALLED_ROOT: installed,
      MLC_MODULECTL_EXTRA_ROOT: extra,
      MLC_MODULECTL_STATE_ROOT: state,
    },
  });
  const payload = JSON.parse(result.stdout);

  assert.equal(result.status, 0);
  assert.equal(payload.ok, true);
  assert.equal(payload.action, "quarantine");
  assert.equal(payload.moduleId, "module-to-remove-2.0.0");
  assert.equal(payload.restartRequired, true);
  assert.equal(fs.existsSync(path.join(installed, "module-to-remove-2.0.0")), false);
  assert.equal(fs.existsSync(payload.quarantinePath), true);
});

test("mlc-modulectl exporte un module installé dans un ZIP récupérable", (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-module-export-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const installed = path.join(temp, "installed");
  const extra = path.join(temp, "extra");
  const state = path.join(temp, "state");
  fs.mkdirSync(installed);
  fs.mkdirSync(extra);
  fs.mkdirSync(state);
  makeModule(installed, "module-to-export-3.0.0");

  const result = require("node:child_process").spawnSync("python", [helper, "export"], {
    input: JSON.stringify({ moduleId: "module-to-export-3.0.0" }),
    encoding: "utf8",
    env: {
      ...process.env,
      MLC_MODULECTL_TEST_ROOTS: "1",
      MLC_MODULECTL_INSTALLED_ROOT: installed,
      MLC_MODULECTL_EXTRA_ROOT: extra,
      MLC_MODULECTL_STATE_ROOT: state,
    },
  });
  const payload = JSON.parse(result.stdout);

  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.equal(payload.ok, true);
  assert.equal(payload.action, "export");
  assert.match(payload.downloadToken, /^[a-f0-9]{32}$/);
  assert.equal(payload.filename, "module-to-export-3.0.0.zip");
  assert.equal(payload.restartRequired, false);

  const archive = path.join(state, "exports", `${payload.downloadToken}.zip`);
  assert.equal(fs.existsSync(archive), true);
  const inspect = require("node:child_process").spawnSync(
    "python",
    ["-c", "import json,sys,zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))", archive],
    { encoding: "utf8" }
  );
  assert.equal(inspect.status, 0, inspect.stderr);
  const names = JSON.parse(inspect.stdout);
  assert.equal(names.includes("module-to-export-3.0.0/main.js"), true);
  assert.equal(names.includes("module-to-export-3.0.0/companion/manifest.json"), true);
});

test("mlc-modulectl liste les modules installés et extra sans exposer le contenu des fichiers", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "mlc-modules-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const installed = path.join(temp, "installed");
  const extra = path.join(temp, "extra");
  fs.mkdirSync(installed);
  fs.mkdirSync(extra);

  makeModule(installed, "generic-http-3.1.0");
  makeModule(installed, "extron-in1604-1.0.4", { entrypoint: "index.js", packageJson: false });
  makeModule(extra, "dev-module-0.1.0");
  fs.writeFileSync(path.join(installed, "README"), "secret fixture content");

  const { stdout } = await execFileAsync("python", [helper, "list"], {
    env: {
      ...process.env,
      MLC_MODULECTL_TEST_ROOTS: "1",
      MLC_MODULECTL_INSTALLED_ROOT: installed,
      MLC_MODULECTL_EXTRA_ROOT: extra,
    },
  });
  const result = JSON.parse(stdout);

  assert.equal(result.ok, true);
  assert.equal(result.action, "list");
  assert.equal(result.modules.length, 3);
  assert.deepEqual(result.modules.map((module) => module.id), [
    "dev-module-0.1.0",
    "extron-in1604-1.0.4",
    "generic-http-3.1.0",
  ]);

  const packaged = result.modules.find((module) => module.id === "generic-http-3.1.0");
  assert.equal(packaged.source, "installed");
  assert.equal(packaged.mutable, true);
  assert.equal(packaged.version, "1.2.3");
  assert.equal(packaged.entrypoint, "main.js");
  assert.equal(packaged.status, "valid");

  const legacy = result.modules.find((module) => module.id === "extron-in1604-1.0.4");
  assert.equal(legacy.version, "1.0.4");
  assert.equal(legacy.entrypoint, "index.js");
  assert.equal(legacy.status, "valid");

  const dev = result.modules.find((module) => module.id === "dev-module-0.1.0");
  assert.equal(dev.source, "extra");
  assert.equal(dev.mutable, false);
  assert.equal(JSON.stringify(result).includes("secret fixture content"), false);
});
