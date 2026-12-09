import 'reflect-metadata'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, webcrypto } from 'node:crypto'
import {
  BasicConstraintsExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  Pkcs10CertificateRequest,
  SubjectAlternativeNameExtension,
  URL,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { createEnrollmentCsr } from '../src/identity.mjs'
import { verifyIssuedIdentity } from '../src/enrollment-verifier.mjs'

const ED25519 = Object.freeze({ name: 'Ed25519' })
cryptoProvider.set(webcrypto)

async function issueFor(generated) {
  const caKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const now = new Date('2030-01-15T12:00:00.000Z')
  const caCertificate = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Enrollment Test CA',
    keys: caKeys,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - 1_000),
    notAfter: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1_000),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign, true),
    ],
  }, webcrypto)
  const csr = new Pkcs10CertificateRequest(generated.csrPem)
  const certificate = await X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject: 'CN=mlc-agent-enrolled',
    issuer: caCertificate.subject,
    publicKey: csr.publicKey,
    signingKey: caKeys.privateKey,
    signingAlgorithm: ED25519,
    notBefore: now,
    notAfter: new Date(now.getTime() + 90 * 24 * 60 * 60 * 1_000),
    extensions: [
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([{ type: URL, value: 'urn:mlc:device:11111111-1111-4111-8111-111111111111' }]),
    ],
  }, webcrypto)
  return {
    caCertificatePem: caCertificate.toString('pem'),
    certificatePem: certificate.toString('pem'),
  }
}

test('verifyIssuedIdentity accepte seulement le certificat signé par la CA bootstrap et lié à la CSR locale', async () => {
  const generated = await createEnrollmentCsr()
  const issuedMaterial = await issueFor(generated)
  const bootstrap = Object.freeze({
    enrollmentCa: Object.freeze({ certificatePem: issuedMaterial.caCertificatePem }),
  })
  const issued = Object.freeze({
    certificatePem: issuedMaterial.certificatePem,
    caCertificatePem: issuedMaterial.caCertificatePem,
  })

  assert.deepEqual(await verifyIssuedIdentity({ bootstrap, generated, issued }), {
    privateKeyPem: generated.privateKeyPem,
    certificatePem: issued.certificatePem,
    caCertificatePem: issued.caCertificatePem,
  })
})

test('verifyIssuedIdentity refuse un certificat signé par une autre CA que celle du bootstrap', async () => {
  const generated = await createEnrollmentCsr()
  const issuedByUnexpectedCa = await issueFor(generated)
  const expectedCa = await issueFor(generated)
  const bootstrap = Object.freeze({
    enrollmentCa: Object.freeze({ certificatePem: expectedCa.caCertificatePem }),
  })

  await assert.rejects(
    verifyIssuedIdentity({
      bootstrap,
      generated,
      issued: {
        certificatePem: issuedByUnexpectedCa.certificatePem,
        caCertificatePem: expectedCa.caCertificatePem,
      },
    }),
    { code: 'MLC_AGENT_ENROLLMENT_UNAVAILABLE' },
  )
})
