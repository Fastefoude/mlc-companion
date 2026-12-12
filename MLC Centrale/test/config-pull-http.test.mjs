import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const projection = { schemaVersion: 1, revision: 'a'.repeat(64), configuration: { enabled: true, central: { baseUrl: 'https://mlc-central.example.invalid' }, device: { publicId: 'mlc-device-001' } } }

async function invoke(server) {
  const request = Readable.from([]); request.method = 'POST'; request.url = `/api/admin/devices/${DEVICE_ID}/config-pull`; request.headers = { cookie: 'mlc_operator_session=session', 'x-mlc-csrf': 'csrf' }
  const result = { statusCode: null, body: '' }; let finish; const done = new Promise(resolve => { finish = resolve })
  server.emit('request', request, { writeHead(statusCode) { result.statusCode = statusCode }, end(chunk = '') { result.body += chunk; finish() } })
  await done; return { ...result, json: JSON.parse(result.body) }
}

test('le pull manuel exige session et CSRF, audite la demande et ne rend que la projection expurgée', async () => {
  const audits = []
  const server = createHealthServer({ database: { ping: async () => true }, sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) }, verifyCsrf: () => true, enrollmentRepository: { getRebootChannel: async () => ({ baseUrl: 'http://192.168.1.50:3000', token: 'a'.repeat(64) }) }, configPullClient: { pull: async () => ({ ok: true, projection }) }, auditLog: { append: async entry => audits.push(entry) }, createId: () => '22222222-2222-4222-8222-222222222222' })
  const response = await invoke(server)
  assert.deepEqual(response.json, { ok: true, projection })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(audits.map(entry => entry.action), ['config.pull_requested', 'config.pull_succeeded'])
  assert.doesNotMatch(JSON.stringify(audits), /token|secret|credential|password/i)
})
