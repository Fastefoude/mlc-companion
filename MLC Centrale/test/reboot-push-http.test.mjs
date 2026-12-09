import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const certificateId = '33333333-3333-4333-8333-333333333333'
const rebootToken = 'a'.repeat(64)

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function enrollmentServer(recorded) {
  return createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => null },
    enrollmentRepository: {
      consumeInvitation: async (input) => {
        const material = await input.issueCertificate({ deviceId })
        return {
          id: certificateId, deviceId, serialHex: material.serialHex,
          publicKeySha256: material.publicKeySha256, subjectAltName: material.subjectAltName,
          notBefore: material.notBefore, notAfter: material.notAfter,
        }
      },
      recordRebootChannel: async (channel) => { recorded.push(channel); return true },
    },
    enrollmentCertificateService: {
      issueClientCertificate: async () => ({
        certificatePem: '-----BEGIN CERTIFICATE-----\ncert\n-----END CERTIFICATE-----\n',
        caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
        serialHex: 'ab'.repeat(8),
        publicKeySha256: 'c'.repeat(64),
        subjectAltName: `URI:urn:mlc:device:${deviceId}`,
        notBefore: '2026-12-09T00:00:00.000Z',
        notAfter: '2027-12-09T00:00:00.000Z',
      }),
    },
  })
}

test('l enrôlement transmet le jeton reboot pour stockage par appareil', async () => {
  const recorded = []
  const server = enrollmentServer(recorded)
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: 'b'.repeat(43),
        csrPem: '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n',
        reboot: { baseUrl: 'http://192.168.1.50:3000', token: rebootToken },
      }),
    })
    assert.equal(response.status, 201)
    const payload = await response.json()
    assert.equal(JSON.stringify(payload).includes(rebootToken), false, 'le jeton ne doit jamais revenir dans la réponse')
  })
  assert.deepEqual(recorded, [{ deviceId, token: rebootToken, baseUrl: 'http://192.168.1.50:3000' }])
})

test('un canal reboot mal formé fait refuser la requête d enrôlement', async () => {
  const recorded = []
  const server = enrollmentServer(recorded)
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token: 'b'.repeat(43),
        csrPem: '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n',
        reboot: { baseUrl: 'https://192.168.1.50:3000', token: rebootToken },
      }),
    })
    assert.equal(response.status, 400)
  })
  assert.equal(recorded.length, 0)
})

function adminServer({ channel, fetchFn, verifyCsrf = () => true }) {
  return createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    enrollmentRepository: {
      getRebootChannel: async ({ deviceId: id }) => (channel && id === deviceId ? channel : null),
    },
    verifyCsrf,
    fetchFn,
  })
}

function pushRequest(baseUrl, headers = { Cookie: 'mlc_operator_session=session-token', 'x-mlc-csrf': 'csrf-ok' }) {
  return fetch(`${baseUrl}/api/admin/devices/${deviceId}/reboot-push`, { method: 'POST', headers })
}

test('le bouton redémarrer pousse vers ServerCOM et affiche l acceptation', async () => {
  const calls = []
  const server = adminServer({
    channel: { baseUrl: 'http://192.168.1.50:3000', token: rebootToken },
    fetchFn: async (url, options) => {
      calls.push({ url, options })
      return { status: 202, json: async () => ({ ok: true, accepted: true }) }
    },
  })
  await withServer(server, async (baseUrl) => {
    const response = await pushRequest(baseUrl)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, accepted: true, servercomStatus: 202 })
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://192.168.1.50:3000/api/reboot')
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.headers.authorization, `Bearer ${rebootToken}`)
})

test('un refus de ServerCOM est remonté brut', async () => {
  const server = adminServer({
    channel: { baseUrl: 'http://192.168.1.50:3000', token: rebootToken },
    fetchFn: async () => ({ status: 401, json: async () => ({ error: { code: 'REBOOT_TOKEN_INVALID' } }) }),
  })
  await withServer(server, async (baseUrl) => {
    const response = await pushRequest(baseUrl)
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.equal(body.accepted, false)
    assert.equal(body.servercomStatus, 401)
    assert.equal(body.reason, 'refuse_par_servercom')
  })
})

test('un réseau indisponible est remonté sans exception', async () => {
  const server = adminServer({
    channel: { baseUrl: 'http://192.168.1.50:3000', token: rebootToken },
    fetchFn: async () => { throw new Error('ECONNREFUSED') },
  })
  await withServer(server, async (baseUrl) => {
    const response = await pushRequest(baseUrl)
    assert.equal(response.status, 502)
    assert.deepEqual(await response.json(), {
      ok: false, accepted: false, servercomStatus: null, reason: 'reseau_indisponible',
    })
  })
})

test('sans canal reboot stocké, la route répond 409', async () => {
  const server = adminServer({ channel: null, fetchFn: async () => { throw new Error('ne doit pas être appelé') } })
  await withServer(server, async (baseUrl) => {
    const response = await pushRequest(baseUrl)
    assert.equal(response.status, 409)
    assert.equal((await response.json()).error, 'reboot_canal_absent')
  })
})

test('la route reboot-push exige le jeton CSRF de la session', async () => {
  const server = adminServer({
    channel: { baseUrl: 'http://192.168.1.50:3000', token: rebootToken },
    fetchFn: async () => { throw new Error('ne doit pas être appelé') },
    verifyCsrf: () => false,
  })
  await withServer(server, async (baseUrl) => {
    const response = await pushRequest(baseUrl)
    assert.equal(response.status, 403)
  })
})
