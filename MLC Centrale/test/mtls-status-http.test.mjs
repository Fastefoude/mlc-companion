import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'
import { createRebootDedicatedFlow } from '../src/reboot-dedicated-flow.mjs'

const DEVICE = Object.freeze({
  id: '11111111-1111-4111-8111-111111111111',
  devicePublicId: 'mlc-agent-mtls-001',
})

const report = Object.freeze({
  formatVersion: 1,
  collectedAt: '2030-01-15T12:00:00.000Z',
  host: 'mlc-pi-01',
  services: { companion: { status: 'running' } },
  health: { status: 'ok' },
  variables: { 'companion.version': '4.0.0' },
  errors: [],
})

async function invoke(server, { method = 'POST', url = '/api/agent/v1/mtls/status', headers = {}, body = '' } = {}) {
  const request = Readable.from([Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = headers
  const result = { statusCode: null, headers: null, body: '' }
  let finish
  const completed = new Promise((resolve) => { finish = resolve })
  const response = {
    writeHead(statusCode, responseHeaders = {}) {
      result.statusCode = statusCode
      result.headers = responseHeaders
    },
    end(chunk = '') {
      result.body += chunk
      finish()
    },
  }
  server.emit('request', request, response)
  await completed
  let json = null
  try {
    json = result.body ? JSON.parse(result.body) : null
  } catch {
    // Les actifs d'administration ne sont pas JSON.
  }
  return { ...result, json }
}

test('POST status mTLS persiste le rapport validé et audite seulement des métadonnées expurgées', async () => {
  const records = []
  const audits = []
  const server = createHealthServer({
    database: { ping: async () => true },
    createId: () => '22222222-2222-4222-8222-222222222222',
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    deviceReportRepository: { record: async (input) => { records.push(input); return { id: input.id } } },
    auditLog: { append: async (input) => audits.push(input) },
  })

  const response = await invoke(server, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) })
  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { reportId: '22222222-2222-4222-8222-222222222222' })

  assert.deepEqual(records, [{ id: '22222222-2222-4222-8222-222222222222', deviceId: DEVICE.id, report }])
  assert.deepEqual(audits, [{
    id: '22222222-2222-4222-8222-222222222222', correlationId: null,
    actorType: 'device', actorId: DEVICE.devicePublicId,
    action: 'device.report.received', objectType: 'device-report', objectId: '22222222-2222-4222-8222-222222222222',
    result: 'success', metadataRedacted: { formatVersion: 1, services: 1, variables: 1, errors: 0 },
  }])
  assert.doesNotMatch(JSON.stringify(audits), /mlc-pi-01|companion\.version|4\.0\.0/)
})

test('POST status mTLS refuse Bearer avant authentification et dépôt', async () => {
  let authenticated = 0
  let recorded = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => { authenticated += 1; return { configured: true, device: DEVICE } } },
    deviceReportRepository: { record: async () => { recorded += 1 } },
  })

  const response = await invoke(server, { headers: { authorization: `Bearer ${'a'.repeat(43)}` }, body: JSON.stringify(report) })
  assert.equal(response.statusCode, 401)
  assert.deepEqual(response.json, { error: 'mtls_requis' })

  assert.equal(authenticated, 0)
  assert.equal(recorded, 0)
})

test('POST status mTLS refuse le contrat invalide et un payload au-delà de 16 KiB sans dépôt', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    deviceReportRepository: { record: async () => calls.push('record') },
  })

  const invalid = await invoke(server, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...report, formatVersion: 2 }) })
  assert.equal(invalid.statusCode, 400)
  assert.deepEqual(invalid.json, { error: 'rapport_invalide' })

  const oversized = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...report, host: 'x'.repeat(17 * 1024) }),
  })
  assert.equal(oversized.statusCode, 413)
  assert.deepEqual(oversized.json, { error: 'rapport_trop_volumineux' })

  assert.deepEqual(calls, [])
})

test('POST status mTLS refuse une date calendrier impossible après mTLS, sans persistance ni audit', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => { calls.push('authenticate'); return { configured: true, device: DEVICE } } },
    deviceReportRepository: { record: async () => calls.push('record') },
    auditLog: { append: async () => calls.push('audit') },
  })

  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...report, collectedAt: '2030-02-30T12:00:00.000Z' }),
  })

  assert.equal(response.statusCode, 400)
  assert.deepEqual(response.json, { error: 'rapport_invalide' })
  assert.deepEqual(calls, ['authenticate'])
})

