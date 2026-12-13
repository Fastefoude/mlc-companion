import test from 'node:test'
import assert from 'node:assert/strict'
import { loadAgentConfiguration } from '../src/configuration.mjs'

function createFilesystem({ content, mode = 0o640, uid = 0, gid = 4242 }) {
  return {
    lstatSync(path) {
      assert.equal(path, '/etc/mlc-agent/agent.json')
      return {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode,
        uid,
        gid,
      }
    },
    readFileSync(path, encoding) {
      assert.equal(path, '/etc/mlc-agent/agent.json')
      assert.equal(encoding, 'utf8')
      return content
    },
  }
}

test('loadAgentConfiguration accepte un document v1 root:mlc-agent non secret et retourne sa forme canonique', () => {
  const configuration = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        central: { baseUrl: 'https://mlc-central.example.invalid/' },
        device: { publicId: 'mlc-device-001' },
      }),
    }),
    expectedGroupId: 4242,
  })

  assert.deepEqual(configuration, {
    formatVersion: 1,
    enabled: true,
    rebootEnabled: true,
    realtimeVariablesIntervalMs: 30_000,
    central: { baseUrl: 'https://mlc-central.example.invalid' },
    device: { publicId: 'mlc-device-001' },
  })
  assert.ok(Object.isFrozen(configuration))
  assert.ok(Object.isFrozen(configuration.central))
  assert.ok(Object.isFrozen(configuration.device))
})

test('loadAgentConfiguration accepte une configuration sans device : le publicId vient de l enrôlement', () => {
  const configuration = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({
        formatVersion: 1,
        enabled: false,
        central: { baseUrl: 'https://mlc-central.invalid' },
      }),
    }),
    expectedGroupId: 4242,
  })

  assert.deepEqual(configuration, {
    formatVersion: 1,
    enabled: false,
    rebootEnabled: true,
    realtimeVariablesIntervalMs: 30_000,
    central: { baseUrl: 'https://mlc-central.invalid' },
    device: null,
  })
  assert.ok(Object.isFrozen(configuration))
})

test('loadAgentConfiguration refuse un device malformé même facultatif', () => {
  const invalid = [
    { publicId: '' },
    { publicId: 'a'.repeat(129) },
    { publicId: 'clé-accentuée' },
    { publicId: 'ok', extra: 'interdit' },
    {},
  ]
  for (const device of invalid) {
    assert.throws(() => loadAgentConfiguration({
      filesystem: createFilesystem({
        content: JSON.stringify({
          formatVersion: 1,
          enabled: true,
          central: { baseUrl: 'https://mlc-central.example.invalid' },
          device,
        }),
      }),
      expectedGroupId: 4242,
    }), { code: 'MLC_AGENT_CONFIGURATION_UNAVAILABLE' })
  }
})

test('loadAgentConfiguration refuse une clé racine inconnue', () => {
  assert.throws(() => loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        central: { baseUrl: 'https://mlc-central.example.invalid' },
        bootstrap: 'interdit',
      }),
    }),
    expectedGroupId: 4242,
  }), { code: 'MLC_AGENT_CONFIGURATION_UNAVAILABLE' })
})

test('loadAgentConfiguration accepte rebootEnabled booléen et le propage gelé', () => {
  const configuration = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        rebootEnabled: true,
        central: { baseUrl: 'https://mlc-central.example.invalid' },
      }),
    }),
    expectedGroupId: 4242,
  })

  assert.equal(configuration.rebootEnabled, true)
  assert.ok(Object.isFrozen(configuration))
})

test('loadAgentConfiguration accepte realtimeVariablesIntervalMs borné et applique 30 secondes par défaut', () => {
  const defaults = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({ formatVersion: 1, enabled: true, central: { baseUrl: 'https://mlc-central.example.invalid' } }),
    }),
    expectedGroupId: 4242,
  })
  assert.equal(defaults.realtimeVariablesIntervalMs, 30_000)

  const configured = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({ formatVersion: 1, enabled: true, realtimeVariablesIntervalMs: 12_000, central: { baseUrl: 'https://mlc-central.example.invalid' } }),
    }),
    expectedGroupId: 4242,
  })
  assert.equal(configured.realtimeVariablesIntervalMs, 12_000)
  assert.ok(Object.isFrozen(configured))

  for (const interval of [0, -1, 999, 300_001, 1.5, '12000', null]) {
    assert.throws(() => loadAgentConfiguration({
      filesystem: createFilesystem({
        content: JSON.stringify({ formatVersion: 1, enabled: true, realtimeVariablesIntervalMs: interval, central: { baseUrl: 'https://mlc-central.example.invalid' } }),
      }),
      expectedGroupId: 4242,
    }), { code: 'MLC_AGENT_CONFIGURATION_UNAVAILABLE' }, `intervalle refusé attendu: ${JSON.stringify(interval)}`)
  }
})

test('loadAgentConfiguration refuse rebootEnabled non booléen et applique true par défaut', () => {
  for (const rebootEnabled of ['true', 1, null, {}, [], 'false']) {
    assert.throws(() => loadAgentConfiguration({
      filesystem: createFilesystem({
        content: JSON.stringify({
          formatVersion: 1,
          enabled: true,
          rebootEnabled,
          central: { baseUrl: 'https://mlc-central.example.invalid' },
        }),
      }),
      expectedGroupId: 4242,
    }), { code: 'MLC_AGENT_CONFIGURATION_UNAVAILABLE' }, `rebootEnabled refusé attendu: ${JSON.stringify(rebootEnabled)}`)
  }

  const byDefault = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        central: { baseUrl: 'https://mlc-central.example.invalid' },
      }),
    }),
    expectedGroupId: 4242,
  })
  assert.equal(byDefault.rebootEnabled, true)

  const explicitlyClosed = loadAgentConfiguration({
    filesystem: createFilesystem({
      content: JSON.stringify({
        formatVersion: 1,
        enabled: true,
        rebootEnabled: false,
        central: { baseUrl: 'https://mlc-central.example.invalid' },
      }),
    }),
    expectedGroupId: 4242,
  })
  assert.equal(explicitlyClosed.rebootEnabled, false)
})
