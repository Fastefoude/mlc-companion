/**
 * Calcul de la prochaine occurrence d'un redémarrage périodique.
 *
 * - `weekly`  : dimanche suivant à l'heure demandée ;
 * - `monthly` : 1er du mois suivant à l'heure demandée ;
 * - `off`     : aucun redémarrage.
 *
 * Fonction pure : la date « maintenant » est injectée pour être testable sans
 * attendre une semaine.
 */
export const RESTART_SCHEDULES = Object.freeze(['off', 'weekly', 'monthly'])

export function parseRestartTime(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error('MLC_RESTART_TIME doit être au format HH:MM.')
  }
  const [hour, minute] = value.split(':').map(Number)
  return { hour, minute }
}

export function nextRestartAt({ schedule, time = '03:00', now }) {
  if (!RESTART_SCHEDULES.includes(schedule)) {
    throw new Error(`planification inconnue: ${schedule}`)
  }
  if (schedule === 'off') return null
  const { hour, minute } = parseRestartTime(time)
  const reference = new Date(now)

  if (schedule === 'weekly') {
    const candidate = new Date(reference)
    candidate.setHours(hour, minute, 0, 0)
    // Dimanche = 0. Si le créneau du jour est déjà passé, on saute d'une semaine.
    let deltaDays = (7 - candidate.getDay()) % 7
    if (deltaDays === 0 && candidate.getTime() <= reference.getTime()) deltaDays = 7
    candidate.setDate(candidate.getDate() + deltaDays)
    return candidate
  }

  const candidate = new Date(reference)
  candidate.setHours(hour, minute, 0, 0)
  candidate.setDate(1)
  candidate.setMonth(candidate.getMonth() + 1)
  return candidate
}
