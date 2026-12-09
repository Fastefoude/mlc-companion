import test from 'node:test'
import assert from 'node:assert/strict'

import { createPrivilegedClient } from '../src/privileged-client.mjs'

const STAGING = '/var/lib/mlc-agent/staging'
const OPERATION_ID = '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111'
const ARTIFACT = `${STAGING}/artifact-${OPERATION_ID}`
const SHA256 = 'b'.repeat(64)
const NOW = new Date('2026-11-29T10:00:00.000Z')
const LEASE = '2026-11-29T10:05:00.000Z'
const EXECUTABLE = '/usr/local/sbin/mlc-centralctl'

function harness({ stdout, exitError = null, now = NOW } = {}) {
  const calls = []
  const client = createPrivilegedClient({
    stagingDirectory: STAGING,
    now: () => now,
    run: async (file, args, options) => {
      calls.push({ file, args, options })
      if (exitError) throw exitError
      return { stdout: stdout ?? JSON.stringify({
        status: 'ok',
        operationId: OPERATION_ID,
        sha256: SHA256,
        checkedAt: '2026-11-29T10:00:01.000Z',
      }), stderr: '' }
    },
  })
  return { client, calls }
}

const request = (overrides = {}) => ({
  operationId: OPERATION_ID,
  artifactPath: ARTIFACT,
  sha256: SHA256,
  leaseExpiresAt: LEASE,
  ...overrides,
})

test('appelle le helper avec un argv fermé, sans shell et un environnement minimal', async () => {
  const { client, calls } = harness()

  const result = await client.runPrecheck(request())

  assert.deepEqual(result, {
    command: 'precheck',
    operationId: OPERATION_ID,
    sha256: SHA256,
    checkedAt: '2026-11-29T10:00:01.000Z',
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, EXECUTABLE)
  assert.deepEqual(calls[0].args, [
    'precheck',
    '--operation-id', OPERATION_ID,
    '--artifact', ARTIFACT,
    '--sha256', SHA256,
    '--lease-expires-at', LEASE,
  ])
  assert.equal(calls[0].options.shell, false)
  assert.equal(calls[0].options.timeout, 60_000)
  assert.deepEqual(Object.keys(calls[0].options.env).sort(), ['LANG', 'PATH'])
})

test('refuse une demande hors contrat avant toute exécution', async () => {
  const { client, calls } = harness()

  const invalid = [
    request({ operationId: 'abc' }),
    request({ assetPath: ARTIFACT, artifactPath: '/tmp/artifact-' + OPERATION_ID }),
    request({ artifactPath: `${STAGING}/artifact-autre` }),
    request({ artifactPath: `${STAGING}/../identity/private-key.pem` }),
    request({ sha256: 'b'.repeat(63) }),
    request({ sha256: 'B'.repeat(64) }),
    request({ leaseExpiresAt: '2026-11-29' }),
  ]
  for (const candidate of invalid) {
    await assert.rejects(client.runPrecheck(candidate), { code: 'MLC_AGENT_PRIVILEGED_UNAVAILABLE' })
  }
  assert.equal(calls.length, 0)
})

test('refuse une lease expirée ou échue avant l exécution', async () => {
  const { client, calls } = harness({ now: new Date('2026-11-29T10:06:00.000Z') })

  await assert.rejects(client.runPrecheck(request()), { code: 'MLC_AGENT_PRIVILEGED_LEASE_EXPIRED' })
  assert.equal(calls.length, 0)
})

test('n accepte qu une sortie stricte conforme à la demande', async () => {
  const invalidOutputs = [
    'pas du json',
    JSON.stringify({ status: 'echec', operationId: OPERATION_ID, sha256: SHA256, checkedAt: '2026-11-29T10:00:01.000Z' }),
    JSON.stringify({ status: 'ok', operationId: '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a2222', sha256: SHA256, checkedAt: '2026-11-29T10:00:01.000Z' }),
    JSON.stringify({ status: 'ok', operationId: OPERATION_ID, sha256: 'c'.repeat(64), checkedAt: '2026-11-29T10:00:01.000Z' }),
    JSON.stringify({ status: 'ok', operationId: OPERATION_ID, sha256: SHA256 }),
    JSON.stringify({ status: 'ok', operationId: OPERATION_ID, sha256: SHA256, checkedAt: 'hier', extra: true }),
  ]
  for (const stdout of invalidOutputs) {
    const { client } = harness({ stdout })
    await assert.rejects(client.runPrecheck(request()), { code: 'MLC_AGENT_PRIVILEGED_UNAVAILABLE' })
  }
})

test('expurge un échec d exécution sans fuite de sortie d erreur', async () => {
  const failure = Object.assign(new Error('mlc-centralctl: refus root attendu'), {
    code: 1,
    stderr: 'segment fault: /var/lib/mlc-agent/identity/private-key.pem',
  })
  const { client } = harness({ exitError: failure })

  await assert.rejects(client.runPrecheck(request()), (error) => {
    assert.equal(error.code, 'MLC_AGENT_PRIVILEGED_UNAVAILABLE')
    assert.equal(error.message, 'Exécution privilégiée mlc-agent indisponible.')
    assert.equal(JSON.stringify(error).includes('private-key'), false)
    return true
  })
})

test('refuse un exécutable hors chemin canonique', async () => {
  for (const executable of ['/usr/bin/mlc-centralctl', '/usr/local/sbin/autre', 'mlc-centralctl', '']) {
    assert.throws(() => createPrivilegedClient({ executable, stagingDirectory: STAGING }), {
      code: 'MLC_AGENT_PRIVILEGED_UNAVAILABLE',
    })
  }
  assert.throws(() => createPrivilegedClient({ stagingDirectory: '/tmp' }), {
    code: 'MLC_AGENT_PRIVILEGED_UNAVAILABLE',
  })
})
