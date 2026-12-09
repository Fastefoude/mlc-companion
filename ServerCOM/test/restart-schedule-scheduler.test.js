"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRestartStore, defaultState } = require("../src/restart/store");
const { createRebootGuard } = require("../src/restart/reboot-guard");
const { createRestartScheduler } = require("../src/restart/scheduler");
const { validateRestartSchedule } = require("../src/restart/schedule");

const BOOT_A = "11111111-1111-4111-8111-111111111111";
const BOOT_B = "22222222-2222-4222-8222-222222222222";

function setup(t, {
  schedule,
  state = {},
  bootId = BOOT_A,
  activation = true,
  ttlMs = 60_000,
  requestReboot = async () => ({ ok: true, accepted: true }),
  deviceId = "panel:internalCOM",
} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-restart-scheduler-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "restart-schedule.json");
  const store = createRestartStore({ filePath });
  const normalized = validateRestartSchedule(schedule);
  store.save({
    schedule: normalized,
    state: { ...defaultState(), ...state },
  });

  const clock = { value: new Date("2026-12-08T02:00:05.000Z") };
  const boot = {
    current: bootId,
    failing: false,
    read() {
      if (this.failing) throw new Error("boot id indisponible");
      return this.current;
    },
  };
  let calls = 0;
  const guard = createRebootGuard({
    requestReboot: async () => {
      calls += 1;
      return requestReboot({ filePath, store, boot, callNumber: calls });
    },
  });
  const scheduler = createRestartScheduler({
    store,
    guard,
    bootIdentity: boot,
    deviceId,
    activation,
    ttlMs,
    now: () => clock.value,
    createId: () => "33333333-3333-4333-8333-333333333333",
    logger: { error() {} },
  });

  return {
    directory, filePath, store, guard, boot, scheduler, clock,
    calls: () => calls,
    reload: () => createRestartStore({ filePath }).load(),
  };
}

function schedule(overrides = {}) {
  return {
    enabled: true,
    frequency: "daily",
    time: "03:00",
    timeZone: "Europe/Paris",
    ...overrides,
  };
}

test("une planification absente ou désactivée ne déclenche jamais l'appel privilégié", async (t) => {
  const disabled = setup(t, { schedule: { ...schedule(), enabled: false } });
  disabled.clock.value = new Date("2026-12-08T02:05:00.000Z");
  assert.deepEqual(await disabled.scheduler.tick(), { fired: false, reason: "disabled" });
  assert.equal(disabled.calls(), 0);
});

test("la configuration seule ne suffit pas : une activation distincte est requise", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
    activation: false,
  });
  const result = await ctx.scheduler.tick();
  assert.equal(result.reason, "activation-required");
  assert.equal(ctx.calls(), 0);
});

test("l'occurrence due écrit l'intention durable avant l'appel privilégié", async (t) => {
  let ledgerAtCall = null;
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
    requestReboot: ({ filePath }) => {
      ledgerAtCall = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return { ok: true, accepted: true };
    },
  });
  const result = await ctx.scheduler.tick();

  assert.equal(result.fired, true);
  assert.equal(result.occurrence, "daily:2026-12-08:03:00");
  assert.equal(ctx.calls(), 1);
  assert.equal(ledgerAtCall.state.pending.state, "dispatching");
  assert.equal(ledgerAtCall.state.pending.intentId, "33333333-3333-4333-8333-333333333333");
  assert.equal(ledgerAtCall.state.pending.deviceId, "panel:internalCOM");

  const persisted = ctx.reload();
  assert.equal(persisted.state.pending.state, "dispatched");
  assert.equal(persisted.state.pending.baselineBootId, BOOT_A);
  assert.equal(persisted.state.results[0].state, "dispatched");
  assert.equal(persisted.state.results[0].deviceId, "panel:internalCOM");
});

