"use strict";

// Planification du redémarrage programmable ServerCOM.
//
// Module pur : aucune horloge, aucun accès système. L'instant « après » est
// toujours injecté pour rendre les calculs testables sans attendre.
//
// Politique de fuseau, explicite et stable :
// - toute planification porte un fuseau IANA explicite, jamais le fuseau
//   implicite du processus ;
// - heure locale inexistante (passage à l'heure d'été) : l'occurrence est
//   décalée vers l'avant de la durée du saut (02:30 -> 03:30), une seule fois ;
// - heure locale ambiguë (retour à l'heure d'hiver) : la première occurrence
//   est retenue, donc jamais deux déclenchements pour la même heure murale ;
// - mensuel dont le jour est absent d'un mois : ce mois est sauté, la
//   prochaine occurrence est le mois suivant qui contient ce jour (31 -> mai,
//   juillet, août, octobre, décembre). Aucun rattrapage.

const FREQUENCIES = Object.freeze(["daily", "weekly", "monthly"]);
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SCHEDULE_KEYS = Object.freeze(["enabled", "frequency", "time", "timeZone", "weekday", "dayOfMonth"]);
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MAX_DAYS_LOOKAHEAD = 800;

function invalid(message) {
  const error = new Error(message);
  error.code = "REBOOT_SCHEDULE_INVALID";
  return error;
}

function defaultRestartSchedule() {
  return Object.freeze({
    enabled: false,
    frequency: "daily",
    time: "03:00",
    timeZone: "UTC",
  });
}

function normalizeTimeZone(value) {
  if (typeof value !== "string" || value.trim() === "") throw invalid("fuseau horaire requis");
  const timeZone = value.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
  } catch (_error) {
    throw invalid("fuseau horaire IANA invalide");
  }
  return timeZone;
}

function normalizeTime(value) {
  if (typeof value !== "string") throw invalid("heure requise au format HH:MM");
  const match = TIME_PATTERN.exec(value);
  if (!match) throw invalid("heure invalide : HH:MM attendu");
  return { text: value, hour: Number(match[1]), minute: Number(match[2]) };
}

function validateRestartSchedule(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw invalid("planification invalide");
  }
  for (const key of Object.keys(input)) {
    if (!SCHEDULE_KEYS.includes(key)) throw invalid(`champ de planification inconnu : ${key}`);
  }
  if (typeof input.enabled !== "boolean") throw invalid("champ enabled booléen requis");
  if (!FREQUENCIES.includes(input.frequency)) {
    throw invalid("fréquence invalide : daily, weekly ou monthly attendu");
  }
  const time = normalizeTime(input.time);
  const timeZone = normalizeTimeZone(input.timeZone);

  const schedule = {
    enabled: input.enabled,
    frequency: input.frequency,
    time: time.text,
    timeZone,
  };

  if (input.frequency === "weekly") {
    if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) {
      throw invalid("jour de semaine invalide : entier 0 (dimanche) à 6");
    }
    schedule.weekday = input.weekday;
  } else if (input.weekday !== undefined) {
    throw invalid("weekday interdit hors planification hebdomadaire");
  }

  if (input.frequency === "monthly") {
    if (!Number.isInteger(input.dayOfMonth) || input.dayOfMonth < 1 || input.dayOfMonth > 31) {
      throw invalid("jour du mois invalide : entier 1 à 31");
    }
    schedule.dayOfMonth = input.dayOfMonth;
  } else if (input.dayOfMonth !== undefined) {
    throw invalid("dayOfMonth interdit hors planification mensuelle");
  }

  return Object.freeze(schedule);
}

function timeZoneFormatter(timeZone) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function localParts(instant, timeZone) {
  const fields = {};
  for (const part of timeZoneFormatter(timeZone).formatToParts(instant)) {
    if (part.type !== "literal") fields[part.type] = part.value;
  }
  return {
    year: Number(fields.year),
    month: Number(fields.month),
    day: Number(fields.day),
    hour: Number(fields.hour),
    minute: Number(fields.minute),
    second: Number(fields.second),
  };
}

