import 'reflect-metadata'
import { generateKeyPairSync, webcrypto } from 'node:crypto'
import { Pkcs10CertificateRequestGenerator, cryptoProvider } from '@peculiar/x509'

const ED25519 = Object.freeze({ name: 'Ed25519' })

cryptoProvider.set(webcrypto)

function asArrayBuffer(value) {
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
}

export async function createEnrollmentCsr() {
  const nodeKeys = generateKeyPairSync('ed25519')
  const privateKeyDer = nodeKeys.privateKey.export({ format: 'der', type: 'pkcs8' })
  const publicKeyDer = nodeKeys.publicKey.export({ format: 'der', type: 'spki' })
  const keys = {
    privateKey: await webcrypto.subtle.importKey('pkcs8', asArrayBuffer(privateKeyDer), ED25519, false, ['sign']),
    publicKey: await webcrypto.subtle.importKey('spki', asArrayBuffer(publicKeyDer), ED25519, true, ['verify']),
  }
  const csr = await Pkcs10CertificateRequestGenerator.create({
    name: 'CN=mlc-agent',
    keys,
    signingAlgorithm: ED25519,
  }, webcrypto)

  return Object.freeze({
    privateKeyPem: nodeKeys.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    csrPem: csr.toString('pem'),
  })
}