test("une occurrence déjà traitée n'est jamais rejouée après redémarrage", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });
  assert.equal((await ctx.scheduler.tick()).fired, true);

  // Redémarrage réel : le bootId change, la preuve est confirmée.
  ctx.boot.current = BOOT_B;
  ctx.clock.value = new Date("2026-12-08T02:01:05.000Z");
  const resolution = await ctx.scheduler.tick();
  assert.equal(resolution.reason, "boot-evidence-resolved");
  assert.equal(resolution.resolution, "confirmed");

  // Le même jour, aucun second déclenchement : la prochaine occurrence est
  // le lendemain.
  ctx.clock.value = new Date("2026-12-08T12:00:00.000Z");
  const second = await ctx.scheduler.tick();
  assert.equal(second.fired, false);
  assert.equal(second.reason, "not-due");
  assert.equal(ctx.calls(), 1);
  assert.equal(ctx.reload().state.lastFiredOccurrence, "daily:2026-12-08:03:00");
});

test("un appareil éteint au moment prévu ne produit aucun rattrapage", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-06T02:05:00.000Z" },
  });
  // L'occurrence du 07 à 03:00 Paris (02:00Z) est dépassée de 5 minutes pour
  // un TTL de 60 s : elle est manquée, pas rejouée.
  ctx.clock.value = new Date("2026-12-07T02:05:00.000Z");
  const missed = await ctx.scheduler.tick();
  assert.equal(missed.fired, false);
  assert.equal(missed.reason, "missed");
  assert.equal(ctx.calls(), 0);

  const persisted = ctx.reload();
  assert.equal(persisted.state.results[0].state, "missed");
  assert.equal(persisted.state.results[0].code, "REBOOT_SCHEDULE_MISSED");

  // Un cycle bien plus tard ne déclenche ni l'occurrence manquée ni une
  // autre : la prochaine occurrence est future et l'ancienne est close.
  ctx.clock.value = new Date("2026-12-07T12:00:00.000Z");
  const later = await ctx.scheduler.tick();
  assert.equal(later.fired, false);
  assert.equal(later.reason, "not-due");
  assert.equal(ctx.calls(), 0);
});

test("un refus du garde est enregistré sans second essai pour la même occurrence", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
    requestReboot: () => {
      const failure = new Error("Helper de reboot indisponible");
      failure.code = "REBOOT_HELPER_UNAVAILABLE";
      throw failure;
    },
  });
  const result = await ctx.scheduler.tick();
  assert.equal(result.fired, false);
  assert.equal(result.code, "REBOOT_HELPER_UNAVAILABLE");
  assert.equal(ctx.calls(), 1);

  const persisted = ctx.reload();
  assert.equal(persisted.state.pending, null);
  assert.equal(persisted.state.results.at(-1).state, "failed");
  assert.equal(persisted.state.results.at(-1).code, "REBOOT_HELPER_UNAVAILABLE");
  assert.equal(persisted.state.lastFiredOccurrence, "daily:2026-12-08:03:00");

  ctx.clock.value = new Date("2026-12-08T02:01:05.000Z");
  assert.equal((await ctx.scheduler.tick()).fired, false);
  assert.equal(ctx.calls(), 1);
});

test("deux cycles concurrents ne produisent qu'un seul appel privilégié", async (t) => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
    requestReboot: async () => {
      await pending;
      return { ok: true, accepted: true };
    },
  });
  const first = ctx.scheduler.tick();
  const second = await ctx.scheduler.tick();
  assert.equal(second.reason, "busy");
  release();
  assert.equal((await first).fired, true);
  assert.equal(ctx.calls(), 1);
});

test("un bootId différent après redémarrage confirme la preuve post-boot", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });
  assert.equal((await ctx.scheduler.tick()).fired, true);

  const restarted = createRestartScheduler({
    store: createRestartStore({ filePath: ctx.filePath }),
    guard: ctx.guard,
    bootIdentity: { read: () => BOOT_B },
    deviceId: "panel:internalCOM",
    activation: true,
    ttlMs: 60_000,
    now: () => new Date("2026-12-08T02:03:00.000Z"),
    logger: { error() {} },
  });
  const resolution = await restarted.initialize();
  assert.equal(resolution.state, "confirmed");

  const persisted = ctx.reload();
  assert.equal(persisted.state.pending, null);
  const confirmed = persisted.state.results.find((result) => result.state === "confirmed");
  assert.equal(confirmed.bootIdBefore, BOOT_A);
  assert.equal(confirmed.bootIdAfter, BOOT_B);
});

