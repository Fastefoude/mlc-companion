import 'reflect-metadata'
import { createHash, createPrivateKey, randomBytes, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  KeyUsageFlags,
  KeyUsagesExtension,
  Pkcs10CertificateRequest,
  SubjectAlternativeNameExtension,
  URL,
  X509Certificate,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'

const DEVICE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ED25519 = Object.freeze({ name: 'Ed25519' })
const VALIDITY_MILLISECONDS = 90 * 24 * 60 * 60 * 1_000

cryptoProvider.set(webcrypto)

function requireDeviceId(deviceId) {
  if (typeof deviceId !== 'string' || !DEVICE_ID_PATTERN.test(deviceId)) {
    throw new Error('deviceId est invalide.')
  }
}

function requirePem(value, field) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32 * 1024) {
    throw new Error(`${field} est invalide.`)
  }
}

function toIso(date) {
  return date.toISOString()
}

function asArrayBuffer(value) {
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
}

/**
 * Algorithme de signature de la CA, dérivé de son certificat.
 *
 * Ed25519 reste accepté (PKI existantes, agents déjà équipés), mais une CA
 * P-256 est désormais possible : Windows/schannel refuse une demande de
 * certificat client dont la liste d'autorités contient une CA Ed25519, ce qui
 * rendait l'interface HTTPS inaccessible aux navigateurs.
 */
function authoritySigningAlgorithm(certificate) {
  const algorithm = certificate.publicKey?.algorithm
  const name = algorithm?.name
  if (name === 'Ed25519') return ED25519
  if (name === 'ECDSA') {
    const oids = { '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521' }
    const curve = algorithm.namedCurve
    const normalized = curve === 'P-256' || curve === 'P-384' || curve === 'P-521' ? curve : oids[curve]
    if (!normalized) throw new Error('courbe CA non supportée')
    return { name: 'ECDSA', namedCurve: normalized }
  }
  throw new Error('algorithme CA non supporté')
}

async function loadAuthority({ caCertificateFile, caPrivateKeyFile, readText }) {
  let certificatePem
  let privateKeyPem
  try {
    [certificatePem, privateKeyPem] = await Promise.all([readText(caCertificateFile), readText(caPrivateKeyFile)])
  } catch {
    throw new Error('CA de développement indisponible.')
  }

  let certificate
  let privateKey
  let algorithm
  try {
    certificate = new X509Certificate(certificatePem)
    algorithm = authoritySigningAlgorithm(certificate)
    const privateDer = createPrivateKey(privateKeyPem).export({ format: 'der', type: 'pkcs8' })
    privateKey = await webcrypto.subtle.importKey('pkcs8', asArrayBuffer(privateDer), algorithm, false, ['sign'])
  } catch {
    throw new Error('CA de développement invalide.')
  }

  try {
    const challenge = new TextEncoder().encode('mlc-enrollment-ca-key-match')
    // WebCrypto exige un hash explicite pour signer/vérifier en ECDSA ;
    // importKey et export n'en veulent pas.
    const operationAlgorithm = algorithm.name === 'ECDSA'
      ? { ...algorithm, hash: { name: 'SHA-256' } }
      : algorithm
    const signature = await webcrypto.subtle.sign(operationAlgorithm, privateKey, challenge)
    const publicKey = await certificate.publicKey.export(algorithm, ['verify'], webcrypto)
    if (!await webcrypto.subtle.verify(operationAlgorithm, publicKey, signature, challenge)) {
      throw new Error('mismatch')
    }
  } catch {
    throw new Error('CA de développement incohérente.')
  }

  return Object.freeze({ certificate, certificatePem, privateKey, signingAlgorithm: algorithm })
}

export function createEnrollmentCertificateService({
  caCertificateFile,
  caPrivateKeyFile,
  readText = (file) => readFile(file, 'utf8'),
  now = () => new Date(),
  createSerial = () => randomBytes(20).toString('hex'),
} = {}) {
  if (typeof caCertificateFile !== 'string' || caCertificateFile.length === 0) {
    throw new Error('caCertificateFile est requis.')
  }
  if (typeof caPrivateKeyFile !== 'string' || caPrivateKeyFile.length === 0) {
    throw new Error('caPrivateKeyFile est requis.')
  }
  if (typeof readText !== 'function' || typeof now !== 'function' || typeof createSerial !== 'function') {
    throw new Error('Les dépendances du service de certificats sont invalides.')
  }

  let authorityPromise
  const authority = () => {
    authorityPromise ??= loadAuthority({ caCertificateFile, caPrivateKeyFile, readText })
    return authorityPromise
  }

  return Object.freeze({
    /** Certificat public de la CA d'enrôlement : matière non secrète embarquée
     *  dans le code d'enrôlement pour ancrer TLS dès le premier contact. */
    async enrollmentCaCertificatePem() {
      const ca = await authority()
      return ca.certificatePem
    },

    async issueClientCertificate({ deviceId, csrPem }) {
      requireDeviceId(deviceId)
      requirePem(csrPem, 'csrPem')

      let csr
      try {
        csr = new Pkcs10CertificateRequest(csrPem)
        if (!await csr.verify(webcrypto)) throw new Error('signature')
        if (csr.publicKey.algorithm.name !== 'Ed25519') throw new Error('algorithm')
      } catch {
        throw new Error('CSR invalide.')
      }

      const issuedAt = now()
      if (!(issuedAt instanceof Date) || Number.isNaN(issuedAt.getTime())) {
        throw new Error('now est invalide.')
      }
      const serialHex = createSerial()
      if (typeof serialHex !== 'string' || !/^[a-f0-9]{16,128}$/i.test(serialHex)) {
        throw new Error('serial invalide.')
      }

      const ca = await authority()
      const subjectAltName = `URI:urn:mlc:device:${deviceId}`
      const notBefore = new Date(issuedAt.getTime())
      const notAfter = new Date(issuedAt.getTime() + VALIDITY_MILLISECONDS)
      const certificate = await X509CertificateGenerator.create({
        serialNumber: serialHex,
        subject: `CN=mlc-agent-${deviceId}`,
        issuer: ca.certificate.subject,
        publicKey: csr.publicKey,
        signingKey: ca.privateKey,
        signingAlgorithm: ca.signingAlgorithm,
        notBefore,
        notAfter,
        extensions: [
          new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
          new SubjectAlternativeNameExtension([{ type: URL, value: `urn:mlc:device:${deviceId}` }]),
        ],
      }, webcrypto)
      const publicKey = await csr.publicKey.export(ED25519, ['verify'], webcrypto)
      const publicKeyDer = await webcrypto.subtle.exportKey('spki', publicKey)

      return Object.freeze({
        serialHex: serialHex.toLowerCase(),
        publicKeySha256: createHash('sha256').update(Buffer.from(publicKeyDer)).digest('hex'),
        subjectAltName,
        notBefore: toIso(notBefore),
        notAfter: toIso(notAfter),
        certificatePem: certificate.toString('pem'),
        caCertificatePem: ca.certificatePem,
      })
    },
  })
}
