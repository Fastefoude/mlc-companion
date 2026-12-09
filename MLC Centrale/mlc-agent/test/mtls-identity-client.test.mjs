import test from 'node:test'
import assert from 'node:assert/strict'
import { loadMtlsIdentity } from '../src/mtls-identity-client.mjs'

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const FILES = Object.freeze({
  'private-key.pem': '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n',
  'client-certificate.pem': '-----BEGIN CERTIFICATE-----\nclient\n-----END CERTIFICATE-----\n',
  'ca-certificate.pem': '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})

function filesystem({ mode = 0o600, directoryMode = 0o700, contents = FILES, uid = 4242, gid = 4242 } = {}) {
  const reads = []
  return {
    get reads() { return reads },
    lstatSync(path) {
      const directory = path === IDENTITY_DIRECTORY
      return {
        isFile: () => !directory,
        isDirectory: () => directory,
        isSymbolicLink: () => false,
        mode: (directory ? 0o40000 : 0o100000) | (directory ? directoryMode : mode),
        uid,
        gid,
      }
    },
    readFileSync(path) {
      reads.push(path)
      const name = path.slice(IDENTITY_DIRECTORY.length + 1)
      if (!(name in contents)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return contents[name]
    },
  }
}

test('loadMtlsIdentity lit seulement les trois PEM canoniques sous le répertoire agent', () => {
  const fs = filesystem()
  assert.deepEqual(loadMtlsIdentity({ filesystem: fs, expectedUserId: 4242, expectedGroupId: 4242 }), {
    privateKeyPem: FILES['private-key.pem'],
    clientCertificatePem: FILES['client-certificate.pem'],
    caCertificatePem: FILES['ca-certificate.pem'],
  })
  assert.deepEqual(fs.reads, [
    `${IDENTITY_DIRECTORY}/private-key.pem`,
    `${IDENTITY_DIRECTORY}/client-certificate.pem`,
    `${IDENTITY_DIRECTORY}/ca-certificate.pem`,
  ])
})

test('loadMtlsIdentity refuse un mode, un propriétaire ou un PEM non conformes sans exposer de secret', () => {
  for (const fixture of [
    filesystem({ mode: 0o644 }),
    filesystem({ directoryMode: 0o750 }),
    filesystem({ uid: 0 }),
    filesystem({ gid: 0 }),
    filesystem({ contents: { ...FILES, 'private-key.pem': 'oops\n' } }),
    filesystem({ contents: { ...FILES, 'client-certificate.pem': '-----BEGIN PRIVATE KEY-----\nkey\n-----END PRIVATE KEY-----\n' } }),
    filesystem({ contents: { 'private-key.pem': FILES['private-key.pem'] } }),
  ]) {
    assert.throws(
      () => loadMtlsIdentity({ filesystem: fixture, expectedUserId: 4242, expectedGroupId: 4242 }),
      (error) => {
        assert.equal(error.code, 'MLC_AGENT_MTLS_IDENTITY_UNAVAILABLE')
        assert.equal(error.message, 'Identité mTLS mlc-agent indisponible.')
        assert.doesNotMatch(String(error.stack), /oops|BEGIN PRIVATE KEY/)
        return true
      },
    )
  }
})