test("un bootId inchangé après expiration reste non confirmé et n'est jamais rejoué", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });
  assert.equal((await ctx.scheduler.tick()).fired, true);

  ctx.clock.value = new Date("2026-12-08T02:05:00.000Z");
  const resolution = await ctx.scheduler.initialize();
  assert.equal(resolution.state, "unconfirmed");

  const persisted = ctx.reload();
  assert.equal(persisted.state.pending, null);
  assert.equal(persisted.state.results.at(-1).state, "unconfirmed");
  assert.equal(persisted.state.results.at(-1).code, "REBOOT_SCHEDULE_BOOT_EVIDENCE_MISSING");

  ctx.clock.value = new Date("2026-12-08T12:00:00.000Z");
  assert.equal((await ctx.scheduler.tick()).fired, false);
  assert.equal(ctx.calls(), 1);
});

test("un ordre jamais parti puis expiré est clos sans rejeu", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: {
      lastCheckedAt: "2026-12-07T02:05:00.000Z",
      pending: {
        intentId: "44444444-4444-4444-8444-444444444444",
        deviceId: "panel:internalCOM",
        occurrence: "daily:2026-12-07:03:00",
        scheduledFor: "2026-12-07T02:00:00.000Z",
        expiresAt: "2026-12-07T02:01:00.000Z",
        baselineBootId: BOOT_A,
        state: "dispatching",
        dispatchedAt: null,
      },
    },
  });
  ctx.clock.value = new Date("2026-12-07T02:02:00.000Z");
  const result = await ctx.scheduler.tick();
  assert.equal(result.reason, "boot-evidence-resolved");
  assert.equal(result.resolution, "expired");
  assert.equal(ctx.calls(), 0);
  assert.equal(ctx.reload().state.results.at(-1).state, "expired");
});

test("deux appareils gardent des résultats distincts dans leurs journaux", async (t) => {
  const first = setup(t, {
    deviceId: "panel:A",
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });
  const second = setup(t, {
    deviceId: "panel:B",
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });
  assert.equal((await first.scheduler.tick()).fired, true);
  assert.equal((await second.scheduler.tick()).fired, true);
  assert.equal(first.reload().state.results.at(-1).deviceId, "panel:A");
  assert.equal(second.reload().state.results.at(-1).deviceId, "panel:B");
});

test("setSchedule remet la fenêtre à maintenant et évite un rattrapage à l'activation", async (t) => {
  const ctx = setup(t, {
    schedule: { ...schedule(), enabled: false },
    state: { lastCheckedAt: "2026-12-06T02:05:00.000Z" },
    activation: true,
  });
  ctx.clock.value = new Date("2026-12-08T02:00:05.000Z");
  ctx.scheduler.setSchedule(schedule());
  const result = await ctx.scheduler.tick();
  assert.equal(result.fired, false);
  assert.equal(result.reason, "not-due");
  assert.equal(ctx.calls(), 0);
});

