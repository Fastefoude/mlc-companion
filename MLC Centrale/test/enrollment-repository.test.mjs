import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createEnrollmentRepository } from '../src/enrollment-repository.mjs'

const deviceId = '11111111-1111-4111-8111-111111111111'
const invitationId = '22222222-2222-4222-8222-222222222222'
const certificateId = '33333333-3333-4333-8333-333333333333'
const auditId = '44444444-4444-4444-8444-444444444444'
const bootstrapToken = 'b'.repeat(43)
const certificate = {
  id: certificateId,
  serialHex: 'a'.repeat(32),
  publicKeySha256: 'c'.repeat(64),
  subjectAltName: `URI:urn:mlc:device:${deviceId}`,
  notBefore: '2026-11-27T12:00:00.000Z',
  notAfter: '2027-02-25T12:00:00.000Z',
}

function createHarness(results) {
  const calls = []
  let index = 0
  return {
    calls,
    client: {
      async connect() { calls.push(['connect']) },
      async query(sql, parameters = []) {
        calls.push(['query', sql, parameters])
        const result = results[index++] ?? { rows: [], rowCount: 0 }
        return { ...result, rowCount: result.rowCount ?? result.rows?.length ?? 0 }
      },
      async end() { calls.push(['end']) },
    },
  }
}

function createRepository(harness, { createId = () => auditId } = {}) {
  return createEnrollmentRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => harness.client,
    createId,
    createToken: () => bootstrapToken,
    now: () => new Date('2026-11-27T12:00:00.000Z'),
  })
}

