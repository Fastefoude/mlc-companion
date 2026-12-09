import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { generateKeyPairSync, randomBytes, webcrypto } from 'node:crypto'
import 'reflect-metadata'
import {
  BasicConstraintsExtension,
  DNS,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  URL,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { createHealthServer } from '../src/http-server.mjs'
import { createMtlsAuthenticator } from '../src/mtls-authenticator.mjs'

cryptoProvider.set(webcrypto)

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const DAY = 24 * 60 * 60 * 1_000

function pem(label, data) {
  const encoded = Buffer.from(data).toString('base64').replace(/(.{64})/g, '$1\n')
  return `-----BEGIN ${label}-----\n${encoded}\n-----END ${label}-----\n`
}

async function issueCertificate({ subject, publicKey, ca, caPrivateKey, now, extensions }) {
  return X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject,
    issuer: ca.subject,
    publicKey,
    signingKey: caPrivateKey,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + DAY),
    extensions,
  }, webcrypto)
}

async function createTlsKeyPair() {
  const keys = generateKeyPairSync('ed25519')
  return {
    publicKey: await webcrypto.subtle.importKey('spki', keys.publicKey.export({ type: 'spki', format: 'der' }), ED25519, true, ['verify']),
    privateKeyPem: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

async function createTlsMaterials() {
  const now = new Date()
  const caKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const serverKeys = await createTlsKeyPair()
  const clientKeys = await createTlsKeyPair()
  const ca = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Listener Test CA', keys: caKeys, signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY), notAfter: new Date(now.getTime() + DAY),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)
  const server = await issueCertificate({
    subject: 'CN=localhost', publicKey: serverKeys.publicKey, ca, caPrivateKey: caKeys.privateKey, now,
    extensions: [
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([{ type: DNS, value: 'localhost' }]),
    ],
  })
  const client = await issueCertificate({
    subject: `CN=mlc-agent-${DEVICE_ID}`, publicKey: clientKeys.publicKey, ca, caPrivateKey: caKeys.privateKey, now,
    extensions: [
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([{ type: URL, value: `urn:mlc:device:${DEVICE_ID}` }]),
    ],
  })
  return {
    caCertificatePem: ca.toString('pem'),
    serverCertificatePem: server.toString('pem'),
    serverPrivateKeyPem: serverKeys.privateKeyPem,
    clientCertificatePem: client.toString('pem'),
    clientPrivateKeyPem: clientKeys.privateKeyPem,
  }
}

function request({ port, tls, clientCertificatePem, clientPrivateKeyPem } = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1', port, servername: 'localhost', path: '/api/agent/v1/mtls/identity', method: 'GET',
      ca: tls.caCertificatePem, cert: clientCertificatePem, key: clientPrivateKeyPem, rejectUnauthorized: true,
    }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({ statusCode: response.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }))
    })
    request.once('error', reject)
    request.end()
  })
}

test('le listener HTTPS loopback vérifie la CA client et fournit le socket autorisé à la verticale mTLS', async () => {
  const tls = await createTlsMaterials()
  const inputs = []
  const server = createHealthServer({
    database: { ping: async () => true },
    tls: {
      key: tls.serverPrivateKeyPem,
      cert: tls.serverCertificatePem,
      ca: tls.caCertificatePem,
    },
    mtlsAuthenticator: createMtlsAuthenticator({
      mtlsRepository: {
        authenticate: async (input) => {
          inputs.push(input)
          return { id: DEVICE_ID, devicePublicId: 'mlc-agent-mtls-001' }
        },
      },
    }),
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const accepted = await request({
      port, tls, clientCertificatePem: tls.clientCertificatePem, clientPrivateKeyPem: tls.clientPrivateKeyPem,
    })
    assert.equal(accepted.statusCode, 200)
    assert.deepEqual(accepted.body, { deviceId: DEVICE_ID, devicePublicId: 'mlc-agent-mtls-001' })
    assert.equal(inputs.length, 1)

    const rejected = await request({ port, tls })
    assert.equal(rejected.statusCode, 401)
    assert.deepEqual(rejected.body, { error: 'mtls_requis' })
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
})
