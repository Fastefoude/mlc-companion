import test from 'node:test'
import assert from 'node:assert/strict'
import { createHealthServer } from '../src/http-server.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const invitationId = '22222222-2222-4222-8222-222222222222'
const certificateId = '33333333-3333-4333-8333-333333333333'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('l’adresse à saisir sur le Pi vient de MLC_PUBLIC_BASE_URL, jamais de l’origine du navigateur', async () => {
  for (const [publicBaseUrl, expected] of [
    ['https://mlc-central.exemple.lan:8443', 'https://mlc-central.exemple.lan:8443'],
    [undefined, null],
  ]) {
    const server = createHealthServer({
      database: { ping: async () => true },
      sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
      ...(publicBaseUrl === undefined ? {} : { publicBaseUrl }),
    })
    await withServer(server, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/enrollment-context`, {
        headers: { Cookie: 'mlc_operator_session=fake' },
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { publicBaseUrl: expected })
    })
  }
})

test('l’adresse d’enrôlement exige une session administrateur', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => null },
    publicBaseUrl: 'https://mlc-central.exemple.lan:8443',
  })
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/enrollment-context`)
    assert.equal(response.status, 401)
  })
})

test('une invitation expose un code d’enrôlement décodable quand l’adresse publique est définie', async () => {
  const caPem = '-----BEGIN CERTIFICATE-----\nMIIBmTCCAU+gAwIBAgIUexemple\n-----END CERTIFICATE-----\n'
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    enrollmentRepository: {
      createInvitation: async (input) => ({
        id: input.id, deviceId: input.deviceId, expiresAt: input.expiresAt,
        token: 'b'.repeat(43), wasCreated: true,
      }),
    },
    enrollmentCertificateService: { enrollmentCaCertificatePem: async () => caPem },
    publicBaseUrl: 'https://mlc-central.exemple.lan:8443',
    createId: () => invitationId,
    now: () => new Date('2030-01-15T12:00:00.000Z'),
  })

  const { parseEnrollmentCode } = await import('../src/enrollment-code.mjs')
  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Cookie: 'mlc_operator_session=fake',
        'Idempotency-Key': 'enrollment-invitation-code-001',
      },
      body: '{}',
    })
    assert.equal(response.status, 201)
    const body = await response.json()
    assert.match(body.enrollmentCode, /^mlc1\.[A-Za-z0-9_-]+$/)
    assert.deepEqual(parseEnrollmentCode(body.enrollmentCode), {
      centralBaseUrl: 'https://mlc-central.exemple.lan:8443',
      token: 'b'.repeat(43),
      caCertificatePem: caPem,
      allowInsecureTransport: false,
    })
  })
})

test('un administrateur crée une invitation strictement validée et reçoit le bootstrap une seule fois', async () => {
  const invitations = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    enrollmentRepository: {
      createInvitation: async (input) => {
        invitations.push(input)
        return {
          id: input.id, deviceId: input.deviceId, expiresAt: input.expiresAt,
          token: 'b'.repeat(43), wasCreated: true,
        }
      },
    },
    createId: () => invitationId,
    now: () => new Date('2030-01-15T12:00:00.000Z'),
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Cookie: 'mlc_operator_session=operator-session',
        'Idempotency-Key': 'enrollment-invitation-http-001',
      },
      body: '{}',
    })

    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), {
      invitationId,
      deviceId,
      expiresAt: '2030-01-15T12:15:00.000Z',
      bootstrapToken: 'b'.repeat(43),
      enrollmentCode: null,
    })
    assert.deepEqual(invitations, [{
      id: invitationId, deviceId, createdBy: 'operator',
      expiresAt: '2030-01-15T12:15:00.000Z', idempotencyKey: 'enrollment-invitation-http-001',
    }])
  })
})

test('un administrateur révoque l enrôlement de l appareil avec un motif borné', async () => {
  const revocations = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    enrollmentRepository: {
      revokeDeviceEnrollment: async (input) => {
        revocations.push(input)
        return true
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-revocations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=session-valide' },
      body: JSON.stringify({ reason: 'device-retired' }),
    })

    assert.equal(response.status, 204)
    assert.equal(await response.text(), '')
    assert.deepEqual(revocations, [{ deviceId, actorId: 'operator', reason: 'device-retired' }])
  })
})