test('POST status mTLS conserve une date bissextile valide', async () => {
  const records = []
  const server = createHealthServer({
    database: { ping: async () => true },
    createId: () => '33333333-3333-4333-8333-333333333333',
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    deviceReportRepository: { record: async (input) => { records.push(input); return { id: input.id } } },
    auditLog: { append: async () => {} },
  })
  const leapDayReport = { ...report, collectedAt: '2032-02-29T12:00:00.000Z' }

  const response = await invoke(server, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(leapDayReport) })

  assert.equal(response.statusCode, 202)
  assert.deepEqual(response.json, { reportId: '33333333-3333-4333-8333-333333333333' })
  assert.deepEqual(records, [{ id: '33333333-3333-4333-8333-333333333333', deviceId: DEVICE.id, report: leapDayReport }])
})

test('un rapport mTLS persisté projette l heure serveur comme dernière activité dans API et UI', async () => {
  let lastSeenAt = null
  const server = createHealthServer({
    database: { ping: async () => true },
    createId: () => '55555555-5555-4555-8555-555555555555',
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    deviceReportRepository: {
      record: async () => { lastSeenAt = '2030-01-15T12:00:01.000Z' },
    },
    auditLog: { append: async () => {} },
    sessionStore: { validate: (token) => token === 'admin-token' ? { valid: true, login: 'operator', role: 'administrator' } : { valid: false } },
    deviceRepository: {
      list: async () => ({
        items: [{ ...DEVICE, displayName: 'Pi salle A', enrollmentState: 'active', lastSeenAt, reportedVersions: {} }],
        page: { limit: 25, offset: 0, total: 1 },
      }),
    },
  })

  const headers = { cookie: 'mlc_operator_session=admin-token' }
  const before = await invoke(server, { method: 'GET', url: '/api/devices?limit=25&offset=0', headers })
  assert.equal(before.statusCode, 200)
  assert.equal(before.json.items[0].lastSeenAt, null)

  const accepted = await invoke(server, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) })
  assert.equal(accepted.statusCode, 202)

  const projected = await invoke(server, { method: 'GET', url: '/api/devices?limit=25&offset=0', headers })
  assert.equal(projected.statusCode, 200)
  assert.equal(projected.json.items[0].lastSeenAt, '2030-01-15T12:00:01.000Z')

  const page = await invoke(server, { method: 'GET', url: '/admin' })
  assert.match(page.body, /Dernière activité/)
  const app = await invoke(server, { method: 'GET', url: '/admin/app.js' })
  assert.match(app.body, /const listCommunication=/)
})

test('un échec de persistance mTLS ne crée pas de dernière activité administrative', async () => {
  let lastSeenAt = null
  let audited = false
  const server = createHealthServer({
    database: { ping: async () => true },
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    deviceReportRepository: { record: async () => { throw new Error('indisponible') } },
    auditLog: { append: async () => { audited = true } },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    deviceRepository: {
      list: async () => ({
        items: [{ ...DEVICE, displayName: 'Pi salle A', enrollmentState: 'active', lastSeenAt, reportedVersions: {} }],
        page: { limit: 25, offset: 0, total: 1 },
      }),
    },
  })

  const response = await invoke(server, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) })
  assert.equal(response.statusCode, 503)
  assert.deepEqual(response.json, { error: 'rapports_indisponibles' })
  assert.equal(audited, false)

  const projected = await invoke(server, {
    method: 'GET', url: '/api/devices?limit=25&offset=0', headers: { cookie: 'mlc_operator_session=admin-token' },
  })
  assert.equal(projected.statusCode, 200)
  assert.equal(projected.json.items[0].lastSeenAt, null)
})

test('POST status mTLS compose le flux reboot réel après persistance et ne confirme que le bootId authentifié corrélé', async () => {
  const calls = []
  const repository = {
    async recordBootEvidenceFromTelemetry(input) {
      calls.push(['evidence', input])
      return { deviceId: DEVICE.id, operationId: '33333333-3333-4333-8333-333333333333', state: 'confirmed' }
    },
  }
  const rebootDedicatedFlow = createRebootDedicatedFlow({
    enabled: true,
    runtimePrerequisites: { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
    clock: { now: () => new Date('2030-01-15T12:00:01.000Z') },
    intentRepository: repository,
    authorization: { async verifyDevice({ deviceId }) { return deviceId === DEVICE.id } },
    csrfVerifier: { async verify() { return { ok: true } } },
    agentTransport: { async deliverReboot() { throw new Error('not called') } },
    privilegedRebootPort: { async requestReboot() { throw new Error('not called') } },
  })
  const server = createHealthServer({
    database: { ping: async () => true },
    createId: () => '22222222-2222-4222-8222-222222222222',
    mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE }) },
    deviceReportRepository: { record: async () => { calls.push(['record']) } },
    auditLog: { append: async () => {} },
    rebootDedicatedFlow,
  })
  const response = await invoke(server, {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...report, variables: { ...report.variables, bootId: 'boot-after' } }),
  })
  assert.equal(response.statusCode, 202)
  assert.deepEqual(calls, [
    ['record'],
    ['evidence', { deviceId: DEVICE.id, bootId: 'boot-after', bootedAt: report.collectedAt }],
  ])
})
