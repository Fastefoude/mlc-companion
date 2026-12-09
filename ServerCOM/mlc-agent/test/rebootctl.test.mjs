import test from 'node:test'
import assert from 'node:assert/strict'
import { runRebootCtl, REBOOTCTL } from '../helper/mlc-agent-rebootctl.mjs'

const OPERATION_ID = '11111111-1111-4111-8111-111111111111'
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = '33333333-3333-4333-8333-333333333333'
const TARGET_DIGEST = 'a'.repeat(64)
const BOOT_ID = '3f1d2c4b-5a69-4e8f-9b7c-1d2e3f4a5b6c'
const EXPIRES_AT = '2030-01-15T12:00:00.000Z'
const NOW = new Date('2030-01-15T11:58:00.000Z')

function argv(overrides = {}) {
  const value = {
    verb: 'reboot',
    operationId: OPERATION_ID,
    intentId: INTENT_ID,
    expiresAt: EXPIRES_AT,
    deviceId: DEVICE_ID,
    targetDigest: TARGET_DIGEST,
    ...overrides,
  }
  const tokens = [value.verb]
  if (value.operationId !== undefined) tokens.push('--operation-id', value.operationId)
  if (value.intentId !== undefined) tokens.push('--intent-id', value.intentId)
  if (value.expiresAt !== undefined) tokens.push('--expires-at', value.expiresAt)
  if (value.deviceId !== undefined) tokens.push('--device-id', value.deviceId)
  if (value.targetDigest !== undefined) tokens.push('--target-digest', value.targetDigest)
  return [...tokens, ...(value.extra ?? [])]
}

function harness({ createOrderError = null, readBootIdError = null, syslogError = null, systemctlError = null, bootId = BOOT_ID, now = () => NOW } = {}) {
  const log = []
  const orders = []
  const helper = runRebootCtl({
    argv: argv(),
    now,
    readBootId: async () => {
      log.push('boot')
      if (readBootIdError) throw readBootIdError
      return bootId
    },
    createOrder: async (record) => {
      log.push('order')
      if (createOrderError) throw createOrderError
      orders.push(record)
      return Object.freeze({ path: `${REBOOTCTL.ORDERS_DIRECTORY}/${record.operationId}.json` })
    },
    syslog: async (line) => {
      log.push('syslog')
      if (syslogError) throw syslogError
      log.push(line)
    },
    run: async (file, args, options) => {
      log.push('systemctl')
      if (systemctlError) throw systemctlError
      return { stdout: '', stderr: '' }
    },
    write: (chunk) => { log.push(`write:${chunk}`) },
  })
  return { helper, log, orders }
}

function parseOutput(stdout) {
  assert.equal(typeof stdout, 'string')
  const parsed = JSON.parse(stdout)
  assert.deepEqual(Object.keys(parsed).sort(), ['bootIdBefore', 'checkedAt', 'operationId', 'status'])
  return parsed
}

test('reboot nominal : boot_id lu avant l ordre, ordre atomique, syslog puis systemctl reboot figé', async () => {
  const { helper, log, orders } = harness()

  const result = await helper.run()

  assert.equal(result.exitCode, 0)
  const parsed = parseOutput(result.stdout)
  assert.equal(parsed.status, 'ok')
  assert.equal(parsed.operationId, OPERATION_ID)
  assert.equal(parsed.bootIdBefore, BOOT_ID)
  assert.equal(parsed.checkedAt, NOW.toISOString())

  assert.deepEqual(orders.map((record) => record.operationId), [OPERATION_ID])
  assert.equal(orders[0].intentId, INTENT_ID)
  assert.equal(orders[0].deviceId, DEVICE_ID)
  assert.equal(orders[0].targetDigest, TARGET_DIGEST)
  assert.equal(orders[0].bootIdBefore, BOOT_ID)
  assert.equal(orders[0].expiresAt, EXPIRES_AT)

  assert.deepEqual(log.slice(0, 3), ['boot', 'order', 'syslog'])
  const syslogLine = log[3]
  assert.match(syslogLine, new RegExp(`order=${OPERATION_ID}`))
  assert.match(syslogLine, new RegExp(`intent=${INTENT_ID}`))
  assert.match(syslogLine, new RegExp(`boot_before=${BOOT_ID}`))
  assert.match(syslogLine, new RegExp(`device=${DEVICE_ID}`))
  assert.match(syslogLine, new RegExp(`expires=${EXPIRES_AT}`))
  assert.equal(log[4], 'systemctl')
})

test('reboot appelle systemctl reboot sans shell, sans --no-block et sans argument issu de l argv', async () => {
  const calls = []
  const helper = runRebootCtl({
    argv: argv({ extra: ['--force'] }),
    now: () => NOW,
    readBootId: async () => BOOT_ID,
    createOrder: async () => Object.freeze({ path: 'x' }),
    syslog: async () => {},
    run: async (file, args, options) => { calls.push({ file, args, options }); return { stdout: '' } },
    write: () => {},
  })

  const result = await helper.run()
  assert.equal(result.exitCode, REBOOTCTL.EXIT_ARGUMENTS)
  assert.deepEqual(calls, [])

  const clean = harness()
  await clean.helper.run()
  assert.equal(clean.log.includes('systemctl'), true)

  const captured = []
  const accepted = runRebootCtl({
    argv: argv(),
    now: () => NOW,
    readBootId: async () => BOOT_ID,
    createOrder: async () => Object.freeze({ path: 'x' }),
    syslog: async () => {},
    run: async (file, args, options) => { captured.push({ file, args, options }); return { stdout: '' } },
    write: () => {},
  })
  assert.equal((await accepted.run()).exitCode, 0)
  assert.equal(captured[0].file, '/usr/bin/systemctl')
  assert.deepEqual(captured[0].args, ['reboot'])
  assert.equal(captured[0].options.shell, false)
  assert.equal(captured[0].options.timeout, REBOOTCTL.HELPER_TIMEOUT_MS)
  assert.equal(captured[0].options.maxBuffer, REBOOTCTL.MAX_OUTPUT_BYTES)
})

