import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import 'reflect-metadata'
import {
  SubjectAlternativeNameExtension,
  URL,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { createMtlsAuthenticator } from '../src/mtls-authenticator.mjs'

cryptoProvider.set(webcrypto)

const ED25519 = Object.freeze({ name: 'Ed25519' })
const deviceId = '11111111-1111-4111-8111-111111111111'

async function createCertificate() {
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  return X509CertificateGenerator.createSelfSigned({
    name: `CN=mlc-agent-${deviceId}`,
    keys,
    signingAlgorithm: ED25519,
    notBefore: new Date('2030-01-01T00:00:00.000Z'),
    notAfter: new Date('2030-04-01T00:00:00.000Z'),
    extensions: [new SubjectAlternativeNameExtension([{ type: URL, value: `urn:mlc:device:${deviceId}` }])],
  }, webcrypto)
}

test('authentifie un certificat TLS autorisé par serial, SPKI, SAN et état PostgreSQL sans consulter Bearer', async () => {
  const certificate = await createCertificate()
  const calls = []
  const authenticator = createMtlsAuthenticator({
    mtlsRepository: {
      authenticate: async (input) => {
        calls.push(input)
        return { id: deviceId, devicePublicId: 'mlc-agent-mtls-001' }
      },
    },
  })

  const result = await authenticator.authenticate({
    headers: { authorization: `Bearer ${'a'.repeat(43)}` },
    socket: {
      authorized: true,
      getPeerCertificate: () => ({ raw: Buffer.from(certificate.rawData) }),
    },
  })

  assert.deepEqual(result, { configured: true, device: { id: deviceId, devicePublicId: 'mlc-agent-mtls-001' }, identity: calls[0] })
  assert.deepEqual(calls, [{
    serialHex: certificate.serialNumber.replaceAll(':', '').toLowerCase(),
    publicKeySha256: createHash('sha256').update(Buffer.from(certificate.publicKey.rawData)).digest('hex'),
    subjectAltName: `URI:urn:mlc:device:${deviceId}`,
  }])
})

test('refuse un socket TLS non autorisé sans consulter PostgreSQL', async () => {
  let calls = 0
  const authenticator = createMtlsAuthenticator({
    mtlsRepository: { authenticate: async () => { calls += 1; return null } },
  })

  const result = await authenticator.authenticate({ socket: { authorized: false } })

  assert.deepEqual(result, { configured: true, device: null })
  assert.equal(calls, 0)
})
