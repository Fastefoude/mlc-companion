import test from 'node:test'
import assert from 'node:assert/strict'
import { persistEnrolledIdentity } from '../src/identity-store.mjs'

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----\n',
  certificatePem: '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})

test('persistEnrolledIdentity publie l identité dans un répertoire staging puis rename atomique', async () => {
  const calls = []
  const filesystem = {
    async mkdir(path, options) { calls.push(['mkdir', path, options]) },
    async writeFile(path, content, options) { calls.push(['writeFile', path, content, options]) },
    async rename(from, to) { calls.push(['rename', from, to]) },
    async rm(path, options) { calls.push(['rm', path, options]) },
  }

  const stored = await persistEnrolledIdentity({
    filesystem,
    identityDirectory: IDENTITY_DIRECTORY,
    createId: () => 'fixture',
    identity: IDENTITY,
  })

  const staging = `${IDENTITY_DIRECTORY}.staging-fixture`
  assert.deepEqual(stored, { identityDirectory: IDENTITY_DIRECTORY })
  assert.deepEqual(calls, [
    ['mkdir', staging, { mode: 0o700 }],
    ['writeFile', `${staging}/private-key.pem`, IDENTITY.privateKeyPem, { encoding: 'utf8', mode: 0o600, flag: 'wx' }],
    ['writeFile', `${staging}/client-certificate.pem`, IDENTITY.certificatePem, { encoding: 'utf8', mode: 0o600, flag: 'wx' }],
    ['writeFile', `${staging}/ca-certificate.pem`, IDENTITY.caCertificatePem, { encoding: 'utf8', mode: 0o600, flag: 'wx' }],
    ['rename', staging, IDENTITY_DIRECTORY],
  ])
})
