import test from 'node:test'
import assert from 'node:assert/strict'
import { createEnrollmentClient, enrollAgent } from '../src/enrollment-client.mjs'

const TOKEN = 'b'.repeat(43)
const BOOTSTRAP = Object.freeze({
  formatVersion: 1,
  token: TOKEN,
  central: Object.freeze({ baseUrl: 'https://mlc-central.example.invalid' }),
  enrollmentCa: Object.freeze({ certificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n' }),
})
const GENERATED = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----\n',
  csrPem: '-----BEGIN CERTIFICATE REQUEST-----\ncsr\n-----END CERTIFICATE REQUEST-----\n',
})
const ISSUED = Object.freeze({
  certificateId: '11111111-1111-4111-8111-111111111111',
  certificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: BOOTSTRAP.enrollmentCa.certificatePem,
  serialHex: 'a'.repeat(32),
  subjectAltName: 'URI:urn:mlc:device:22222222-2222-4222-8222-222222222222',
  notBefore: '2030-01-15T12:00:00.000Z',
  notAfter: '2030-04-15T12:00:00.000Z',
})

const STORED_IDENTITY = Object.freeze({
  privateKeyPem: GENERATED.privateKeyPem,
  certificatePem: ISSUED.certificatePem,
  caCertificatePem: ISSUED.caCertificatePem,
})

test('enrollAgent publie l identité vérifiée puis supprime le bootstrap après le seul POST autorisé', async () => {
  const calls = []
  const result = await enrollAgent({
    loadBootstrapInvitation() { calls.push('bootstrap'); return BOOTSTRAP },
    createEnrollmentCsr: async () => { calls.push('csr'); return GENERATED },
    fetchFn: async (url, options) => {
      calls.push('fetch')
      assert.equal(url, 'https://mlc-central.example.invalid/api/agent/v1/enroll')
      assert.deepEqual(options, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: TOKEN, csrPem: GENERATED.csrPem }),
      })
      return { status: 201, json: async () => ISSUED }
    },
    verifyIssuedIdentity: async (input) => {
      calls.push('verify')
      assert.deepEqual(input, { bootstrap: BOOTSTRAP, generated: GENERATED, issued: ISSUED })
      return STORED_IDENTITY
    },
    persistEnrolledIdentity: async ({ identity }) => {
      calls.push('persist')
      assert.equal(identity, STORED_IDENTITY)
      return { identityDirectory: '/var/lib/mlc-agent/identity' }
    },
    removeBootstrapInvitation: async () => { calls.push('remove-bootstrap') },
  })

  assert.deepEqual(result, { identityDirectory: '/var/lib/mlc-agent/identity' })
  assert.deepEqual(calls, ['bootstrap', 'csr', 'fetch', 'verify', 'persist', 'remove-bootstrap'])
})

test('createEnrollmentClient compose le transport TLS avec les dépendances agent fermées', async () => {
  const calls = []
  const client = createEnrollmentClient({
    loadBootstrapInvitation() { calls.push('bootstrap'); return BOOTSTRAP },
    createEnrollmentCsr: async () => { calls.push('csr'); return GENERATED },
    transport: {
      async enroll({ bootstrap, csrPem }) {
        calls.push('transport')
        assert.equal(bootstrap, BOOTSTRAP)
        assert.equal(csrPem, GENERATED.csrPem)
        return ISSUED
      },
    },
    verifyIssuedIdentity: async () => { calls.push('verify'); return STORED_IDENTITY },
    persistEnrolledIdentity: async () => { calls.push('persist'); return { identityDirectory: '/var/lib/mlc-agent/identity' } },
    removeBootstrapInvitation: async () => { calls.push('remove-bootstrap') },
  })

  assert.deepEqual(await client.enroll(), { identityDirectory: '/var/lib/mlc-agent/identity' })
  assert.deepEqual(calls, ['bootstrap', 'csr', 'transport', 'verify', 'persist', 'remove-bootstrap'])
})

const REBOOT_TOKEN = 'c'.repeat(64)
const REBOOT_BOOTSTRAP = Object.freeze({
  ...BOOTSTRAP,
  central: Object.freeze({ baseUrl: 'https://192.168.1.10:8443' }),
  reboot: Object.freeze({ baseUrl: 'http://192.168.0.50:3000', token: REBOOT_TOKEN }),
})

function enrollWithReboot({ bootstrap = REBOOT_BOOTSTRAP, determineSourceAddress, captured }) {
  return enrollAgent({
    loadBootstrapInvitation: () => bootstrap,
    createEnrollmentCsr: async () => GENERATED,
    determineSourceAddress,
    fetchFn: async (_url, options) => {
      captured.push(JSON.parse(options.body))
      return { status: 201, json: async () => ISSUED }
    },
    verifyIssuedIdentity: async () => STORED_IDENTITY,
    persistEnrolledIdentity: async () => ({ identityDirectory: '/var/lib/mlc-agent/identity' }),
    removeBootstrapInvitation: async () => {},
  })
}

test('la requête d enrôlement remonte l IP source de la route vers la Centrale, pas une interface au hasard', async () => {
  const captured = []
  const destinations = []
  await enrollWithReboot({
    captured,
    determineSourceAddress: async ({ destination }) => {
      destinations.push(destination)
      return '192.168.1.67'
    },
  })

  assert.deepEqual(destinations, ['192.168.1.10'], 'la cible est l hôte de la Centrale')
  assert.deepEqual(captured[0].reboot, { baseUrl: 'http://192.168.1.67:3000', token: REBOOT_TOKEN })
  assert.equal(captured[0].token, TOKEN)
})

test('le port ServerCOM remonté par l installation est conservé dans l URL recomposée', async () => {
  const captured = []
  await enrollWithReboot({
    bootstrap: Object.freeze({
      ...REBOOT_BOOTSTRAP,
      reboot: Object.freeze({ baseUrl: 'http://192.168.0.50:3100', token: REBOOT_TOKEN }),
    }),
    captured,
    determineSourceAddress: async () => '192.168.1.67',
  })
  assert.deepEqual(captured[0].reboot, { baseUrl: 'http://192.168.1.67:3100', token: REBOOT_TOKEN })
})

test('si la détermination échoue, l URL reboot fournie par l installation sert de repli', async () => {
  const captured = []
  await enrollWithReboot({
    captured,
    determineSourceAddress: async () => {
      throw Object.assign(new Error('refus'), { code: 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE' })
    },
  })
  assert.deepEqual(captured[0].reboot, { baseUrl: 'http://192.168.0.50:3000', token: REBOOT_TOKEN })
})

test('sans canal reboot, aucune résolution n est tentée et le bootstrap reste intact', async () => {
  const captured = []
  let attempts = 0
  await enrollAgent({
    loadBootstrapInvitation: () => BOOTSTRAP,
    createEnrollmentCsr: async () => GENERATED,
    determineSourceAddress: async () => {
      attempts += 1
      return '192.168.1.67'
    },
    fetchFn: async (_url, options) => {
      captured.push(JSON.parse(options.body))
      return { status: 201, json: async () => ISSUED }
    },
    verifyIssuedIdentity: async (input) => {
      assert.equal(input.bootstrap, BOOTSTRAP, 'objet bootstrap inchangé quand aucun reboot n est porté')
      return STORED_IDENTITY
    },
    persistEnrolledIdentity: async () => ({ identityDirectory: '/var/lib/mlc-agent/identity' }),
    removeBootstrapInvitation: async () => {},
  })
  assert.equal(attempts, 0)
  assert.equal('reboot' in captured[0], false)
})