test('la révocation opérateur refuse la session, le rôle, le motif, l appareil absent et le service manquant', async () => {
  let revocationCalls = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: {
      validate: (token) => ({
        valid: true,
        login: 'operator',
        role: token === 'session-admin' ? 'administrator' : 'reader',
      }),
    },
    enrollmentRepository: {
      revokeDeviceEnrollment: async () => {
        revocationCalls += 1
        return false
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const missingSession = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-revocations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: 'device-retired' }),
    })
    assert.equal(missingSession.status, 401)
    assert.deepEqual(await missingSession.json(), { error: 'session_invalide' })

    const forbiddenRole = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-revocations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=session-reader' }, body: JSON.stringify({ reason: 'device-retired' }),
    })
    assert.equal(forbiddenRole.status, 403)
    assert.deepEqual(await forbiddenRole.json(), { error: 'acces_refuse' })

    const invalidReason = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-revocations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=session-admin' }, body: JSON.stringify({ reason: 'Device retired' }),
    })
    assert.equal(invalidReason.status, 400)
    assert.deepEqual(await invalidReason.json(), { error: 'requete_invalide' })
    assert.equal(revocationCalls, 0)

    const absentDevice = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-revocations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=session-admin' }, body: JSON.stringify({ reason: 'device-retired' }),
    })
    assert.equal(absentDevice.status, 404)
    assert.deepEqual(await absentDevice.json(), { error: 'appareil_introuvable' })
    assert.equal(revocationCalls, 1)
  })

  const unconfiguredServer = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
  })
  await withServer(unconfiguredServer, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-revocations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=session-admin' }, body: JSON.stringify({ reason: 'device-retired' }),
    })
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'enrolement_non_configure' })
  })
})

test('l enrôlement consomme le bootstrap et retourne seulement le certificat et la chaîne', async () => {
  const consumptions = []
  const issued = []
  const server = createHealthServer({
    database: { ping: async () => true },
    enrollmentRepository: {
      consumeInvitation: async (input) => {
        consumptions.push(input)
        const material = await input.issueCertificate({ deviceId })
        return {
          id: certificateId, deviceId, serialHex: material.serialHex,
          publicKeySha256: material.publicKeySha256, subjectAltName: material.subjectAltName,
          notBefore: material.notBefore, notAfter: material.notAfter,
        }
      },
    },
    enrollmentCertificateService: {
      issueClientCertificate: async (input) => {
        issued.push(input)
        return {
          serialHex: 'a'.repeat(32), publicKeySha256: 'c'.repeat(64),
          subjectAltName: `URI:urn:mlc:device:${deviceId}`,
          notBefore: '2030-01-15T12:00:00.000Z', notAfter: '2030-04-15T12:00:00.000Z',
          certificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
          caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
        }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/enroll`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'b'.repeat(43), csrPem: '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n' }),
    })

    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), {
      certificateId,
      certificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
      caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
      serialHex: 'a'.repeat(32),
      subjectAltName: `URI:urn:mlc:device:${deviceId}`,
      notBefore: '2030-01-15T12:00:00.000Z', notAfter: '2030-04-15T12:00:00.000Z',
    })
    assert.deepEqual(issued, [{
      deviceId,
      csrPem: '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n',
    }])
    assert.equal(consumptions.length, 1)
    assert.equal(consumptions[0].token, 'b'.repeat(43))
    assert.equal(consumptions[0].actorId, 'enrollment-service')
    assert.equal(typeof consumptions[0].issueCertificate, 'function')
  })
})

test('les routes d enrôlement refusent une session, clé, corps ou service manquant', async () => {
  const server = createHealthServer({ database: { ping: async () => true } })
  await withServer(server, async (baseUrl) => {
    const invitation = await fetch(`${baseUrl}/api/devices/${deviceId}/enrollment-invitations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    assert.equal(invitation.status, 401)

    const enrollment = await fetch(`${baseUrl}/api/agent/v1/enroll`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'short' }),
    })
    assert.equal(enrollment.status, 400)
  })
})
