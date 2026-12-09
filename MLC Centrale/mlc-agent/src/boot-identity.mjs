import { readFile } from 'node:fs/promises'

const BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'
const BOOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function unavailable() {
  const error = new Error('Identifiant de démarrage mlc-agent indisponible.')
  error.code = 'MLC_AGENT_BOOT_ID_UNAVAILABLE'
  return error
}

/** Reads the Linux kernel boot identifier; it is not derived from wall-clock telemetry. */
export function createBootIdentity({ readText = (path) => readFile(path, 'utf8') } = {}) {
  if (typeof readText !== 'function') throw unavailable()
  return Object.freeze({
    async read() {
      try {
        const value = (await readText(BOOT_ID_PATH)).trim()
        if (!BOOT_ID.test(value)) throw unavailable()
        return value.toLowerCase()
      } catch (error) {
        if (error?.code === 'MLC_AGENT_BOOT_ID_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