test("l'armement repart de maintenant et n'exécute aucune occurrence passée", async (t) => {
  const ctx = setup(t, {
    schedule: { ...schedule(), enabled: false },
    state: { lastCheckedAt: "2026-01-01T00:00:00.000Z" },
    activation: true,
  });
  ctx.clock.value = new Date("2026-12-08T02:00:05.000Z");
  // Activation opérateur : la planification est enregistrée puis armée.
  ctx.scheduler.setSchedule(schedule(), new Date("2026-12-01T00:00:00.000Z"));
  const timers = [];
  const armed = createRestartScheduler({
    store: ctx.store,
    guard: ctx.guard,
    bootIdentity: ctx.boot,
    deviceId: "panel:internalCOM",
    activation: true,
    ttlMs: 60_000,
    now: () => ctx.clock.value,
    logger: { error() {} },
    setIntervalImpl: (callback, delay) => { const timer = { callback, delay, unref() {} }; timers.push(timer); return timer; },
    clearIntervalImpl: (timer) => { timer.cleared = true; },
  });
  armed.start();
  assert.equal(armed.isRunning(), true);
  assert.equal(ctx.reload().state.lastCheckedAt, "2026-12-08T02:00:05.000Z");
  armed.stop();
  assert.equal(armed.isRunning(), false);
  assert.equal(timers[0].cleared, true);
  // Le cycle immédiat ne déclenche rien : l'occurrence du jour est passée
  // depuis plus que le TTL et n'est pas rattrapée.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ctx.calls(), 0);
});

test("une baseline bootId illisible refuse le dispatch sans appel privilégié", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
  });
  // La lecture de l'identité de démarrage échoue : aucune baseline fiable.
  ctx.boot.failing = true;

  const result = await ctx.scheduler.tick();
  assert.equal(result.fired, false);
  assert.equal(result.reason, "boot-id-unavailable");
  assert.equal(result.code, "REBOOT_SCHEDULE_BOOT_ID_UNAVAILABLE");
  assert.equal(result.occurrence, "daily:2026-12-08:03:00");
  // Aucun appel privilégié sans baseline valide.
  assert.equal(ctx.calls(), 0);

  const persisted = ctx.reload();
  assert.equal(persisted.state.pending, null);
  const last = persisted.state.results.at(-1);
  assert.equal(last.state, "failed");
  assert.equal(last.code, "REBOOT_SCHEDULE_BOOT_ID_UNAVAILABLE");
  assert.equal(last.bootIdBefore, null);
  // Résultat persisté sans preuve post-boot.
  assert.equal(last.bootIdAfter, undefined);
  assert.equal(persisted.state.lastFiredOccurrence, "daily:2026-12-08:03:00");

  // L'occurrence est close : aucun second essai, même une fois la lecture
  // redevenue possible.
  ctx.boot.failing = false;
  ctx.clock.value = new Date("2026-12-08T02:00:30.000Z");
  const later = await ctx.scheduler.tick();
  assert.equal(later.fired, false);
  assert.equal(ctx.calls(), 0);
});

test("une baseline bootId invalide refuse aussi le dispatch", async (t) => {
  const ctx = setup(t, {
    schedule: schedule(),
    state: { lastCheckedAt: "2026-12-07T02:05:00.000Z" },
    bootId: "pas-un-boot-id",
  });

  const result = await ctx.scheduler.tick();
  assert.equal(result.fired, false);
  assert.equal(result.reason, "boot-id-unavailable");
  assert.equal(ctx.calls(), 0);

  const persisted = ctx.reload();
  assert.equal(persisted.state.pending, null);
  assert.equal(persisted.state.results.at(-1).state, "failed");
  assert.equal(persisted.state.results.at(-1).code, "REBOOT_SCHEDULE_BOOT_ID_UNAVAILABLE");
  assert.equal(persisted.state.lastFiredOccurrence, "daily:2026-12-08:03:00");
});

test("un magasin dégradé empêche tout déclenchement", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "servercom-restart-degraded-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "restart-schedule.json");
  fs.writeFileSync(filePath, "{ corrompu", "utf8");
  let calls = 0;
  const scheduler = createRestartScheduler({
    store: createRestartStore({ filePath }),
    guard: createRebootGuard({ requestReboot: async () => { calls += 1; return { ok: true, accepted: true }; } }),
    bootIdentity: { read: () => BOOT_A },
    deviceId: "panel:internalCOM",
    activation: true,
    now: () => new Date("2026-12-08T02:00:05.000Z"),
    logger: { error() {} },
  });
  await assert.rejects(() => scheduler.tick(), { code: "REBOOT_SCHEDULE_STORE_DEGRADED" });
  assert.equal(calls, 0);
});
