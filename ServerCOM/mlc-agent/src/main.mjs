/**
 * Point d'entrée runtime de `mlc-agent` (ExecStart de l'unité systemd).
 *
 * Responsabilités volontairement minimales :
 *   1. lire la configuration non secrète ;
 *   2. composer le runtime (identité, enrôlement, boucle) ;
 *   3. démarrer une fois, s'arrêter proprement sur SIGTERM/SIGINT.
 *
 * Aucune capacité privilégiée, aucun shell, aucun accès réseau direct :
 * tout passe par les modules testés. Un échec est journalisé expurgé et
 * provoque un code de sortie non nul pour que systemd applique Restart=on-failure.
 */

import { loadAgentConfiguration } from './configuration.mjs'
import { createMlcAgentRuntime } from './runtime.mjs'

const UNAVAILABLE_MESSAGE = 'Démarrage mlc-agent indisponible.'

function unavailable() {
  const error = new Error(UNAVAILABLE_MESSAGE)
  error.code = 'MLC_AGENT_MAIN_UNAVAILABLE'
  return error
}

const defaultLogger = Object.freeze({
  info(event) {
    process.stdout.write(`${JSON.stringify({ ...event, at: new Date().toISOString() })}\n`)
  },
})

export function createMain({
  loadConfiguration = () => loadAgentConfiguration(),
  createRuntime = ({ configuration, intervalMs }) => createMlcAgentRuntime({ configuration, intervalMs }),
  logger = defaultLogger,
} = {}) {
  if (typeof loadConfiguration !== 'function'
    || typeof createRuntime !== 'function'
    || !logger || typeof logger.info !== 'function') throw unavailable()

  let runtime = null
  let stopped = false

  return Object.freeze({
    async start() {
      if (runtime !== null) return unavailable()

      let configuration
      try {
        configuration = await loadConfiguration()
      } catch {
        throw unavailable()
      }

      try {
        runtime = createRuntime({
          configuration,
          intervalMs: configuration.realtimeVariablesIntervalMs,
        })
      } catch {
        runtime = null
        throw unavailable()
      }
      if (!runtime || typeof runtime.start !== 'function' || typeof runtime.stop !== 'function') {
        runtime = null
        throw unavailable()
      }

      let outcome
      try {
        outcome = await runtime.start()
      } catch {
        throw unavailable()
      }

      logger.info({ event: 'mlc_agent.main_started' })
      return outcome
    },

    async stop() {
      if (runtime === null || stopped) return { state: 'stopped' }
      stopped = true
      const active = runtime
      try {
        const outcome = await active.stop()
        logger.info({ event: 'mlc_agent.main_stopped' })
        return outcome
      } catch {
        throw unavailable()
      } finally {
        runtime = null
      }
    },
  })
}

async function main() {
  const agent = createMain()
  let exitCode = 0

  const shutdown = async () => {
    try {
      await agent.stop()
    } catch {
      exitCode = 1
    }
  }

  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      shutdown().finally(() => process.exit(exitCode))
    })
  }

  try {
    await agent.start()
  } catch {
    defaultLogger.info({ event: 'mlc_agent.main_failed' })
    process.exitCode = 1
  }
}

const invokedDirectly = process.argv[1]
  && process.argv[1].endsWith('main.mjs')
if (invokedDirectly) await main()
