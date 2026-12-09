import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createEnrollmentTransport } from '../src/enrollment-transport.mjs'

const TOKEN = 'b'.repeat(43)
const CSR_PEM = '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n'
const CA_PEM = '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n'
const ISSUED = Object.freeze({
  certificateId: '11111111-1111-4111-8111-111111111111',
  certificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: CA_PEM,
  serialHex: 'a'.repeat(32),
  subjectAltName: 'URI:urn:mlc:device:22222222-2222-4222-8222-222222222222',
  notBefore: '2030-01-15T12:00:00.000Z',
  notAfter: '2030-04-15T12:00:00.000Z',
})

function createRequest({ statusCode = 201, headers = { 'content-type': 'application/json; charset=utf-8' }, payload = ISSUED } = {}) {
  return (options, callback) => {
    const request = new EventEmitter()
    const written = []
    request.write = (value) => written.push(value)
    request.end = () => {
      queueMicrotask(() => {
        const response = new EventEmitter()
        response.statusCode = statusCode
        response.headers = headers
        callback(response)
        response.emit('data', Buffer.from(JSON.stringify(payload)))
        response.emit('end')
      })
    }
    request.options = options
    request.written = written
    return request
  }
}

test('createEnrollmentTransport ancre la connexion TLS sur la CA bootstrap et retourne seulement la réponse 201 JSON', async () => {
  let captured
  const request = createRequest()
  const transport = createEnrollmentTransport({
    request(options, callback) {
      const created = request(options, callback)
      captured = created
      return created
    },
  })

  const issued = await transport.enroll({
    bootstrap: {
      token: TOKEN,
      central: { baseUrl: 'https://localhost:9443' },
      enrollmentCa: { certificatePem: CA_PEM },
    },
    csrPem: CSR_PEM,
  })

  assert.deepEqual(issued, ISSUED)
  assert.deepEqual(captured.options, {
    protocol: 'https:',
    hostname: 'localhost',
    port: '9443',
    servername: 'localhost',
    method: 'POST',
    path: '/api/agent/v1/enroll',
    ca: CA_PEM,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    headers: {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(JSON.stringify({ token: TOKEN, csrPem: CSR_PEM })),
    },
  })
  assert.deepEqual(captured.written, [JSON.stringify({ token: TOKEN, csrPem: CSR_PEM })])
})

test('createEnrollmentTransport refuse la réponse non-201 sans exposer son contenu', async () => {
  const transport = createEnrollmentTransport({ request: createRequest({ statusCode: 302, headers: { location: 'https://other.invalid' } }) })

  await assert.rejects(
    transport.enroll({
      bootstrap: { token: TOKEN, central: { baseUrl: 'https://localhost:9443' }, enrollmentCa: { certificatePem: CA_PEM } },
      csrPem: CSR_PEM,
    }),
    (error) => error?.code === 'MLC_AGENT_ENROLLMENT_UNAVAILABLE'
      && error.enrollmentFailure?.category === 'http_status'
      && error.enrollmentFailure?.httpStatus === 302,
  )
})
