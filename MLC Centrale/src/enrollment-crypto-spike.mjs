import 'reflect-metadata'
import { randomBytes, webcrypto } from 'node:crypto'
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

const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ED25519 = Object.freeze({ name: 'Ed25519' })
const DAY_MILLISECONDS = 24 * 60 * 60 * 1_000

cryptoProvider.set(webcrypto)

function validateDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    throw new Error('deviceId est invalide.')
  }
}

function pem(label, data) {
  const encoded = Buffer.from(data).toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${label}-----\n${encoded}\n-----END ${label}-----\n`
}

export async function createEnrollmentCryptoSpike({ deviceId, now = new Date() }) {
  validateDeviceId(deviceId)
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error('now est invalide.')
  }

  const caKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const agentKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const notBefore = new Date(now.getTime() - DAY_MILLISECONDS)
  const caNotAfter = new Date(now.getTime() + 365 * DAY_MILLISECONDS)
  const agentNotAfter = new Date(now.getTime() + 90 * DAY_MILLISECONDS)
  const deviceUri = `urn:mlc:device:${deviceId}`

  const caCertificate = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Local Test CA',
    keys: caKeys,
    signingAlgorithm: ED25519,
    notBefore,
    notAfter: caNotAfter,
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)

  const csr = await Pkcs10CertificateRequestGenerator.create({
    name: `CN=mlc-agent-${deviceId}`,
    keys: agentKeys,
    signingAlgorithm: ED25519,
  }, webcrypto)

  const certificate = await X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject: `CN=mlc-agent-${deviceId}`,
    issuer: caCertificate.subject,
    publicKey: agentKeys.publicKey,
    signingKey: caKeys.privateKey,
    signingAlgorithm: ED25519,
    notBefore,
    notAfter: agentNotAfter,
    extensions: [
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([{ type: URL, value: deviceUri }]),
    ],
  }, webcrypto)

  return Object.freeze({
    privateKeyPem: pem('PRIVATE KEY', await webcrypto.subtle.exportKey('pkcs8', agentKeys.privateKey)),
    csrPem: csr.toString('pem'),
    certificatePem: certificate.toString('pem'),
    caCertificatePem: caCertificate.toString('pem'),
  })
}
