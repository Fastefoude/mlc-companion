import test from 'node:test'
import assert from 'node:assert/strict'
import { createEnrollmentRepository } from '../src/enrollment-repository.mjs'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const identity = { serialHex: 'a'.repeat(16), publicKeySha256: 'b'.repeat(64), subjectAltName: `URI:urn:mlc:device:${A}` }

test('invalides et canal absent échouent sans création', async () => {
  const calls = []
  const client = { async connect() {}, async end() {}, async query(sql, params) { calls.push({ sql, params }); return { rowCount: 0 } } }
  const repo = createEnrollmentRepository({ databaseUrl: 'postgresql://test@localhost/test', createClient: () => client })
  for (const host of [null, '', '127.0.0.1', '169.254.1.1', '224.0.0.1', '192.168.01.1', '256.0.0.1', '10.0.0.1:80', '::1']) {
    await assert.rejects(repo.updateRebootHost({ deviceId: A, host, identity }))
  }
  assert.equal(calls.length, 0)
  assert.equal(await repo.updateRebootHost({ deviceId: C, host: '10.0.0.3', identity }), false)
  assert.deepEqual(calls[0].params, [C, '10.0.0.3', identity.serialHex, identity.publicKeySha256, identity.subjectAltName])
})

test('identités, port, chemin et authentification fictive restent séparés', async () => {
  const channels = new Map([[A, { url: 'http://10.1.1.1:3456/path', auth: 'fixture-A' }], [B, { url: 'https://10.1.1.2:9876/x', auth: 'fixture-B' }]])
  const client = { async connect() {}, async end() {}, async query(sql, [id, host]) {
    assert.match(sql, /WHERE d.id = \$1/)
    assert.doesNotMatch(sql, /bearer_token/)
    const channel = channels.get(id)
    if (!channel) return { rowCount: 0 }
    channel.url = channel.url.replace(/^(https?:\/\/)[^/:?#@]+/, `$1${host}`)
    return { rowCount: 1 }
  } }
  const repo = createEnrollmentRepository({ databaseUrl: 'postgresql://test@localhost/test', createClient: () => client })
  assert.equal(await repo.updateRebootHost({ deviceId: A, host: '10.2.3.4', identity }), true)
  assert.deepEqual(channels.get(A), { url: 'http://10.2.3.4:3456/path', auth: 'fixture-A' })
  assert.deepEqual(channels.get(B), { url: 'https://10.1.1.2:9876/x', auth: 'fixture-B' })
  assert.equal(await repo.updateRebootHost({ deviceId: A, host: '10.2.3.4', identity }), true)
})
