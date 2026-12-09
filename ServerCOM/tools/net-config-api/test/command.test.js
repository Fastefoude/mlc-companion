"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { runFile } = require("../lib/command");

test("runFile exécute un binaire avec une liste d'arguments sans shell", async () => {
  const output = await runFile(process.execPath, ["-e", "process.stdout.write(process.argv[1])", "valeur sûre"]);

  assert.equal(output.stdout, "valeur sûre");
  assert.equal(output.code, 0);
});
