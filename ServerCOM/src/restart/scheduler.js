"use strict";

const { randomUUID } = require("node:crypto");
const { nextOccurrenceAt } = require("./schedule");
const { MAX_RESULTS } = require("./store");
const { isBootId } = require("./boot-identity");

const DEFAULT_TTL_MS = 120_000;
const MIN_INTERVAL_MS = 1_000;

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function cloneState(state) {
  return {
    lastCheckedAt: state.lastCheckedAt,
    lastFiredOccurrence: state.lastFiredOccurrence,
    pending: state.pending ? { ...state.pending } : null,
    results: state.results.map((result) => ({ ...result })),
  };
}

function recordResult(state, result) {
  state.results.push(result);
  if (state.results.length > MAX_RESULTS) {
    state.results.splice(0, state.results.length - MAX_RESULTS);
  }
}

/**
 * Déclencheur local du redémarrage programmable.
 *
 * Défenses :
 * - activation explicite distincte de la simple configuration (`activation`);
 * - aucune occurrence passée n'est rattrapée : au-delà du TTL métier elle est
 *   marquée `missed` et jamais rejouée ;
 * - l'intention est écrite atomiquement AVANT l'appel privilégié, puis
 *   `lastFiredOccurrence` est persistée pour empêcher un second déclenchement
 *   après redémarrage du processus ;
 * - l'appel passe par le garde partagé de la voie dédiée (même instance que la
 *   route `/manager/reboot-pi`) ; aucune commande ni argument utilisateur ;
 * - preuve post-boot par comparaison de bootId, jamais par un accusé de
 *   réception HTTP.
 */
