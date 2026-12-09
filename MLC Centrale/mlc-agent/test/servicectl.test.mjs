import test from 'node:test'
import assert from 'node:assert/strict'

import { runServiceCtl, UNIT_NAME } from '../helper/mlc-agent-servicectl.mjs'

const NOW = new Date('2030-01-15T11:55:00.000Z')
const FUTURE = '2030-01-15T12:30:00.000Z'
const PAST = '2030-01-15T11:00:00.000Z'

function harness({ argv = ['restart'], states = [], systemctlThrows = false } = {}) {
  const calls = []
  const written = []
  const helper = runServiceCtl({
    argv,
    now: () => NOW,
    listOperationStates: async () => states,
    run: async (file, args, options) => {
      calls.push({ file, args, options })
      if (systemctlThrows) throw Object.assign(new Error('systemctl: job failed'), { code: 1, stderr: 'Job for mlc-agent.service failed' })
      return { stdout: '', stderr: '' }
    },
    write: (chunk) => { written.push(chunk) },
  })
  return { helper, calls, written }
}

test('redémarre uniquement l unité figée et n écrit qu un JSON à quatre clés', async () => {
  const { helper, calls, written } = harness()
  const outcome = await helper.run()

  assert.equal(outcome.exitCode, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, '/usr/bin/systemctl')
  assert.deepEqual(calls[0].args, ['restart', UNIT_NAME])
  assert.equal(UNIT_NAME, 'mlc-agent.service')
  assert.equal(calls[0].options.shell, false)
  assert.equal(calls[0].options.timeout, 60_000)
  assert.deepEqual(Object.keys(calls[0].options.env).sort(), ['LANG', 'PATH'])

  assert.equal(written.length, 1)
  const parsed = JSON.parse(written[0])
  assert.deepEqual(Object.keys(parsed).sort(), ['checkedAt', 'status', 'unit', 'verb'])
  assert.deepEqual(parsed, {
    status: 'ok',
    verb: 'restart',
    unit: 'mlc-agent.service',
    checkedAt: NOW.toISOString(),
  })
})

test('refuse tout verbe ou argument hors contrat avant d appeler systemctl', async () => {
  for (const argv of [
    [],
    ['start'],
    ['restart', 'mlc-agent.service'],
    ['restart', '--force'],
    ['apply'],
    ['restart', 'autre.service'],
  ]) {
    const { helper, calls, written } = harness({ argv })
    const outcome = await helper.run()
    assert.deepEqual(outcome, { exitCode: 2, stdout: null }, `argv=${argv.join(' ')}`)
    assert.equal(calls.length, 0, `systemctl ne doit pas être appelé pour ${argv.join(' ')}`)
    assert.deepEqual(written, [])
  }
})

test('refuse le redémarrage lorsqu une opération non terminale est en cours', async () => {
  const states = [
    { operationId: '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111', state: 'verified', leaseExpiresAt: FUTURE },
  ]
  const { helper, calls, written } = harness({ states })
  const outcome = await helper.run()

  assert.deepEqual(outcome, { exitCode: 6, stdout: null })
  assert.equal(calls.length, 0)
  assert.deepEqual(written, [])
})

test('exige une décision opérateur lorsque la lease de l opération est échue', async () => {
  const states = [
    { operationId: '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111', state: 'claimed', leaseExpiresAt: PAST },
  ]
  const { helper, calls } = harness({ states })
  const outcome = await helper.run()

  assert.deepEqual(outcome, { exitCode: 7, stdout: null })
  assert.equal(calls.length, 0)
})

test('autorise le redémarrage lorsque les opérations sont terminales ou absentes', async () => {
  const states = [
    { operationId: '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111', state: 'idle', leaseExpiresAt: PAST },
    { operationId: '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a2222', state: 'failed', leaseExpiresAt: FUTURE },
  ]
  const { helper, calls } = harness({ states })
  const outcome = await helper.run()

  assert.equal(outcome.exitCode, 0)
  assert.equal(calls.length, 1)
})

test('expurge un échec systemctl sans rien écrire sur stdout', async () => {
  const { helper, written } = harness({ systemctlThrows: true })
  const outcome = await helper.run()

  assert.deepEqual(outcome, { exitCode: 8, stdout: null })
  assert.deepEqual(written, [])
  assert.equal(JSON.stringify(outcome).includes('mlc-agent.service failed'), false)
})

test('refuse une composition invalide sans appeler systemctl', async () => {
  const invalid = [
    { run: 'x' },
    { write: null },
    { helperTimeoutMs: 0 },
    { now: 'maintenant' },
    { listOperationStates: 'etats' },
  ]
  for (const overrides of invalid) {
    const calls = []
    const helper = runServiceCtl({
      argv: ['restart'],
      now: () => NOW,
      listOperationStates: async () => [],
      run: async (...args) => { calls.push(args); return { stdout: '' } },
      write: () => {},
      ...overrides,
    })
    const outcome = await helper.run()
    assert.equal(outcome.exitCode, 2, JSON.stringify(overrides))
    assert.equal(calls.length, 0)
  }
})
