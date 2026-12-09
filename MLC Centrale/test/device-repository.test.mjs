import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeviceRepository } from '../src/device-repository.mjs'

const createdDevice = {
  id: '11111111-1111-4111-8111-111111111111',
  devicePublicId: 'mlc-test-device-001',
  displayName: 'Pi de test local',
  enrollmentState: 'pending',
  groupId: null,
  reportedVersions: { companion: '4.0.0' },
}

function createFakeClient({ rows = [] } = {}) {
  const calls = []
  let closed = false

  return {
    calls,
    get closed() {
      return closed
    },
    client: {
      async connect() {
        calls.push('connect')
      },
      async query(sql, parameters) {
        calls.push({ sql, parameters })
        return { rows }
      },
      async end() {
        closed = true
      },
    },
  }
}

test('create insère un appareil puis retourne son modèle applicatif', async () => {
  const fake = createFakeClient({
    rows: [{
      id: createdDevice.id,
      device_public_id: createdDevice.devicePublicId,
      display_name: createdDevice.displayName,
      enrollment_state: createdDevice.enrollmentState,
      group_id: null,
      reported_versions: createdDevice.reportedVersions,
    }],
  })
  const repository = createDeviceRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient() {
      return fake.client
    },
  })

  const result = await repository.create(createdDevice)

  assert.deepEqual(result, createdDevice)
  assert.match(fake.calls[1].sql, /INSERT INTO devices/i)
  assert.deepEqual(fake.calls[1].parameters, [
    createdDevice.id,
    createdDevice.devicePublicId,
    createdDevice.displayName,
    createdDevice.enrollmentState,
    createdDevice.groupId,
    createdDevice.reportedVersions,
  ])
  assert.equal(fake.closed, true)
})

test('findByPublicId retourne null quand l’appareil est absent', async () => {
  const fake = createFakeClient()
  const repository = createDeviceRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient() {
      return fake.client
    },
  })

  assert.equal(await repository.findByPublicId('inconnu'), null)
  assert.match(fake.calls[1].sql, /WHERE device_public_id = \$1/i)
  assert.deepEqual(fake.calls[1].parameters, ['inconnu'])
  assert.equal(fake.closed, true)
})

test('create refuse une identité publique vide', async () => {
  const repository = createDeviceRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient() {
      throw new Error('ne doit pas se connecter')
    },
  })

  await assert.rejects(
    repository.create({ ...createdDevice, devicePublicId: '' }),
    /devicePublicId/,
  )
})