function createRestartScheduler({
  store,
  guard,
  bootIdentity,
  deviceId,
  activation = false,
  ttlMs = DEFAULT_TTL_MS,
  intervalMs = 60_000,
  now = () => new Date(),
  createId = randomUUID,
  logger = console,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
} = {}) {
  if (!store || typeof store.load !== "function" || typeof store.save !== "function") {
    throw new TypeError("store de planification requis");
  }
  if (!guard || typeof guard.run !== "function") throw new TypeError("garde reboot requis");
  if (!bootIdentity || typeof bootIdentity.read !== "function") throw new TypeError("identité de démarrage requise");
  if (typeof deviceId !== "string" || deviceId.trim() === "") throw new TypeError("deviceId requis");
  if (typeof activation !== "boolean" || typeof now !== "function" || typeof createId !== "function") {
    throw new TypeError("options de planification invalides");
  }
  if (!Number.isInteger(ttlMs) || ttlMs < MIN_INTERVAL_MS) throw new TypeError("ttlMs invalide");
  if (!Number.isInteger(intervalMs) || intervalMs < MIN_INTERVAL_MS) throw new TypeError("intervalMs invalide");

  let timer = null;
  let running = false;

  const instant = () => {
    const value = now();
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
      throw failure("REBOOT_SCHEDULE_CLOCK_INVALID", "Horloge de planification invalide");
    }
    return value;
  };

  const readBootId = () => {
    try {
      return bootIdentity.read();
    } catch (_error) {
      return null;
    }
  };

  const persist = (schedule, state) => store.save({ schedule, state });

  function loadOrFail() {
    const loaded = store.load();
    if (loaded.degraded) {
      throw failure("REBOOT_SCHEDULE_STORE_DEGRADED", "Planification durable indisponible");
    }
    return loaded;
  }

  /**
   * Résout une intention restée en attente (redémarrage du processus ou
   * expiration). Un bootId différent confirme le redémarrage ; sinon l'ordre
   * est expiré et n'est jamais rejoué.
   */
  function resolvePending(state, schedule, reference) {
    if (!state.pending) return null;
    const pending = state.pending;
    const currentBootId = readBootId();
    const bootChanged = Boolean(pending.baselineBootId && currentBootId && currentBootId !== pending.baselineBootId);

    if (bootChanged) {
      recordResult(state, {
        deviceId: pending.deviceId,
        occurrence: pending.occurrence,
        scheduledFor: pending.scheduledFor,
        state: "confirmed",
        bootIdBefore: pending.baselineBootId,
        bootIdAfter: currentBootId,
        recordedAt: reference.toISOString(),
      });
      state.pending = null;
      persist(schedule, state);
      return Object.freeze({ state: "confirmed", occurrence: pending.occurrence });
    }

    if (reference.getTime() <= Date.parse(pending.expiresAt)) {
      // Fenêtre encore ouverte : on conserve l'attente de preuve.
      return Object.freeze({ state: "awaiting-boot-evidence", occurrence: pending.occurrence });
    }

    const terminalState = pending.state === "dispatched"
      ? (currentBootId ? "unconfirmed" : "execution-unknown")
      : "expired";
    recordResult(state, {
      deviceId: pending.deviceId,
      occurrence: pending.occurrence,
      scheduledFor: pending.scheduledFor,
      state: terminalState,
      code: terminalState === "expired"
        ? "REBOOT_SCHEDULE_NOT_DISPATCHED"
        : "REBOOT_SCHEDULE_BOOT_EVIDENCE_MISSING",
      bootIdBefore: pending.baselineBootId,
      bootIdAfter: currentBootId,
      recordedAt: reference.toISOString(),
    });
    state.pending = null;
    persist(schedule, state);
    return Object.freeze({ state: terminalState, occurrence: pending.occurrence });
  }

  async function initialize() {
    const loaded = loadOrFail();
    if (!loaded.state.pending) {
      return Object.freeze({ state: "idle", pending: null });
    }
    const state = cloneState(loaded.state);
    const resolution = resolvePending(state, loaded.schedule, instant());
    return resolution ?? Object.freeze({ state: "idle", pending: null });
  }

  async function runTick() {
    const at = instant();
    const loaded = loadOrFail();
    const state = cloneState(loaded.state);

    const pendingResolution = resolvePending(state, loaded.schedule, at);
    if (pendingResolution) {
      return Object.freeze({
        fired: false,
        reason: pendingResolution.state === "awaiting-boot-evidence" ? "reboot-pending" : "boot-evidence-resolved",
        resolution: pendingResolution.state,
        occurrence: pendingResolution.occurrence,
      });
    }

    if (!loaded.schedule.enabled) {
      return Object.freeze({ fired: false, reason: "disabled" });
    }
    if (activation !== true) {
      // La configuration seule ne suffit pas : une autorisation distincte est
      // nécessaire pour armer un redémarrage réel.
      return Object.freeze({ fired: false, reason: "activation-required" });
    }

    const windowStart = state.lastCheckedAt ? new Date(state.lastCheckedAt) : at;
    if (Number.isNaN(windowStart.getTime())) {
      throw failure("REBOOT_SCHEDULE_STORE_DEGRADED", "Dernier contrôle invalide");
    }
    const occurrence = nextOccurrenceAt(loaded.schedule, windowStart);
    if (!occurrence || occurrence.instant.getTime() > at.getTime()) {
      state.lastCheckedAt = at.toISOString();
      persist(loaded.schedule, state);
      return Object.freeze({
        fired: false,
        reason: "not-due",
        nextOccurrence: occurrence ? occurrence.scheduledFor : null,
      });
    }

    const alreadyHandled = state.lastFiredOccurrence === occurrence.key
      || state.results.some((result) => result.occurrence === occurrence.key && result.deviceId === deviceId);
    if (alreadyHandled) {
      state.lastCheckedAt = at.toISOString();
      persist(loaded.schedule, state);
      return Object.freeze({ fired: false, reason: "already-handled", occurrence: occurrence.key });
    }

    const expiresAt = occurrence.instant.getTime() + ttlMs;
    if (at.getTime() >= expiresAt) {
      // Appareil éteint/absent au moment prévu : jamais de rattrapage.
      recordResult(state, {
        deviceId,
        occurrence: occurrence.key,
        scheduledFor: occurrence.scheduledFor,
        state: "missed",
        code: "REBOOT_SCHEDULE_MISSED",
        recordedAt: at.toISOString(),
      });
      state.lastFiredOccurrence = occurrence.key;
      state.lastCheckedAt = at.toISOString();
      persist(loaded.schedule, state);
      return Object.freeze({ fired: false, reason: "missed", occurrence: occurrence.key });
    }

    // Sans baseline bootId valide, la preuve post-boot est impossible : le
    // dispatch est refusé et l'occurrence close sans appel privilégié.
    const rawBaselineBootId = readBootId();
    if (!isBootId(rawBaselineBootId)) {
      const code = "REBOOT_SCHEDULE_BOOT_ID_UNAVAILABLE";
      recordResult(state, {
        deviceId,
        occurrence: occurrence.key,
        scheduledFor: occurrence.scheduledFor,
        state: "failed",
        code,
        bootIdBefore: null,
        recordedAt: at.toISOString(),
      });
      state.lastFiredOccurrence = occurrence.key;
      state.lastCheckedAt = at.toISOString();
      persist(loaded.schedule, state);
      return Object.freeze({ fired: false, reason: "boot-id-unavailable", code, occurrence: occurrence.key });
    }

    const baselineBootId = rawBaselineBootId.trim().toLowerCase();
    const intent = {
      intentId: createId(),
      deviceId,
      occurrence: occurrence.key,
      scheduledFor: occurrence.scheduledFor,
      expiresAt: new Date(expiresAt).toISOString(),
      baselineBootId,
      state: "dispatching",
      dispatchedAt: null,
    };
    state.pending = intent;
    state.lastCheckedAt = at.toISOString();
    // Écriture durable AVANT l'effet privilégié : un crash entre les deux ne
    // peut pas produire un rejeu silencieux.
    persist(loaded.schedule, state);

    try {
      const result = await guard.run();
      if (!result || result.ok !== true || result.accepted !== true) {
        throw failure(result?.code || "REBOOT_REQUEST_FAILED", "Demande de reboot refusée");
      }
    } catch (error) {
      const code = error?.code || "REBOOT_REQUEST_FAILED";
      recordResult(state, {
        deviceId,
        occurrence: occurrence.key,
        scheduledFor: occurrence.scheduledFor,
        state: "failed",
        code,
        bootIdBefore: baselineBootId,
        recordedAt: instant().toISOString(),
      });
      state.pending = null;
      state.lastFiredOccurrence = occurrence.key;
      persist(loaded.schedule, state);
      return Object.freeze({ fired: false, reason: "reboot-refused", code, occurrence: occurrence.key });
    }

    state.pending = {
      ...state.pending,
      state: "dispatched",
      dispatchedAt: instant().toISOString(),
    };
    recordResult(state, {
      deviceId,
      occurrence: occurrence.key,
      scheduledFor: occurrence.scheduledFor,
      state: "dispatched",
      bootIdBefore: baselineBootId,
      recordedAt: instant().toISOString(),
    });
    state.lastFiredOccurrence = occurrence.key;
    persist(loaded.schedule, state);
    return Object.freeze({ fired: true, occurrence: occurrence.key, intentId: intent.intentId });
  }

  async function tick() {
    if (running) return Object.freeze({ fired: false, reason: "busy" });
    running = true;
    try {
      return await runTick();
    } finally {
      running = false;
    }
  }

  /**
   * Persiste une nouvelle configuration et remet la fenêtre de contrôle à
   * l'instant courant : activer une planification ne déclenche jamais une
   * occurrence déjà passée.
   */
  function setSchedule(schedule, at = instant()) {
    const loaded = loadOrFail();
    const state = cloneState(loaded.state);
    state.lastCheckedAt = at.toISOString();
    return persist(schedule, state);
  }

  function getStatus() {
    const loaded = store.load();
    return Object.freeze({
      degraded: loaded.degraded === true,
      schedule: loaded.schedule,
      state: loaded.state,
    });
  }

  function start() {
    if (timer) return;
    // À l'armement, la fenêtre repart de maintenant : aucune occurrence
    // antérieure à l'activation n'est rattrapée.
    try {
      const loaded = store.load();
      if (!loaded.degraded && loaded.schedule.enabled) setSchedule(loaded.schedule, instant());
    } catch (error) {
      logger.error("[RESTART] Initialisation de la fenêtre impossible:", error?.code || error?.message);
    }
    Promise.resolve()
      .then(() => initialize())
      .catch((error) => logger.error("[RESTART] Résolution de preuve impossible:", error?.code || error?.message));
    timer = setIntervalImpl(() => {
      tick().catch((error) => logger.error("[RESTART] Cycle de planification en erreur:", error?.code || error?.message));
    }, intervalMs);
    if (typeof timer?.unref === "function") timer.unref();
    tick().catch((error) => logger.error("[RESTART] Cycle de planification en erreur:", error?.code || error?.message));
  }

  function stop() {
    if (!timer) return;
    clearIntervalImpl(timer);
    timer = null;
  }

  return Object.freeze({
    initialize,
    tick,
    setSchedule,
    getStatus,
    start,
    stop,
    isRunning: () => timer !== null,
  });
}

module.exports = { DEFAULT_TTL_MS, createRestartScheduler };
