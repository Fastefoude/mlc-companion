"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  defaultRestartSchedule,
  validateRestartSchedule,
  nextOccurrenceAt,
  localParts,
} = require("../src/restart/schedule");

const paris = (overrides) => ({
  enabled: true,
  frequency: "daily",
  time: "03:00",
  timeZone: "Europe/Paris",
  ...overrides,
});

test("la planification par défaut est désactivée et ne produit aucune occurrence", () => {
  const schedule = defaultRestartSchedule();
  assert.equal(schedule.enabled, false);
  assert.equal(validateRestartSchedule(schedule).enabled, false);
  assert.equal(nextOccurrenceAt(schedule, new Date("2026-12-08T00:00:00Z")), null);
});

test("quotidien calcule l'heure murale dans le fuseau explicite (heure d'hiver)", () => {
  const occurrence = nextOccurrenceAt(paris(), new Date("2026-12-08T01:00:00Z"));
  assert.equal(occurrence.instant.toISOString(), "2026-12-08T02:00:00.000Z");
  assert.equal(occurrence.key, "daily:2026-12-08:03:00");
  assert.deepEqual(localParts(occurrence.instant, "Europe/Paris"), {
    year: 2026, month: 12, day: 8, hour: 3, minute: 0, second: 0,
  });
});

test("quotidien depuis l'instant exact vise le lendemain sans doublon", () => {
  const occurrence = nextOccurrenceAt(paris(), new Date("2026-12-08T02:00:00Z"));
  assert.equal(occurrence.instant.toISOString(), "2026-12-09T02:00:00.000Z");
  assert.equal(occurrence.key, "daily:2026-12-09:03:00");
});

test("hebdomadaire honore le jour de semaine choisi", () => {
  // Mardi 8 décembre 2026 ; jour demandé : mercredi (3).
  const occurrence = nextOccurrenceAt(paris({ frequency: "weekly", weekday: 3 }), new Date("2026-12-08T12:00:00Z"));
  assert.equal(occurrence.instant.toISOString(), "2026-12-09T02:00:00.000Z");
  assert.equal(occurrence.key, "weekly:2026-12-09:03:00");
});

test("mensuel saute les mois qui ne contiennent pas le jour demandé", () => {
  const schedule = paris({ frequency: "monthly", dayOfMonth: 31 });
  const afterApril = nextOccurrenceAt(schedule, new Date("2026-04-01T00:00:00Z"));
  assert.equal(afterApril.instant.toISOString(), "2026-05-31T01:00:00.000Z");
  assert.equal(afterApril.key, "monthly:2026-05-31:03:00");

  // Après le 31 janvier, février et avril sont sautés : mars est la prochaine
  // occurrence qui contient le 31.
  const afterJanuary = nextOccurrenceAt(schedule, new Date("2026-01-31T02:00:00Z"));
  assert.equal(afterJanuary.instant.toISOString(), "2026-03-31T01:00:00.000Z");
});

test("le passage à l'heure d'été décale l'heure inexistante une seule fois", () => {
  // En Europe/Paris, le 29 mars 2026 à 02:30 n'existe pas : 02:00 -> 03:00.
  // Politique : 02:30 est décalé à 03:30 locale, soit 01:30Z.
  const occurrence = nextOccurrenceAt(paris({ time: "02:30" }), new Date("2026-03-28T12:00:00Z"));
  assert.equal(occurrence.instant.toISOString(), "2026-03-29T01:30:00.000Z");
  assert.deepEqual(localParts(occurrence.instant, "Europe/Paris"), {
    year: 2026, month: 3, day: 29, hour: 3, minute: 30, second: 0,
  });
});

test("le retour à l'heure d'hiver ne déclenche qu'une fois l'heure ambiguë", () => {
  // 02:30 existe deux fois le 25 octobre 2026 : la première (CEST) gagne.
  const schedule = paris({ time: "02:30" });
  const first = nextOccurrenceAt(schedule, new Date("2026-10-24T12:00:00Z"));
  assert.equal(first.instant.toISOString(), "2026-10-25T00:30:00.000Z");

  // Après la seconde 02:30 (CET), aucune seconde exécution le même jour :
  // la prochaine occurrence est le lendemain.
  const second = nextOccurrenceAt(schedule, new Date("2026-10-25T00:45:00Z"));
  assert.equal(second.instant.toISOString(), "2026-10-26T01:30:00.000Z");
  assert.equal(second.key, "daily:2026-10-26:02:30");
});

test("les planifications invalides sont refusées avant toute persistance", () => {
  const cases = [
    [{ ...paris(), frequency: "hourly" }, /fréquence invalide/],
    [{ ...paris(), time: "24:00" }, /heure invalide/],
    [{ ...paris(), time: "03:60" }, /heure invalide/],
    [{ ...paris(), time: "3:00" }, /heure invalide/],
    [{ ...paris(), timeZone: "Mars/Olympus" }, /fuseau horaire IANA invalide/],
    [{ ...paris(), timeZone: "" }, /fuseau horaire requis/],
    [{ ...paris({ frequency: "weekly" }) }, /jour de semaine invalide/],
    [{ ...paris({ frequency: "weekly", weekday: 7 }) }, /jour de semaine invalide/],
    [{ ...paris({ frequency: "weekly", weekday: 1.5 }) }, /jour de semaine invalide/],
    [{ ...paris({ frequency: "monthly" }) }, /jour du mois invalide/],
    [{ ...paris({ frequency: "monthly", dayOfMonth: 0 }) }, /jour du mois invalide/],
    [{ ...paris({ frequency: "monthly", dayOfMonth: 32 }) }, /jour du mois invalide/],
    [{ ...paris({ frequency: "daily", weekday: 1 }) }, /weekday interdit/],
    [{ ...paris({ dayOfMonth: 12 }) }, /dayOfMonth interdit/],
    [{ ...paris(), enabled: "true" }, /enabled booléen requis/],
    [{ ...paris(), extra: true }, /champ de planification inconnu/],
    [null, /planification invalide/],
  ];
  for (const [schedule, pattern] of cases) {
    assert.throws(() => validateRestartSchedule(schedule), pattern);
  }
});

test("le calcul refuse un instant de référence invalide", () => {
  assert.throws(() => nextOccurrenceAt(paris(), new Date(Number.NaN)), /instant de référence invalide/);
});
