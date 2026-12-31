import test from 'node:test'
import assert from 'node:assert/strict'
import { createEnrollmentRepository } from '../src/enrollment-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const identity = { serialHex: 'a'.repeat(16), publicKeySha256: 'b'.repeat(64), subjectAltName: 'URI:urn:mlc:device:11111111-1111-4111-8111-111111111111' }

test('la révocation intercalée interdit la modification du canal', async () => {
  const client = { async connect() {}, async end() {}, async query(sql, params) {
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rowCount: 0 }
    assert.match(sql, /device_certificates/i)
    assert.match(sql, /FOR UPDATE OF d, c/i)
    assert.match(sql, /c\.revoked_at IS NULL/i)
    assert.match(sql, /d\.revoked_at IS NULL/i)
    assert.deepEqual(params, [deviceId, '10.2.3.4', identity.serialHex, identity.publicKeySha256, identity.subjectAltName])
    return { rowCount: 0 }
  } }
  const repo = createEnrollmentRepository({ databaseUrl: 'postgresql://test@localhost/test', createClient: () => client })
  assert.equal(await repo.updateRebootHost({ deviceId, host: '10.2.3.4', identity }), false)
})
