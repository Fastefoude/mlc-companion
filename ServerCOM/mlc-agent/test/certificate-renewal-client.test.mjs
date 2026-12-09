import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, webcrypto } from 'node:crypto'
import 'reflect-metadata'
import {
  BasicConstraintsExtension,
  KeyUsageFlags,
  KeyUsagesExtension,
  Pkcs10CertificateRequest,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { createEnrollmentCsr } from '../src/identity.mjs'
import { createCertificateRenewalClient, needsRenewal } from '../src/certificate-renewal-client.mjs'

cryptoProvider.set(webcrypto)

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DAY = 24 * 60 * 60 * 1_000
const DEVICE_ID = '22222222-2222-4222-8222-222222222222'
const CONFIGURATION = Object.freeze({ central: Object.freeze({ baseUrl: 'https://localhost:8443' }) })

async function createCa() {
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const certificate = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Renewal CA',
    keys,
    signingAlgorithm: ED25519,
    notBefore: new Date(Date.now() - DAY),
    notAfter: new Date(Date.now() + 365 * DAY),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)
  return { certificate, keys }
}

async function issueForPublicKey(publicKey, ca, expiresInDays) {
  return await X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject: `CN=mlc-agent-${DEVICE_ID}`,
    issuer: ca.certificate.subject,
    publicKey,
    signingKey: ca.keys.privateKey,
    signingAlgorithm: ED25519,
    notBefore: new Date(Date.now() - DAY),
    notAfter: new Date(Date.now() + expiresInDays * DAY),
    extensions: [new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true)],
  }, webcrypto)
}

function fakeRequest(handler) {
  const calls = []
  const request = (options, onResponse) => {
    calls.push(options)
    const result = handler(options)
    const response = {
      statusCode: result.statusCode,
      headers: result.headers ?? { 'content-type': 'application/json' },
      on(event, cb) {
        if (event === 'data' && result.body) cb(Buffer.from(JSON.stringify(result.body)))
        return response
      },
      once(event, cb) {
        if (event === 'end') queueMicrotask(cb)
        return response
      },
    }
    queueMicrotask(() => onResponse(response))
    return {
      once() { return this },
      write() { return this },
      end() { return this },
      destroy() { return this },
    }
  }
  return { calls, request }
}

test('needsRenewal cible la fenêtre de 30 jours et refuse un certificat illisible', async () => {
  const ca = await createCa()
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const soon = (await issueForPublicKey(keys.publicKey, ca, 10)).toString('pem')
  const later = (await issueForPublicKey(keys.publicKey, ca, 89)).toString('pem')

  assert.equal(needsRenewal({ certificatePem: soon }), true)
  assert.equal(needsRenewal({ certificatePem: later }), false)
  assert.equal(needsRenewal({ certificatePem: later, renewBeforeDays: 120 }), true)
  assert.throws(() => needsRenewal({ certificatePem: 'pas-un-pem' }), {
    code: 'MLC_AGENT_RENEWAL_UNAVAILABLE',
  })
})

test('renewIfNeeded n émet aucune requête lorsque le certificat n entre pas dans la fenêtre', async () => {
  const ca = await createCa()
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const later = (await issueForPublicKey(keys.publicKey, ca, 89)).toString('pem')
  const { calls, request } = fakeRequest(() => ({ statusCode: 500 }))
  const client = createCertificateRenewalClient({
    loadIdentity: () => ({
      privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
      clientCertificatePem: later,
      caCertificatePem: ca.certificate.toString('pem'),
    }),
    request,
  })

  assert.deepEqual(await client.renewIfNeeded({ configuration: CONFIGURATION }), { renewed: false })
  assert.equal(calls.length, 0)
})

test('renew envoie seulement la nouvelle CSR en mTLS et retourne le matériau vérifié', async () => {
  const ca = await createCa()
  const caPem = ca.certificate.toString('pem')
  const currentKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const currentCert = (await issueForPublicKey(currentKeys.publicKey, ca, 10)).toString('pem')

  let issuedPem
  const { calls, request } = fakeRequest(() => ({
    statusCode: 201,
    body: {
      certificateId: randomUUID(),
      certificatePem: issuedPem,
      caCertificatePem: caPem,
      serialHex: 'a'.repeat(40),
      subjectAltName: `URI:urn:mlc:device:${DEVICE_ID}`,
      notBefore: new Date().toISOString(),
      notAfter: new Date(Date.now() + 90 * DAY).toISOString(),
    },
  }))

  const client = createCertificateRenewalClient({
    loadIdentity: () => ({
      privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
      clientCertificatePem: currentCert,
      caCertificatePem: caPem,
    }),
    request,
    createCsr: async () => {
      const generated = await createEnrollmentCsr()
      const csr = new Pkcs10CertificateRequest(generated.csrPem)
      issuedPem = (await issueForPublicKey(csr.publicKey, ca, 90)).toString('pem')
      return generated
    },
  })

  const renewed = await client.renew({ configuration: CONFIGURATION })
  assert.equal(renewed.renewed, true)
  assert.match(renewed.identity.privateKeyPem, /BEGIN PRIVATE KEY/)
  assert.equal(renewed.identity.clientCertificatePem, issuedPem)
  assert.equal(renewed.identity.caCertificatePem, caPem)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].path, '/api/agent/v1/certificates/renew')
  assert.equal(calls[0].cert, currentCert)
  assert.equal(calls[0].ca, caPem)
  assert.equal(calls[0].rejectUnauthorized, true)
  assert.equal(calls[0].minVersion, 'TLSv1.3')
})

test('renew refuse un refus HTTP ou un certificat signé par une autre CA', async () => {
  const ca = await createCa()
  const otherCa = await createCa()
  const caPem = ca.certificate.toString('pem')
  const currentKeys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  const currentCert = (await issueForPublicKey(currentKeys.publicKey, ca, 10)).toString('pem')

  for (const variant of ['refus', 'autre-ca']) {
    let issuedPem
    const { request } = fakeRequest(() => (variant === 'refus'
      ? { statusCode: 401, body: { error: 'mtls_requis' } }
      : {
        statusCode: 201,
        body: {
          certificateId: randomUUID(),
          certificatePem: issuedPem,
          caCertificatePem: variant === 'autre-ca' ? otherCa.certificate.toString('pem') : caPem,
          serialHex: 'b'.repeat(40),
          subjectAltName: `URI:urn:mlc:device:${DEVICE_ID}`,
          notBefore: new Date().toISOString(),
          notAfter: new Date(Date.now() + 90 * DAY).toISOString(),
        },
      }))

    const client = createCertificateRenewalClient({
      loadIdentity: () => ({
        privateKeyPem: '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
        clientCertificatePem: currentCert,
        caCertificatePem: caPem,
      }),
      request,
      createCsr: async () => {
        const generated = await createEnrollmentCsr()
        const csr = new Pkcs10CertificateRequest(generated.csrPem)
        issuedPem = (await issueForPublicKey(csr.publicKey, otherCa, 90)).toString('pem')
        return generated
      },
    })

    await assert.rejects(client.renew({ configuration: CONFIGURATION }), (error) => {
      assert.equal(error.code, 'MLC_AGENT_RENEWAL_UNAVAILABLE')
      assert.equal(error.message, 'Renouvellement mlc-agent indisponible.')
      assert.doesNotMatch(String(error.stack), /mtls_requis/)
      return true
    })
  }
})
