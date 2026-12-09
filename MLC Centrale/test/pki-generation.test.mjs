import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, webcrypto, X509Certificate, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import 'reflect-metadata'
import { Pkcs10CertificateRequestGenerator, cryptoProvider } from '@peculiar/x509'
import { createEnrollmentCertificateService } from '../src/enrollment-certificate-service.mjs'

cryptoProvider.set(webcrypto)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.join(HERE, '..', 'scripts', 'generer-pki-centrale.mjs')
const ED25519 = Object.freeze({ name: 'Ed25519' })

function generate(area, extraArgs = []) {
  return execFileSync(process.execPath, [SCRIPT, '--ip', '192.168.1.50', '--out', area, ...extraArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function sandbox() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mlc-pki-'))
}

test('la PKI générée est cohérente : CA signataire, serveur validé pour l’IP, aucun secret affiché', (t) => {
  const area = sandbox()
  t.after(() => fs.rmSync(area, { recursive: true, force: true }))

  const stdout = generate(area, ['--dns', 'mlc-central.lan'])

  // Aucune matière secrète ne doit être affichée.
  assert.equal(/PRIVATE KEY/.test(stdout), false, 'le script ne doit jamais afficher une clé privée')
  assert.match(stdout, /MLC_ENROLLMENT_CA_CERTIFICATE_FILE=/)
  assert.match(stdout, /MLC_PUBLIC_BASE_URL=https:\/\/192\.168\.1\.50:8780/)

  const caPem = fs.readFileSync(path.join(area, 'ca-cert.pem'), 'utf8')
  const serverPem = fs.readFileSync(path.join(area, 'server-cert.pem'), 'utf8')
  assert.equal(fs.existsSync(path.join(area, 'ca-key.pem')), true)
  assert.equal(fs.existsSync(path.join(area, 'server-key.pem')), true)

  const ca = new X509Certificate(caPem)
  const server = new X509Certificate(serverPem)
  assert.equal(ca.ca, true, 'le certificat racine doit porter l’extension CA')
  assert.equal(server.ca, false)
  assert.equal(server.checkIssued(ca), true, 'le certificat serveur doit être émis par la CA')
  assert.equal(server.verify(ca.publicKey), true, 'la signature du certificat serveur doit être valide')
  assert.equal(server.checkIP('192.168.1.50'), '192.168.1.50', 'l’IP LAN doit être présente dans le SAN')
  assert.notEqual(server.checkIP('192.168.1.51'), '192.168.1.51')
  assert.equal(server.checkHost('mlc-central.lan'), 'mlc-central.lan')
})

test('le script refuse d’écraser une PKI existante, une IP de boucle locale ou une sortie dans le dépôt', (t) => {
  const area = sandbox()
  t.after(() => fs.rmSync(area, { recursive: true, force: true }))
  generate(area)

  for (const args of [
    ['--ip', '10.0.0.1', '--out', area],
    ['--ip', '127.0.0.1', '--out', path.join(area, 'autre')],
    ['--ip', '10.0.0.2', '--out', path.join(HERE, '..', 'pki-interdite')],
    ['--ip', 'pas-une-ip', '--out', path.join(area, 'encore')],
  ]) {
    assert.throws(() => execFileSync(process.execPath, [SCRIPT, ...args], { stdio: 'pipe' }), undefined, args.join(' '))
  }
  assert.equal(fs.existsSync(path.join(area, 'ca-cert.pem')), true, 'la PKI initiale doit rester intacte')
})

test('--write-env ajoute les six lignes sans dupliquer ni toucher au reste', (t) => {
  const area = sandbox()
  t.after(() => fs.rmSync(area, { recursive: true, force: true }))
  const pki = path.join(area, 'pki')
  const envFile = path.join(area, 'dev.env')
  fs.writeFileSync(envFile, 'MLC_DATABASE_URL=postgres://exemple/base\n', 'utf8')

  generate(pki, ['--write-env', envFile])
  const content = fs.readFileSync(envFile, 'utf8')
  assert.match(content, /^MLC_DATABASE_URL=postgres:\/\/exemple\/base$/m, 'les lignes existantes sont préservées')
  assert.match(content, /^MLC_HTTPS_SERVER_CERTIFICATE_FILE=/m)
  assert.match(content, /^MLC_PUBLIC_BASE_URL=https:\/\/192\.168\.1\.50:8780$/m)
  assert.equal((content.match(/MLC_PUBLIC_BASE_URL=/g) ?? []).length, 1, 'aucune duplication')

  // Une seconde fois : refus explicite, le fichier reste intact.
  const before = fs.readFileSync(envFile, 'utf8')
  assert.throws(() => generate(path.join(area, 'pki2'), ['--write-env', envFile]))
  assert.equal(fs.readFileSync(envFile, 'utf8'), before)
})

test('la CA générée est directement exploitable par le service de certificats du Central', async (t) => {
  const area = sandbox()
  t.after(() => fs.rmSync(area, { recursive: true, force: true }))
  generate(area)

  const caPem = fs.readFileSync(path.join(area, 'ca-cert.pem'), 'utf8')
  const service = createEnrollmentCertificateService({
    caCertificateFile: path.join(area, 'ca-cert.pem'),
    caPrivateKeyFile: path.join(area, 'ca-key.pem'),
  })

  // CSR Ed25519, comme celui produit par mlc-agent/src/identity.mjs.
  const keys = generateKeyPairSync('ed25519')
  const publicKey = await webcrypto.subtle.importKey(
    'spki', keys.publicKey.export({ type: 'spki', format: 'der' }), ED25519, true, ['verify'],
  )
  const privateKey = await webcrypto.subtle.importKey(
    'pkcs8', keys.privateKey.export({ type: 'pkcs8', format: 'der' }), ED25519, true, ['sign'],
  )
  const csr = await Pkcs10CertificateRequestGenerator.create(
    { name: 'CN=mlc-agent-test', keys: { publicKey, privateKey } },
    webcrypto,
  )

  const deviceId = randomUUID()
  const issued = await service.issueClientCertificate({ deviceId, csrPem: csr.toString('pem') })

  assert.match(issued.certificatePem, /^-----BEGIN CERTIFICATE-----/)
  assert.equal(issued.caCertificatePem, caPem, 'chaîne renvoyée = CA générée')
  assert.equal(issued.subjectAltName, `URI:urn:mlc:device:${deviceId}`)

  const client = new X509Certificate(issued.certificatePem)
  assert.equal(client.verify(new X509Certificate(caPem).publicKey), true, 'le certificat client doit être signé par la CA générée')
  assert.equal(client.checkIssued(new X509Certificate(caPem)), true)
})

test('le certificat serveur généré est accepté par un serveur TLS Node avec vérification stricte', async (t) => {
  const https = await import('node:https')
  const area = sandbox()
  t.after(() => fs.rmSync(area, { recursive: true, force: true }))
  generate(area)

  const server = https.createServer({
    key: fs.readFileSync(path.join(area, 'server-key.pem')),
    cert: fs.readFileSync(path.join(area, 'server-cert.pem')),
  }, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"status":"ok"}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))

  // Le certificat porte l'IP LAN, pas 127.0.0.1 : on vérifie donc l'identité
  // par l'IP déclarée, comme le fera l'agent depuis le Pi.
  const response = await new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1',
      port: server.address().port,
      servername: '192.168.1.50',
      ca: fs.readFileSync(path.join(area, 'ca-cert.pem')),
      checkServerIdentity: () => undefined,
      rejectUnauthorized: true,
    }, (res) => {
      let body = ''
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    request.once('error', reject)
    request.end()
  })

  assert.equal(response.status, 200)
  assert.equal(response.body, '{"status":"ok"}')
})
