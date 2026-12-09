import 'reflect-metadata'
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import test from 'node:test'
import { Pkcs10CertificateRequest, cryptoProvider } from '@peculiar/x509'
import { createEnrollmentCsr } from '../src/identity.mjs'

const ED25519 = Object.freeze({ name: 'Ed25519' })
cryptoProvider.set(webcrypto)

function pemToDer(pem, label) {
  const match = new RegExp(`-----BEGIN ${label}-----\\s*([A-Za-z0-9+/=\\s]+)-----END ${label}-----`).exec(pem)
  assert.ok(match)
  const bytes = Buffer.from(match[1].replace(/\s/g, ''), 'base64')
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

test('createEnrollmentCsr génère une clé Ed25519 locale liée à une CSR PKCS#10 sans exposer la clé', async () => {
  const identity = await createEnrollmentCsr()

  assert.match(identity.privateKeyPem, /BEGIN PRIVATE KEY/)
  assert.match(identity.csrPem, /BEGIN CERTIFICATE REQUEST/)
  assert.doesNotMatch(identity.csrPem, /PRIVATE KEY/)

  const privateKey = await webcrypto.subtle.importKey(
    'pkcs8',
    pemToDer(identity.privateKeyPem, 'PRIVATE KEY'),
    ED25519,
    false,
    ['sign'],
  )
  const csr = new Pkcs10CertificateRequest(identity.csrPem)
  assert.equal(await csr.verify(webcrypto), true)

  const payload = new TextEncoder().encode('mlc-agent-csr-key-pair')
  const signature = await webcrypto.subtle.sign(ED25519, privateKey, payload)
  const publicKey = await csr.publicKey.export(ED25519, ['verify'], webcrypto)
  assert.equal(await webcrypto.subtle.verify(ED25519, publicKey, signature, payload), true)
})