test('reboot refuse tout argv non figé sans rien écrire ni exécuter', async () => {
  for (const tokens of [
    [],
    ['reboot'],
    ['restart', '--operation-id', OPERATION_ID, '--intent-id', INTENT_ID, '--expires-at', EXPIRES_AT],
    ['reboot', '--intent-id', INTENT_ID, '--operation-id', OPERATION_ID, '--expires-at', EXPIRES_AT],
    argv({ operationId: 'pas-un-uuid' }),
    argv({ intentId: 'pas-un-uuid' }),
    argv({ expiresAt: '2030-01-15' }),
    argv({ deviceId: 'pas-un-uuid' }),
    argv({ targetDigest: 'trop-court' }),
    argv({ deviceId: undefined }),
    argv({ targetDigest: undefined }),
    argv({ extra: ['--force'] }),
    argv({ extra: ['reboot'] }),
    [...argv(), 'systemctl'],
    // Les anciennes formes à sept jetons ne sont plus acceptées : la cible
    // liée fait partie du contrat d'argv.
    ['reboot', '--operation-id', OPERATION_ID, '--intent-id', INTENT_ID, '--expires-at', EXPIRES_AT],
  ]) {
    const log = []
    const helper = runRebootCtl({
      argv: tokens,
      now: () => NOW,
      readBootId: async () => { log.push('boot'); return BOOT_ID },
      createOrder: async () => { log.push('order'); return Object.freeze({ path: 'x' }) },
      syslog: async () => { log.push('syslog') },
      run: async () => { log.push('systemctl'); return { stdout: '' } },
      write: () => { log.push('write') },
    })
    const result = await helper.run()
    assert.equal(result.exitCode, REBOOTCTL.EXIT_ARGUMENTS, `argv refusé attendu: ${tokens.join(' ')}`)
    assert.equal(result.stdout, null)
    assert.deepEqual(log, [])
  }
})

test('reboot refuse une échéance dépassée avant toute lecture ou écriture', async () => {
  for (const expiresAt of [
    '2030-01-15T11:57:59.999Z',
    EXPIRES_AT,
  ]) {
    const { helper, log, orders } = harness({ now: () => new Date('2030-01-15T12:00:00.000Z') })
    const target = runRebootCtl({
      argv: argv({ expiresAt }),
      now: () => new Date('2030-01-15T12:00:00.000Z'),
      readBootId: async () => { log.push('boot'); return BOOT_ID },
      createOrder: async () => { log.push('order'); return Object.freeze({ path: 'x' }) },
      syslog: async () => { log.push('syslog') },
      run: async () => { log.push('systemctl'); return { stdout: '' } },
      write: () => { log.push('write') },
    })
    assert.equal((await target.run()).exitCode, REBOOTCTL.EXIT_EXPIRED)
    assert.deepEqual(log, [])
    assert.deepEqual(orders, [])
    assert.equal(typeof helper.run, 'function')
  }
})

test('reboot refuse un ordre déjà écrit pour le même operationId', async () => {
  const conflict = Object.assign(new Error('EEXIST'), { code: 'EEXIST' })
  const { helper, log } = harness({ createOrderError: conflict })

  const result = await helper.run()
  assert.equal(result.exitCode, REBOOTCTL.EXIT_ORDER_CONFLICT)
  assert.equal(result.stdout, null)
  assert.deepEqual(log, ['boot', 'order'])
})

test('reboot refuse une identité de boot illisible ou invalide sans créer d ordre', async () => {
  for (const options of [
    { bootId: 'pas-un-uuid' },
    { bootId: '' },
    { readBootIdError: new Error('boot_id absent') },
  ]) {
    const { helper, log, orders } = harness(options)
    const result = await helper.run()
    assert.equal(result.exitCode, REBOOTCTL.EXIT_BOOT_IDENTITY)
    assert.equal(result.stdout, null)
    assert.deepEqual(log, ['boot'])
    assert.deepEqual(orders, [])
  }
})

test('reboot refuse de poursuivre si la ligne syslog ne peut pas être écrite', async () => {
  const { helper, log } = harness({ syslogError: new Error('logger absent') })

  const result = await helper.run()
  assert.equal(result.exitCode, REBOOTCTL.EXIT_SYSLOG)
  assert.equal(result.stdout, null)
  assert.equal(log.includes('systemctl'), false)
})

test('reboot retourne un code borné quand systemctl échoue, sans sortie brute', async () => {
  const { helper } = harness({ systemctlError: Object.assign(new Error('denied'), { stderr: 'trace root' }) })

  const result = await helper.run()
  assert.equal(result.exitCode, REBOOTCTL.EXIT_SYSTEMCTL)
  assert.equal(result.stdout, null)
})

test('runRebootCtl refuse des dépendances invalides sans exécuter', async () => {
  for (const options of [
    { argv: 'reboot' },
    { now: () => 'pas une date' },
    { helperTimeoutMs: 0 },
    { helperTimeoutMs: 1.5 },
    { write: null },
  ]) {
    const helper = runRebootCtl({
      argv: argv(),
      readBootId: async () => BOOT_ID,
      createOrder: async () => Object.freeze({ path: 'x' }),
      syslog: async () => {},
      run: async () => ({ stdout: '' }),
      write: () => {},
      ...options,
    })
    const result = await helper.run()
    assert.equal(result.exitCode, REBOOTCTL.EXIT_ARGUMENTS)
    assert.equal(result.stdout, null)
  }
})
