import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { X509Certificate, createPublicKey } from 'node:crypto'
import { createEnrollmentCryptoSpike } from '../src/enrollment-crypto-spike.mjs'

test('createEnrollmentCryptoSpike produit une CSR Ed25519 et un certificat client signé portant le SAN imposé', async () => {
  const fixtureDirectory = await mkdtemp(path.join(os.tmpdir(), 'mlc-enrollment-crypto-spike-'))

  try {
    const material = await createEnrollmentCryptoSpike({
      deviceId: '11111111-1111-4111-8111-111111111111',
    })

    assert.match(material.privateKeyPem, /BEGIN PRIVATE KEY/)
    assert.match(material.csrPem, /BEGIN CERTIFICATE REQUEST/)
    assert.match(material.certificatePem, /BEGIN CERTIFICATE/)
    assert.match(material.caCertificatePem, /BEGIN CERTIFICATE/)
    assert.doesNotMatch(material.csrPem, /PRIVATE KEY/)

    const certificate = new X509Certificate(material.certificatePem)
    assert.match(certificate.subjectAltName, /URI:urn:mlc:device:11111111-1111-4111-8111-111111111111/)
    assert.equal(certificate.verify(createPublicKey(material.caCertificatePem)), true)

    const privateKeyPath = path.join(fixtureDirectory, 'agent-private-key.pem')
    const csrPath = path.join(fixtureDirectory, 'agent.csr.pem')
    const certificatePath = path.join(fixtureDirectory, 'agent-certificate.pem')
    const caCertificatePath = path.join(fixtureDirectory, 'ca-certificate.pem')
    await Promise.all([
      writeFile(privateKeyPath, material.privateKeyPem, { mode: 0o600 }),
      writeFile(csrPath, material.csrPem, { mode: 0o600 }),
      writeFile(certificatePath, material.certificatePem, { mode: 0o600 }),
      writeFile(caCertificatePath, material.caCertificatePem, { mode: 0o600 }),
    ])

    assert.match(execFileSync('openssl', ['req', '-in', csrPath, '-noout', '-verify'], { encoding: 'utf8' }), /verify OK/)
    assert.match(execFileSync('openssl', ['verify', '-CAfile', caCertificatePath, certificatePath], { encoding: 'utf8' }), /: OK/)
  } finally {
    await rm(fixtureDirectory, { recursive: true, force: true })
  }

  await assert.rejects(stat(fixtureDirectory), { code: 'ENOENT' })
})

test('la fixture cryptographique temporaire est supprimée lorsque la vérification échoue', async () => {
  const fixtureDirectory = await mkdtemp(path.join(os.tmpdir(), 'mlc-enrollment-crypto-spike-failure-'))

  try {
    await writeFile(path.join(fixtureDirectory, 'partial-private-key.pem'), 'incomplet', { mode: 0o600 })
    assert.throws(() => execFileSync('openssl', ['req', '-in', path.join(fixtureDirectory, 'partial-private-key.pem'), '-noout', '-verify'], { stdio: ['ignore', 'pipe', 'ignore'] }), /Command failed/)
  } finally {
    await rm(fixtureDirectory, { recursive: true, force: true })
  }

  await assert.rejects(stat(fixtureDirectory), { code: 'ENOENT' })
})
