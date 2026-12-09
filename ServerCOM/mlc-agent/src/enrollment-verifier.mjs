import 'reflect-metadata'
import { X509Certificate as NodeX509Certificate, webcrypto } from 'node:crypto'
import { Pkcs10CertificateRequest, cryptoProvider } from '@peculiar/x509'

const ED25519 = Object.freeze({ name: 'Ed25519' })
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n?$/
const PRIVATE_KEY = /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----\n?$/
const CSR = /^-----BEGIN CERTIFICATE REQUEST-----\n[\s\S]+\n-----END CERTIFICATE REQUEST-----\n?$/

cryptoProvider.set(webcrypto)

function unavailable() {
  const error = new Error('Identité émise mlc-agent invalide.')
  error.code = 'MLC_AGENT_ENROLLMENT_UNAVAILABLE'
  return error
}

export async function verifyIssuedIdentity({ bootstrap, generated, issued } = {}) {
  if (!bootstrap?.enrollmentCa || typeof bootstrap.enrollmentCa.certificatePem !== 'string'
    || !generated || !PRIVATE_KEY.test(generated.privateKeyPem) || !CSR.test(generated.csrPem)
    || !issued || !CERTIFICATE.test(issued.certificatePem)
    || typeof issued.caCertificatePem !== 'string' || issued.caCertificatePem !== bootstrap.enrollmentCa.certificatePem) throw unavailable()

  try {
    const csr = new Pkcs10CertificateRequest(generated.csrPem)
    if (!await csr.verify(webcrypto) || csr.publicKey.algorithm.name !== 'Ed25519') throw unavailable()

    const caCertificate = new NodeX509Certificate(bootstrap.enrollmentCa.certificatePem)
    const certificate = new NodeX509Certificate(issued.certificatePem)
    if (!certificate.verify(caCertificate.publicKey)) throw unavailable()

    const csrPublicKey = await csr.publicKey.export(ED25519, ['verify'], webcrypto)
    const csrSpki = Buffer.from(await webcrypto.subtle.exportKey('spki', csrPublicKey))
    const certificateSpki = certificate.publicKey.export({ format: 'der', type: 'spki' })
    if (!csrSpki.equals(certificateSpki)) throw unavailable()

    return Object.freeze({
      privateKeyPem: generated.privateKeyPem,
      certificatePem: issued.certificatePem,
      caCertificatePem: issued.caCertificatePem,
    })
  } catch (error) {
    if (error?.code === 'MLC_AGENT_ENROLLMENT_UNAVAILABLE') throw error
    throw unavailable()
  }
}
