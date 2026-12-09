import test from 'node:test'
import assert from 'node:assert/strict'
import { rotateIdentity } from '../src/identity-rotation.mjs'

const IDENTITY_DIRECTORY = '/var/lib/mlc-agent/identity'
const OLD = Object.freeze({
  'private-key.pem': 'OLD-KEY\n',
  'client-certificate.pem': 'OLD-CERT\n',
  'ca-certificate.pem': 'CA\n',
})
const NEW = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nnew\n-----END PRIVATE KEY-----\n',
  clientCertificatePem: '-----BEGIN CERTIFICATE-----\nnew\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
})

function memoryFilesystem(failOn = null) {
  const files = new Map(Object.entries(OLD).map(([name, value]) => [`${IDENTITY_DIRECTORY}/${name}`, value]))
  const calls = []
  return {
    calls,
    files,
    async mkdir(path, options) { calls.push(['mkdir', path, options]); return undefined },
    async writeFile(path, contents, options) {
      calls.push(['writeFile', path, options])
      if (failOn === 'write' && path.includes('client-certificate')) {
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
      }
      files.set(path, contents)
    },
    async rename(from, to) {
      calls.push(['rename', from, to])
      if (failOn === 'rename-publish' && from.includes('.staging-')) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      let moved = 0
      for (const [path, value] of [...files.entries()]) {
        if (path === from) {
          files.delete(path)
          files.set(to, value)
          moved += 1
        } else if (path.startsWith(`${from}/`)) {
          files.delete(path)
          files.set(`${to}${path.slice(from.length)}`, value)
          moved += 1
        }
      }
      if (moved === 0) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    },
    async readFile(path, encoding) {
      calls.push(['readFile', path, encoding])
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return files.get(path)
    },
    async rm(path, options) {
      calls.push(['rm', path, options])
      for (const key of [...files.keys()]) {
        if (key === path || key.startsWith(`${path}/`)) files.delete(key)
      }
    },
  }
}

function contentOf(files, directory) {
  return Object.fromEntries(['private-key.pem', 'client-certificate.pem', 'ca-certificate.pem']
    .filter((name) => files.has(`${directory}/${name}`))
    .map((name) => [name, files.get(`${directory}/${name}`)]))
}

test('rotateIdentity publie la nouvelle identité et conserve l ancienne', async () => {
  const filesystem = memoryFilesystem()
  const verifications = []
  const result = await rotateIdentity({
    filesystem,
    identity: NEW,
    createId: () => 'rotation',
    verifyIdentity: (identity) => { verifications.push(identity) },
  })

  assert.equal(result.identityDirectory, IDENTITY_DIRECTORY)
  assert.equal(result.previousDirectory, `${IDENTITY_DIRECTORY}.previous-rotation`)
  assert.deepEqual(contentOf(filesystem.files, IDENTITY_DIRECTORY), {
    'private-key.pem': NEW.privateKeyPem,
    'client-certificate.pem': NEW.clientCertificatePem,
    'ca-certificate.pem': NEW.caCertificatePem,
  })
  assert.deepEqual(contentOf(filesystem.files, `${IDENTITY_DIRECTORY}.previous-rotation`), OLD)
  assert.equal(verifications.length, 2)
  assert.deepEqual(filesystem.calls.slice(0, 3), [
    ['mkdir', `${IDENTITY_DIRECTORY}.staging-rotation`, { mode: 0o700 }],
    ['writeFile', `${IDENTITY_DIRECTORY}.staging-rotation/private-key.pem`, { encoding: 'utf8', mode: 0o600, flag: 'wx' }],
    ['writeFile', `${IDENTITY_DIRECTORY}.staging-rotation/client-certificate.pem`, { encoding: 'utf8', mode: 0o600, flag: 'wx' }],
  ])
})

test('rotateIdentity restaure l ancienne identité si la publication échoue', async () => {
  const filesystem = memoryFilesystem('rename-publish')
  await assert.rejects(rotateIdentity({
    filesystem,
    identity: NEW,
    createId: () => 'rotation',
    verifyIdentity: () => undefined,
  }), (error) => {
    assert.equal(error.code, 'MLC_AGENT_IDENTITY_ROTATION_UNAVAILABLE')
    assert.equal(error.message, 'Rotation d’identité mlc-agent indisponible.')
    return true
  })

  assert.deepEqual(contentOf(filesystem.files, IDENTITY_DIRECTORY), OLD)
  assert.equal(filesystem.files.has(`${IDENTITY_DIRECTORY}.staging-rotation/private-key.pem`), false)
  assert.deepEqual(filesystem.calls.filter((call) => call[0] === 'rename'), [
    ['rename', IDENTITY_DIRECTORY, `${IDENTITY_DIRECTORY}.previous-rotation`],
    ['rename', `${IDENTITY_DIRECTORY}.staging-rotation`, IDENTITY_DIRECTORY],
    ['rename', `${IDENTITY_DIRECTORY}.previous-rotation`, IDENTITY_DIRECTORY],
  ])
})

test('rotateIdentity refuse une identité non exploitable avant toute rotation', async () => {
  const filesystem = memoryFilesystem()
  await assert.rejects(rotateIdentity({
    filesystem,
    identity: NEW,
    createId: () => 'refus',
    verifyIdentity: () => { throw new Error('certificat inutilisable') },
  }), { code: 'MLC_AGENT_IDENTITY_ROTATION_UNAVAILABLE' })

  assert.deepEqual(contentOf(filesystem.files, IDENTITY_DIRECTORY), OLD)
  assert.deepEqual(filesystem.calls, [])
})

test('rotateIdentity refuse une identité incomplète ou un identifiant de staging invalide', async () => {
  const filesystem = memoryFilesystem()
  for (const fixture of [
    { identity: { ...NEW, caCertificatePem: 'pas-un-pem' } },
    { identity: { ...NEW, privateKeyPem: undefined } },
    { identity: NEW, createId: () => '../evasion' },
  ]) {
    await assert.rejects(rotateIdentity({
      filesystem,
      identity: fixture.identity ?? NEW,
      createId: fixture.createId ?? (() => 'ok'),
      verifyIdentity: () => undefined,
    }), { code: 'MLC_AGENT_IDENTITY_ROTATION_UNAVAILABLE' })
  }
  assert.deepEqual(filesystem.calls, [])
})
