import test from 'node:test'
import assert from 'node:assert/strict'
import { loadBootstrapInvitation } from '../src/bootstrap.mjs'
import { createEnrollmentTransport } from '../src/enrollment-transport.mjs'

const TOKEN = 'b'.repeat(43)
const REBOOT_TOKEN = 'a'.repeat(64)
const CA_CERTIFICATE_PEM = '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n'
const CSR = '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n'

function createFilesystem(content) {
  return {
    lstatSync() {
      return { isFile: () => true, isSymbolicLink: () => false, mode: 0o600, uid: 4242, gid: 4242 }
    },
    readFileSync() {
      return content
    },
  }
}

function bootstrapDocument(extra = {}) {
  return JSON.stringify({
    formatVersion: 1,
    token: TOKEN,
    central: { baseUrl: 'https://mlc-central.example.invalid' },
    enrollmentCa: { certificatePem: CA_CERTIFICATE_PEM },
    ...extra,
  })
}

test('le bootstrap accepte un canal reboot facultatif et le normalise', () => {
  const loaded = loadBootstrapInvitation({
    filesystem: createFilesystem(bootstrapDocument({ reboot: { baseUrl: 'http://192.168.1.50:3000', token: REBOOT_TOKEN } })),
    expectedUserId: 4242,
    expectedGroupId: 4242,
  })
  assert.deepEqual(loaded.reboot, { baseUrl: 'http://192.168.1.50:3000', token: REBOOT_TOKEN })
})

test('le bootstrap refuse un canal reboot mal formé', () => {
  for (const reboot of [
    { baseUrl: 'https://192.168.1.50:3000', token: REBOOT_TOKEN },
    { baseUrl: 'http://serveur.local:3000', token: REBOOT_TOKEN },
    { baseUrl: 'http://192.168.1.50:3000', token: 'court' },
    { baseUrl: 'http://192.168.1.50:3000', token: REBOOT_TOKEN, extra: true },
  ]) {
    assert.throws(
      () => loadBootstrapInvitation({
        filesystem: createFilesystem(bootstrapDocument({ reboot })),
        expectedUserId: 4242,
        expectedGroupId: 4242,
      }),
      { code: 'MLC_AGENT_BOOTSTRAP_UNAVAILABLE' },
    )
  }
})

test('le transport d enrôlement transmet le jeton reboot à Centrale', () => {
  let captured
  const transport = createEnrollmentTransport({ request: (options, callback) => {
    captured = options
    return {
      once() {},
      write(body) { captured.body = body },
      end() {
        callback({ statusCode: 201, headers: {}, on() {}, once() {} })
      },
    }
  } })
  const bootstrap = {
    formatVersion: 1,
    token: TOKEN,
    central: { baseUrl: 'https://mlc-central.example.invalid' },
    enrollmentCa: { certificatePem: CA_CERTIFICATE_PEM },
    reboot: { baseUrl: 'http://192.168.1.50:3000', token: REBOOT_TOKEN },
  }
  void transport.enroll({ bootstrap, csrPem: CSR }).catch(() => {})
  assert.equal(captured.path, '/api/agent/v1/enroll')
  assert.deepEqual(JSON.parse(captured.body), {
    token: TOKEN,
    csrPem: CSR,
    reboot: { baseUrl: 'http://192.168.1.50:3000', token: REBOOT_TOKEN },
  })
})

test('sans canal reboot, le corps d enrôlement reste inchangé', () => {
  let captured
  const transport = createEnrollmentTransport({ request: (options, callback) => {
    captured = options
    return {
      once() {},
      write(body) { captured.body = body },
      end() {
        callback({ statusCode: 201, headers: {}, on() {}, once() {} })
      },
    }
  } })
  void transport.enroll({
    bootstrap: {
      formatVersion: 1,
      token: TOKEN,
      central: { baseUrl: 'https://mlc-central.example.invalid' },
      enrollmentCa: { certificatePem: CA_CERTIFICATE_PEM },
    },
    csrPem: CSR,
  }).catch(() => {})
  assert.deepEqual(JSON.parse(captured.body), { token: TOKEN, csrPem: CSR })
})