test('createInvitation persiste seulement le hash du bootstrap et invalide une invitation active antérieure', async () => {
  const harness = createHarness([
    { rows: [] },
    { rows: [{ id: deviceId }] },
    { rows: [] },
    { rows: [{
      id: invitationId,
      device_id: deviceId,
      expires_at: '2026-11-27T12:15:00.000Z',
    }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createRepository(harness, { createId: () => invitationId })

  const issued = await repository.createInvitation({
    id: invitationId,
    deviceId,
    createdBy: 'operator-local',
    expiresAt: '2026-11-27T12:15:00.000Z',
  })

  assert.deepEqual(issued, {
    id: invitationId,
    deviceId,
    expiresAt: '2026-11-27T12:15:00.000Z',
    token: bootstrapToken,
  })
  const serializedCalls = JSON.stringify(harness.calls)
  assert.doesNotMatch(serializedCalls, new RegExp(bootstrapToken))
  const insert = harness.calls.find(([, sql]) => /INSERT INTO device_enrollment_invitations/i.test(sql))
  assert.ok(insert)
  assert.deepEqual(insert[2], [
    invitationId,
    deviceId,
    createHash('sha256').update(bootstrapToken).digest('hex'),
    '2026-11-27T12:15:00.000Z',
    'operator-local',
    undefined,
  ])
  assert.ok(harness.calls.some(([, sql]) => /UPDATE device_enrollment_invitations/i.test(sql)))
  assert.ok(harness.calls.some(([, sql]) => /INSERT INTO audit_log/i.test(sql)))
  assert.equal(harness.calls.at(-1)[0], 'end')
})

test('createInvitation ne réémet pas le bootstrap lorsque la clé d idempotence existe déjà', async () => {
  const harness = createHarness([
    { rows: [] },
    { rows: [{ id: deviceId }] },
    { rows: [{ id: invitationId, device_id: deviceId, expires_at: '2026-11-27T12:15:00.000Z' }] },
    { rows: [] },
  ])
  const repository = createRepository(harness)

  const issued = await repository.createInvitation({
    id: '55555555-5555-4555-8555-555555555555', deviceId, createdBy: 'operator-local',
    expiresAt: '2026-11-27T12:15:00.000Z', idempotencyKey: 'enrollment-invitation-001',
  })

  assert.deepEqual(issued, {
    id: invitationId, deviceId, expiresAt: '2026-11-27T12:15:00.000Z', token: null, wasCreated: false,
  })
  assert.equal(harness.calls.filter(([, sql]) => /INSERT INTO device_enrollment_invitations/i.test(sql)).length, 0)
})

test('consumeInvitation enregistre un seul certificat, enrôle l’appareil et inscrit un audit dans la transaction', async () => {
  const harness = createHarness([
    { rows: [] },
    { rows: [{ id: deviceId }] },
    { rows: [{ id: invitationId }] },
    { rows: [{
      id: certificateId,
      device_id: deviceId,
      serial_hex: certificate.serialHex,
      public_key_sha256: certificate.publicKeySha256,
      subject_alt_name: certificate.subjectAltName,
      not_before: certificate.notBefore,
      not_after: certificate.notAfter,
    }] },
    { rows: [{ id: deviceId }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createRepository(harness)

  const enrolled = await repository.consumeInvitation({
    deviceId,
    token: bootstrapToken,
    certificate,
    actorId: 'enrollment-service',
  })

  assert.deepEqual(enrolled, {
    id: certificateId,
    deviceId,
    serialHex: certificate.serialHex,
    publicKeySha256: certificate.publicKeySha256,
    subjectAltName: certificate.subjectAltName,
    notBefore: certificate.notBefore,
    notAfter: certificate.notAfter,
  })
  const updateInvitation = harness.calls.find(([, sql]) => /UPDATE device_enrollment_invitations/i.test(sql) && /consumed_at/i.test(sql))
  assert.ok(updateInvitation)
  assert.deepEqual(updateInvitation[2], [
    deviceId,
    createHash('sha256').update(bootstrapToken).digest('hex'),
  ])
  assert.ok(harness.calls.some(([, sql]) => /INSERT INTO device_certificates/i.test(sql)))
  assert.ok(harness.calls.some(([, sql]) => /UPDATE devices/i.test(sql) && /enrollment_state = 'enrolled'/i.test(sql)))
  const audit = harness.calls.find(([, sql]) => /INSERT INTO audit_log/i.test(sql))
  assert.ok(audit)
  assert.equal(audit[2][3], 'device.enrollment.succeeded')
  assert.ok(harness.calls.some(([, sql]) => sql === 'COMMIT'))
})

test('consumeInvitation résout l appareil sous verrou puis signe et persiste le certificat dans la transaction', async () => {
  const harness = createHarness([
    { rows: [] },
    { rows: [{ id: invitationId, device_id: deviceId }] },
    { rows: [{ id: invitationId }] },
    { rows: [{
      id: certificateId, device_id: deviceId, serial_hex: certificate.serialHex,
      public_key_sha256: certificate.publicKeySha256, subject_alt_name: certificate.subjectAltName,
      not_before: certificate.notBefore, not_after: certificate.notAfter,
    }] },
    { rows: [{ id: deviceId }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createRepository(harness)
  const issuedFor = []

  const enrolled = await repository.consumeInvitation({
    token: bootstrapToken,
    actorId: 'enrollment-service',
    issueCertificate: async ({ deviceId: resolvedDeviceId }) => {
      issuedFor.push(resolvedDeviceId)
      return { id: certificateId, ...certificate }
    },
  })

  assert.equal(enrolled.id, certificateId)
  assert.deepEqual(issuedFor, [deviceId])
  const lockedInvitation = harness.calls.find(([, sql]) => /SELECT i\.id, i\.device_id/i.test(sql) && /FOR UPDATE/i.test(sql))
  assert.ok(lockedInvitation)
  assert.deepEqual(lockedInvitation[2], [createHash('sha256').update(bootstrapToken).digest('hex')])
})

test('renewCertificate verrouille l appareil enrolled et son certificat actif, signe puis remplace le certificat dans une transaction', async () => {
  const activeCertificateId = '55555555-5555-4555-8555-555555555555'
  const csrPem = 'csr-transmise-par-le-routeur'
  const harness = createHarness([
    { rows: [] },
    { rows: [{ device_id: deviceId, certificate_id: activeCertificateId }] },
    { rows: [{
      id: certificateId,
      device_id: deviceId,
      serial_hex: certificate.serialHex,
      public_key_sha256: certificate.publicKeySha256,
      subject_alt_name: certificate.subjectAltName,
      not_before: certificate.notBefore,
      not_after: certificate.notAfter,
    }] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createRepository(harness)
  const signingCalls = []

  const renewed = await repository.renewCertificate({
    deviceId,
    csrPem,
    actorId: 'certificate-renewal-service',
    issueCertificate: async (input) => {
      signingCalls.push(input)
      return certificate
    },
  })

  assert.deepEqual(signingCalls, [{ deviceId, csrPem }])
  assert.deepEqual(renewed, {
    id: certificateId,
    deviceId,
    serialHex: certificate.serialHex,
    publicKeySha256: certificate.publicKeySha256,
    subjectAltName: certificate.subjectAltName,
    notBefore: certificate.notBefore,
    notAfter: certificate.notAfter,
  })
  const locked = harness.calls.find(([, sql]) => /FROM devices d/i.test(sql) && /JOIN device_certificates c/i.test(sql) && /FOR UPDATE/i.test(sql))
  assert.ok(locked)
  assert.deepEqual(locked[2], [deviceId])
  const replacement = harness.calls.find(([, sql]) => /WITH revoked AS/i.test(sql) && /UPDATE device_certificates/i.test(sql) && /INSERT INTO device_certificates/i.test(sql) && /replaced_by_certificate_id/i.test(sql))
  assert.ok(replacement)
  assert.deepEqual(replacement[2], [
    activeCertificateId, certificateId, deviceId, certificate.serialHex,
    certificate.publicKeySha256, certificate.subjectAltName, certificate.notBefore, certificate.notAfter,
  ])
  const audit = harness.calls.find(([, sql]) => /INSERT INTO audit_log/i.test(sql))
  assert.ok(audit)
  assert.equal(audit[2][3], 'device.certificate.renewed')
  assert.doesNotMatch(JSON.stringify(audit[2]), /csr|private|pem/i)
  assert.ok(harness.calls.some(([, sql]) => sql === 'COMMIT'))
})

test('renewCertificate annule la transaction sans persister ni révoquer si la signature échoue', async () => {
  const activeCertificateId = '55555555-5555-4555-8555-555555555555'
  const harness = createHarness([
    { rows: [] },
    { rows: [{ device_id: deviceId, certificate_id: activeCertificateId }] },
  ])
  const repository = createRepository(harness)

  await assert.rejects(
    repository.renewCertificate({
      deviceId,
      csrPem: 'csr-transmise-par-le-routeur',
      actorId: 'certificate-renewal-service',
      issueCertificate: async () => { throw new Error('signature indisponible') },
    }),
    /signature indisponible/,
  )

  assert.equal(harness.calls.some(([, sql]) => /WITH revoked AS|INSERT INTO device_certificates|UPDATE device_certificates/i.test(sql)), false)
  assert.equal(harness.calls.some(([, sql]) => /INSERT INTO audit_log/i.test(sql)), false)
  assert.equal(harness.calls.some(([, sql]) => sql === 'COMMIT'), false)
  assert.ok(harness.calls.some(([, sql]) => sql === 'ROLLBACK'))
  assert.equal(harness.calls.at(-1)[0], 'end')
})

test('authenticateMtls autorise uniquement un certificat actif lié à un appareil enrolled non révoqué', async () => {
  const harness = createHarness([
    { rows: [] },
    { rows: [{ id: deviceId, device_public_id: 'mlc-agent-mtls-001' }] },
    { rows: [] },
  ])
  const repository = createRepository(harness)

  const device = await repository.authenticateMtls({
    serialHex: 'a'.repeat(40),
    publicKeySha256: 'b'.repeat(64),
    subjectAltName: `URI:urn:mlc:device:${deviceId}`,
  })

  assert.deepEqual(device, { id: deviceId, devicePublicId: 'mlc-agent-mtls-001' })
  const lookup = harness.calls.find(([, sql]) => /FROM device_certificates c/i.test(sql))
  assert.ok(lookup)
  assert.match(lookup[1], /c\.revoked_at IS NULL/i)
  assert.match(lookup[1], /c\.not_before <= now\(\)/i)
  assert.match(lookup[1], /c\.not_after > now\(\)/i)
  assert.match(lookup[1], /d\.enrollment_state = 'enrolled'/i)
  assert.match(lookup[1], /d\.revoked_at IS NULL/i)
  assert.deepEqual(lookup[2], ['a'.repeat(40), 'b'.repeat(64), `URI:urn:mlc:device:${deviceId}`])
})

test('revokeDeviceEnrollment révoque l’appareil, les invitations et certificats actifs avec un audit expurgé', async () => {
  const harness = createHarness([
    { rows: [] },
    { rows: [{ id: deviceId }] },
    { rows: [] },
    { rows: [] },
    { rows: [] },
    { rows: [] },
  ])
  const repository = createRepository(harness)

  assert.equal(await repository.revokeDeviceEnrollment({
    deviceId,
    actorId: 'operator-local',
    reason: 'device-retired',
  }), true)

  assert.ok(harness.calls.some(([, sql]) => /UPDATE devices/i.test(sql) && /enrollment_state = 'revoked'/i.test(sql)))
  assert.ok(harness.calls.some(([, sql]) => /UPDATE device_enrollment_invitations/i.test(sql) && /revoked_at/i.test(sql)))
  assert.ok(harness.calls.some(([, sql]) => /UPDATE device_certificates/i.test(sql) && /revoked_at/i.test(sql)))
  const audit = harness.calls.find(([, sql]) => /INSERT INTO audit_log/i.test(sql))
  assert.ok(audit)
  assert.doesNotMatch(JSON.stringify(audit[2]), /bootstrap|token|private/i)
})

test('refuse les entrées hors contrat avant toute connexion PostgreSQL', async () => {
  const repository = createEnrollmentRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.createInvitation({
      id: invitationId,
      deviceId,
      createdBy: 'operator-local',
      expiresAt: 'not-a-date',
    }),
    /expiresAt/,
  )
  await assert.rejects(
    repository.consumeInvitation({
      deviceId,
      token: 'court',
      certificate,
      actorId: 'enrollment-service',
    }),
    /token/,
  )
})
