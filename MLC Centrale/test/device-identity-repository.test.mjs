import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createDeviceIdentityRepository } from '../src/device-identity-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const devicePublicId = 'mlc-device-identity-001'
const token = 'a'.repeat(43)

function createFakeClient(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() { calls.push('connect') },
      async query(sql, parameters = []) {
        calls.push({ sql, parameters })
        const result = results[index++] ?? { rows: [], rowCount: 0 }
        return { ...result, rowCount: result.rowCount ?? result.rows?.length ?? 0 }
      },
      async end() { calls.push('end') },
    },
  }
}

test('issue ne persiste que le hash du secret agent pour un appareil enrôlé', async () => {
  const fake = createFakeClient([
    { rows: [] },
    { rows: [{ device_id: deviceId }] },
    { rows: [] },
  ])
  const repository = createDeviceIdentityRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
    createToken: () => token,
  })

  const issued = await repository.issue({ deviceId })

  assert.deepEqual(issued, { token })
  assert.equal(fake.calls[1].sql, 'BEGIN')
  assert.match(fake.calls[2].sql, /INSERT INTO device_credentials/i)
  assert.match(fake.calls[2].sql, /enrollment_state = 'enrolled'/i)
  assert.deepEqual(fake.calls[2].parameters, [
    deviceId,
    createHash('sha256').update(token).digest('hex'),
  ])
  assert.doesNotMatch(JSON.stringify(fake.calls), new RegExp(token))
  assert.equal(fake.calls[3].sql, 'COMMIT')
})

test('authenticate accepte uniquement un appareil enrôlé non révoqué et met à jour sa présence', async () => {
  const fake = createFakeClient([
    { rows: [{ id: deviceId, device_public_id: devicePublicId }] },
  ])
  const repository = createDeviceIdentityRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })

  const authenticated = await repository.authenticate({ devicePublicId, token })

  assert.deepEqual(authenticated, { id: deviceId, devicePublicId })
  assert.match(fake.calls[1].sql, /UPDATE devices AS device/i)
  assert.match(fake.calls[1].sql, /device_credentials/i)
  assert.match(fake.calls[1].sql, /credential\.revoked_at IS NULL/i)
  assert.match(fake.calls[1].sql, /device\.revoked_at IS NULL/i)
  assert.match(fake.calls[1].sql, /last_seen_at = now\(\)/i)
  assert.deepEqual(fake.calls[1].parameters, [
    devicePublicId,
    createHash('sha256').update(token).digest('hex'),
  ])
})

test('revoke invalide la frontière de l appareil sans supprimer son historique', async () => {
  const fake = createFakeClient([{ rows: [{ device_id: deviceId }] }])
  const repository = createDeviceIdentityRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => fake.client,
  })

  assert.equal(await repository.revoke({ deviceId }), true)
  assert.match(fake.calls[1].sql, /UPDATE device_credentials/i)
  assert.match(fake.calls[1].sql, /revoked_at = COALESCE\(revoked_at, now\(\)\)/i)
})

test('refuse un identifiant ou un secret hors contrat avant toute connexion', async () => {
  const repository = createDeviceIdentityRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.authenticate({ devicePublicId: '', token: 'court' }),
    /devicePublicId/,
  )
})
