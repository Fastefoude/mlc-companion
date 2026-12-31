import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

const IDENTITY = { serialHex: 'a'.repeat(16), publicKeySha256: 'b'.repeat(64), subjectAltName: 'URI:urn:mlc:device:11111111-1111-4111-8111-111111111111' }
const DEVICE = { id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'fixture-device' }
async function invoke(server, body, headers = {}, remoteAddress = '::ffff:192.168.10.2') {
  const request = Readable.from([Buffer.from(JSON.stringify(body))])
  Object.assign(request, { method: 'POST', url: '/api/agent/v1/mtls/reboot-destination', headers, socket: { remoteAddress } })
  return await new Promise((resolve) => {
    let status
    const response = { writeHead(code) { status = code }, end(data = '') { resolve({ status, body: data ? JSON.parse(data) : null }) } }
    server.emit('request', request, response)
  })
}

test('la destination est associée exclusivement à l’identité mTLS, sans identité dans le corps', async () => {
  const calls = []
  const server = createHealthServer({ database: { ping: async () => true }, mtlsAuthenticator: { authenticate: async () => ({ configured: true, device: DEVICE, identity: IDENTITY }) }, enrollmentRepository: { updateRebootHost: async (input) => { calls.push(input); return true } } })
  const result = await invoke(server, { host: '192.168.10.2' })
  assert.equal(result.status, 204)
  assert.deepEqual(calls, [{ deviceId: DEVICE.id, host: '192.168.10.2', identity: IDENTITY }])
  const spoofed = await invoke(server, { host: '192.168.10.2', deviceId: '22222222-2222-4222-8222-222222222222' })
  assert.equal(spoofed.status, 400)
  assert.equal(calls.length, 1)
  assert.equal((await invoke(server, { host: '10.0.0.6' })).status, 403)
  assert.equal(calls.length, 1)
})

test('la route refuse authentification absente, valeur invalide, canal absent et panne', async () => {
  let calls = 0
  let auth = { configured: true, device: null }
  let result = true
  const server = createHealthServer({ database: { ping: async () => true }, mtlsAuthenticator: { authenticate: async () => auth }, enrollmentRepository: { updateRebootHost: async () => { calls++; if (result === 'failure') throw Error('fixture'); return result } } })
  const valid = { host: '192.168.10.2' }
  assert.equal((await invoke(server, valid)).status, 401)
  assert.equal((await invoke(server, valid, { authorization: 'Bearer fixture' })).status, 401)
  auth = { configured: false, device: null }
  assert.equal((await invoke(server, valid)).status, 503)
  auth = { configured: true, device: DEVICE, identity: IDENTITY }
  assert.equal((await invoke(server, { host: '127.0.0.1' })).status, 400)
  assert.equal(calls, 0)
  result = false
  assert.equal((await invoke(server, valid)).status, 409)
  result = 'failure'
  assert.equal((await invoke(server, valid)).status, 503)
  assert.equal(calls, 2)
})
