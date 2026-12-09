import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { X509Certificate as NodeX509Certificate, createPublicKey, randomBytes, webcrypto } from 'node:crypto'
import 'reflect-metadata'
import {
  BasicConstraintsExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  Pkcs10CertificateRequestGenerator,
  SubjectAlternativeNameExtension,
  URL,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { createEnrollmentCertificateService } from '../src/enrollment-certificate-service.mjs'

cryptoProvider.set(webcrypto)

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DEVICE_ID = '11111111-1111-4111-8111-111111111111'

async function createTemporaryAuthority() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-enrollment-ca-'))
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const now = new Date('2030-01-15T12:00:00.000Z')
  const certificate = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Temporary Test CA',
    keys,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - 86_400_000),
    notAfter: new Date(now.getTime() + 365 * 86_400_000),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)
  const certificateFile = path.join(directory, 'ca-certificate.pem')
  const privateKeyFile = path.join(directory, 'ca-private-key.pem')
  const privateKey = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)
  await writeFile(certificateFile, certificate.toString('pem'), { mode: 0o600 })
  await writeFile(privateKeyFile, `-----BEGIN PRIVATE KEY-----\n${Buffer.from(privateKey).toString('base64')}\n-----END PRIVATE KEY-----\n`, { mode: 0o600 })
  return { directory, certificate, certificateFile, privateKeyFile, now }
}

test('signe une CSR Ed25519 vérifiée avec le SAN imposé par le deviceId', async () => {
  const authority = await createTemporaryAuthority()
  try {
    const agentKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
    const csr = await Pkcs10CertificateRequestGenerator.create({
      name: `CN=mlc-agent-${DEVICE_ID}`,
      keys: agentKeys,
      signingAlgorithm: ED25519,
    }, webcrypto)
    const service = createEnrollmentCertificateService({
      caCertificateFile: authority.certificateFile,
      caPrivateKeyFile: authority.privateKeyFile,
      now: () => authority.now,
      createSerial: () => randomBytes(20).toString('hex'),
    })

    const issued = await service.issueClientCertificate({ deviceId: DEVICE_ID, csrPem: csr.toString('pem') })
    const certificate = new NodeX509Certificate(issued.certificatePem)

    assert.equal(issued.serialHex.length, 40)
    assert.equal(issued.subjectAltName, `URI:urn:mlc:device:${DEVICE_ID}`)
    assert.equal(issued.notBefore, '2030-01-15T12:00:00.000Z')
    assert.equal(issued.notAfter, '2030-04-15T12:00:00.000Z')
    assert.match(issued.publicKeySha256, /^[a-f0-9]{64}$/)
    assert.match(issued.caCertificatePem, /BEGIN CERTIFICATE/)
    assert.equal(certificate.verify(createPublicKey(authority.certificate.toString('pem'))), true)
  } finally {
    await rm(authority.directory, { recursive: true, force: true })
  }
})

test('refuse une CSR non vérifiable sans produire de certificat', async () => {
  const authority = await createTemporaryAuthority()
  try {
    const service = createEnrollmentCertificateService({
      caCertificateFile: authority.certificateFile,
      caPrivateKeyFile: authority.privateKeyFile,
      now: () => authority.now,
    })

    await assert.rejects(
      service.issueClientCertificate({ deviceId: DEVICE_ID, csrPem: '-----BEGIN CERTIFICATE REQUEST-----\ninvalid\n-----END CERTIFICATE REQUEST-----\n' }),
      /CSR invalide/,
    )
  } finally {
    await rm(authority.directory, { recursive: true, force: true })
  }
})
