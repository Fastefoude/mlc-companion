import test from 'node:test'
import assert from 'node:assert/strict'
import { loadBootstrapInvitation, removeBootstrapInvitation } from '../src/bootstrap.mjs'

const TOKEN = 'b'.repeat(43)
const CA_CERTIFICATE_PEM = '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n'

function createFilesystem({ mode = 0o600, content }) {
  let reads = 0
  return {
    get reads() { return reads },
    lstatSync(path) {
      assert.equal(path, '/var/lib/mlc-agent/bootstrap.json')
      return {
        isFile: () => true,
        isSymbolicLink: () => false,
        mode,
        uid: 4242,
        gid: 4242,
      }
    },
    readFileSync(path, encoding) {
      reads += 1
      assert.equal(path, '/var/lib/mlc-agent/bootstrap.json')
      assert.equal(encoding, 'utf8')
      return content
    },
  }
}

test('loadBootstrapInvitation lit le bootstrap v1 mlc-agent 0600 avec URL HTTPS et CA publique', () => {
  const filesystem = createFilesystem({
    content: JSON.stringify({
      formatVersion: 1,
      token: TOKEN,
      central: { baseUrl: 'https://mlc-central.example.invalid/' },
      enrollmentCa: { certificatePem: CA_CERTIFICATE_PEM },
    }),
  })

  assert.deepEqual(loadBootstrapInvitation({ filesystem, expectedUserId: 4242, expectedGroupId: 4242 }), {
    formatVersion: 1,
    token: TOKEN,
    central: { baseUrl: 'https://mlc-central.example.invalid' },
    enrollmentCa: { certificatePem: CA_CERTIFICATE_PEM },
  })
  assert.equal(filesystem.reads, 1)
})

test('loadBootstrapInvitation refuse un mode invalide avant la lecture du secret', () => {
  const filesystem = createFilesystem({ mode: 0o640, content: '{}' })
  assert.throws(
    () => loadBootstrapInvitation({ filesystem, expectedUserId: 4242, expectedGroupId: 4242 }),
    { code: 'MLC_AGENT_BOOTSTRAP_UNAVAILABLE' },
  )
  assert.equal(filesystem.reads, 0)
})

test('removeBootstrapInvitation supprime uniquement le bootstrap canonique après succès d enrôlement', async () => {
  const calls = []
  await removeBootstrapInvitation({
    filesystem: { async unlink(path) { calls.push(path) } },
  })
  assert.deepEqual(calls, ['/var/lib/mlc-agent/bootstrap.json'])
})