function offsetMilliseconds(instant, timeZone) {
  const parts = localParts(instant, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - instant.getTime();
}

// Convertit une heure murale locale en instant UTC. Les deux décalages
// encadrant la date (avant/après) suffisent : les transitions DST sont
// séparées de plus de 48 h dans tous les fuseaux IANA courants.
function zonedWallTimeToInstant({ year, month, day, hour, minute }, timeZone) {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const offsetBefore = offsetMilliseconds(new Date(wallAsUtc - 26 * HOUR_MS), timeZone);
  const offsetAfter = offsetMilliseconds(new Date(wallAsUtc + 26 * HOUR_MS), timeZone);

  if (offsetBefore === offsetAfter) {
    return new Date(wallAsUtc - offsetBefore);
  }

  const candidates = [offsetBefore, offsetAfter]
    .map((offset) => new Date(wallAsUtc - offset))
    .filter((candidate) => {
      const parts = localParts(candidate, timeZone);
      return parts.year === year && parts.month === month && parts.day === day
        && parts.hour === hour && parts.minute === minute;
    })
    .sort((left, right) => left.getTime() - right.getTime());

  // Ambiguïté (retour à l'heure d'hiver) : la plus ancienne occurrence gagne.
  if (candidates.length > 0) return candidates[0];

  // Heure locale inexistante (saut d'heure d'été) : décalage vers l'avant de
  // la durée du saut, ce qui donne la première heure murale valide suivante.
  const gap = offsetAfter - offsetBefore;
  return new Date(wallAsUtc + gap - offsetAfter);
}

function addCalendarDays(calendarDate, days) {
  const shifted = new Date(Date.UTC(calendarDate.year, calendarDate.month - 1, calendarDate.day) + days * DAY_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function matchesFrequency(schedule, calendarDate) {
  if (schedule.frequency === "daily") return true;
  const weekday = new Date(Date.UTC(calendarDate.year, calendarDate.month - 1, calendarDate.day)).getUTCDay();
  if (schedule.frequency === "weekly") return weekday === schedule.weekday;
  return calendarDate.day === schedule.dayOfMonth;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function occurrenceKey(schedule, calendarDate) {
  return [
    schedule.frequency,
    `${calendarDate.year}-${pad(calendarDate.month)}-${pad(calendarDate.day)}`,
    schedule.time,
  ].join(":");
}

/**
 * Prochaine occurrence strictement postérieure à `after`.
 * Retourne null si la planification est désactivée.
 */
function nextOccurrenceAt(schedule, after) {
  const normalized = validateRestartSchedule(schedule);
  if (!normalized.enabled) return null;
  if (!(after instanceof Date) || Number.isNaN(after.getTime())) {
    throw invalid("instant de référence invalide");
  }

  const [hour, minute] = normalized.time.split(":").map(Number);
  const start = localParts(after, normalized.timeZone);
  const startDate = { year: start.year, month: start.month, day: start.day };

  for (let index = 0; index <= MAX_DAYS_LOOKAHEAD; index += 1) {
    const calendarDate = addCalendarDays(startDate, index);
    if (!matchesFrequency(normalized, calendarDate)) continue;
    const instant = zonedWallTimeToInstant({ ...calendarDate, hour, minute }, normalized.timeZone);
    if (instant.getTime() > after.getTime()) {
      return Object.freeze({
        instant,
        key: occurrenceKey(normalized, calendarDate),
        scheduledFor: instant.toISOString(),
        wallTime: `${calendarDate.year}-${pad(calendarDate.month)}-${pad(calendarDate.day)}T${normalized.time}`,
        timeZone: normalized.timeZone,
      });
    }
  }
  return null;
}

module.exports = {
  FREQUENCIES,
  defaultRestartSchedule,
  validateRestartSchedule,
  nextOccurrenceAt,
  zonedWallTimeToInstant,
  localParts,
};
