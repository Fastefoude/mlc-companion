"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRebootGuard } = require("../src/restart/reboot-guard");
const { createBootIdentity, BOOT_ID_PATH } = require("../src/restart/boot-identity");

test("le garde partagé n'autorise qu'une demande en vol, sans argument transmis", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const received = [];
  const guard = createRebootGuard({
    requestReboot: (...args) => {
      received.push(args);
      return pending;
    },
  });

  const first = guard.run({ command: "reboot", argument: "--force" });
  assert.equal(guard.isInFlight(), true);
  await assert.rejects(() => guard.run(), { code: "REBOOT_MUTATION_IN_PROGRESS" });
  release({ ok: true, accepted: true });
  assert.deepEqual(await first, { ok: true, accepted: true });
  assert.deepEqual(received, [[]]);
  assert.equal(guard.isInFlight(), false);
});

test("le garde libère la voie après un échec", async () => {
  let fail = true;
  const guard = createRebootGuard({
    requestReboot: async () => {
      if (fail) throw Object.assign(new Error("refus"), { code: "REBOOT_REQUEST_FAILED" });
      return { ok: true, accepted: true };
    },
  });
  await assert.rejects(() => guard.run(), { code: "REBOOT_REQUEST_FAILED" });
  assert.equal(guard.isInFlight(), false);
  fail = false;
  assert.deepEqual(await guard.run(), { ok: true, accepted: true });
});

test("l'identité de démarrage lit le noyau et normalise la casse", () => {
  let observedPath = null;
  const identity = createBootIdentity({
    readText: (target) => {
      observedPath = target;
      return "AAAAAAAA-1111-4111-8111-111111111111\n";
    },
  });
  assert.equal(identity.read(), "aaaaaaaa-1111-4111-8111-111111111111");
  assert.equal(observedPath, BOOT_ID_PATH);
  assert.equal(BOOT_ID_PATH, "/proc/sys/kernel/random/boot_id");
});

test("une identité de démarrage illisible ou invalide est refusée", () => {
  assert.throws(() => createBootIdentity({ readText: () => "pas-un-uuid" }).read(), {
    code: "REBOOT_BOOT_ID_UNAVAILABLE",
  });
  assert.throws(() => createBootIdentity({ readText: () => { throw new Error("fichier absent"); } }).read(), {
    code: "REBOOT_BOOT_ID_UNAVAILABLE",
  });
});
