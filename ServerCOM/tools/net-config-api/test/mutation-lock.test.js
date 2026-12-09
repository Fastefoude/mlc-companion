"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createMutationLock } = require("../lib/mutation-lock");

test("mutationLock refuse une seconde mutation et se libère après la première", async () => {
  const lock = createMutationLock();
  let release;
  const first = lock.run("wifi-enable", () => new Promise((resolve) => { release = resolve; }));

  await assert.rejects(
    () => lock.run("wifi-disable", async () => null),
    (error) => error.code === "NETWORK_MUTATION_BUSY"
  );

  release("done");
  assert.equal(await first, "done");
  assert.equal(await lock.run("wifi-disable", async () => "next"), "next");
});
