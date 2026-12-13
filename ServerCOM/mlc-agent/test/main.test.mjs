import test from 'node:test'
import assert from 'node:assert/strict'

import { createMain } from '../src/main.mjs'

const CONFIGURATION = Object.freeze({
  formatVersion: 1,
  enabled: true,
  device: Object.freeze({ publicId: 'mlc-agent-0001' }),
  central: Object.freeze({ baseUrl: 'https://central.example.test' }),
})

function harness({ configuration = CONFIGURATION, startThrows = false, stopThrows = false } = {}) {
  const calls = []
  const logs = []
  const main = createMain({
    loadConfiguration: async () => {
      calls.push('loadConfiguration')
      return configuration
    },
    createRuntime: ({ configuration: injected, intervalMs }) => {
      calls.push(['createRuntime', injected.enabled, intervalMs])
      return {
        async start() {
          calls.push('start')
          if (startThrows) throw Object.assign(new Error('start'), { code: 'MLC_AGENT_RUNTIME_UNAVAILABLE' })
          return { state: 'idle' }
        },
        async stop() {
          calls.push('stop')
          if (stopThrows) throw Object.assign(new Error('stop'), { code: 'MLC_AGENT_RUNTIME_UNAVAILABLE' })
          return { state: 'stopped' }
        },
      }
    },
    logger: { info: (event) => logs.push(event) },
  })
  return { main, calls, logs }
}

test('la composition par défaut de createMain démarre réellement avec une configuration sans device', async () => {
  const configuration = Object.freeze({
    formatVersion: 1,
    enabled: false,
    central: Object.freeze({ baseUrl: 'https://mlc-central.invalid' }),
    device: null,
  })
  const main = createMain({
    loadConfiguration: async () => configuration,
  })

  // Le runtime par défaut ne doit pas relire le fichier : ici il n'existe pas
  // et le démarrage doit aboutir à un état normalisé, pas à un échec.
  const outcome = await main.start()
  assert.equal(outcome.state, 'disabled')
  assert.deepEqual(outcome.configuration, {
    enabled: false,
    central: { baseUrl: 'https://mlc-central.invalid' },
    device: null,
  })
  await main.stop()
})

test('le point d entrée charge la configuration puis démarre le runtime une seule fois', async () => {
  const { main, calls } = harness()
  const outcome = await main.start()

  assert.deepEqual(calls, ['loadConfiguration', ['createRuntime', true, undefined], 'start'])
  assert.deepEqual(outcome, { state: 'idle' })
})

test('le point d entrée propage la cadence realtime validée au runtime', async () => {
  const configuration = Object.freeze({ ...CONFIGURATION, realtimeVariablesIntervalMs: 12_000 })
  const { main, calls } = harness({ configuration })

  await main.start()
  assert.deepEqual(calls, ['loadConfiguration', ['createRuntime', true, 12_000], 'start'])
})

test('le point d entrée démarre le runtime même lorsque la configuration désactive l agent', async () => {
  const disabled = Object.freeze({ ...CONFIGURATION, enabled: false })
  const { main, calls } = harness({ configuration: disabled })

  await main.start()
  assert.deepEqual(calls, ['loadConfiguration', ['createRuntime', false, undefined], 'start'])
})

test('le point d entrée expurge un échec de démarrage et sort en erreur', async () => {
  const { main, logs } = harness({ startThrows: true })

  await assert.rejects(main.start(), (error) => {
    assert.equal(error.code, 'MLC_AGENT_MAIN_UNAVAILABLE')
    assert.equal(error.message, 'Démarrage mlc-agent indisponible.')
    return true
  })
  assert.deepEqual(logs, [], 'aucun événement de succès ne doit être journalisé')
})

test('le point d entrée expurge un échec de chargement de configuration sans démarrer le runtime', async () => {
  const calls = []
  const main = createMain({
    loadConfiguration: async () => {
      calls.push('loadConfiguration')
      throw Object.assign(new Error('config'), { code: 'MLC_AGENT_CONFIGURATION_UNAVAILABLE' })
    },
    createRuntime: () => {
      calls.push('createRuntime')
      return { async start() {}, async stop() {} }
    },
    logger: { info: () => {} },
  })

  await assert.rejects(main.start(), { code: 'MLC_AGENT_MAIN_UNAVAILABLE' })
  assert.deepEqual(calls, ['loadConfiguration'])
})

test('le point d entrée arrête le runtime une seule fois même si l arrêt est redemandé', async () => {
  const { main, calls } = harness()
  await main.start()

  await main.stop()
  await main.stop()

  assert.deepEqual(calls.filter((entry) => entry === 'stop').length, 1)
})

test('le point d entrée refuse une composition incomplète', () => {
  for (const options of [
    { loadConfiguration: async () => CONFIGURATION, createRuntime: () => ({}), logger: {} },
    { loadConfiguration: 'config', createRuntime: () => ({}), logger: { info: () => {} } },
    { loadConfiguration: async () => CONFIGURATION, createRuntime: () => ({}), logger: { info: 'x' } },
  ]) {
    assert.throws(() => createMain(options), { code: 'MLC_AGENT_MAIN_UNAVAILABLE' })
  }
})

test('le point d entrée refuse un runtime sans start ni stop au démarrage', async () => {
  const main = createMain({
    loadConfiguration: async () => CONFIGURATION,
    createRuntime: () => ({}),
    logger: { info: () => {} },
  })

  await assert.rejects(main.start(), { code: 'MLC_AGENT_MAIN_UNAVAILABLE' })
})
