#!/usr/bin/env node
/**
 * generer-pki-centrale.mjs — PKI locale de MLC Centrale.
 *
 * Produit, une seule fois et hors dépôt :
 *   ca-cert.pem      certificat public de la CA d'enrôlement (embarqué dans le code)
 *   ca-key.pem       clé privée de la CA (signe les certificats des Pi) — 0600
 *   server-cert.pem  certificat HTTPS du Central, SAN = IP LAN (+ DNS facultatif)
 *   server-key.pem   clé privée du serveur — 0600
 *
 * Aucune autorité externe, aucun réseau : tout est calculé localement.
 * Le script n'affiche jamais le contenu d'une clé, seulement les lignes `dev.env`.
 *
 * La CA est obligatoirement Ed25519 : `src/enrollment-certificate-service.mjs`
 * signe les certificats clients avec `signingAlgorithm: ED25519` et refuse une
 * CSR dont la clé n'est pas Ed25519.
 *
 * Usage :
 *   node scripts/generer-pki-centrale.mjs --ip 192.168.1.50 [--dns mlc-central.lan]
 *                                         [--out <répertoire>] [--days-ca 3650] [--days-server 730]
 */

import 'reflect-metadata'
import { generateKeyPairSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { webcrypto } from 'node:crypto'
import {
  BasicConstraintsExtension,
  ExtendedKeyUsage,
  ExtendedKeyUsageExtension,
  IP,
  DNS,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  X509Certificate,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'

cryptoProvider.set(webcrypto)

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DAY = 24 * 60 * 60 * 1000
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_OUT = path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'mlc-centrale', 'pki')

function fail(message) {
  process.stderr.write(`[pki] ERREUR: ${message}\n`)
  process.exit(1)
}

function parseArgs(argv) {
  const options = {
    out: DEFAULT_OUT, daysCa: 3650, daysServer: 730, ip: null, dns: null,
    writeEnv: null, serverKey: 'ec', caKey: 'ec', rotateServer: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const next = () => {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) fail(`valeur manquante pour ${argument}`)
      index += 1
      return value
    }
    switch (argument) {
      case '--ip': options.ip = next(); break
      case '--dns': options.dns = next(); break
      case '--out': options.out = next(); break
      case '--write-env': options.writeEnv = next(); break
      case '--server-key': options.serverKey = next(); break
      case '--ca-key': options.caKey = next(); break
      case '--rotate-server': options.rotateServer = true; break
      case '--days-ca': options.daysCa = Number(next()); break
      case '--days-server': options.daysServer = Number(next()); break
      case '-h':
      case '--help':
        process.stdout.write('Usage: node scripts/generer-pki-centrale.mjs --ip <ip-lan> [--dns <nom>] [--out <dir>]\n')
        process.exit(0)
        break
      default:
        fail(`option inconnue : ${argument}`)
    }
  }
  return options
}

function isInside(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function validateIp(value) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value ?? '')
  if (!match) return false
  return match.slice(1).every((part) => {
    const octet = Number(part)
    return octet >= 0 && octet <= 255 && String(octet) === String(Number(part))
  })
}

async function createKeys() {
  const nodeKeys = generateKeyPairSync('ed25519')
  return {
    publicKey: await webcrypto.subtle.importKey(
      'spki', nodeKeys.publicKey.export({ type: 'spki', format: 'der' }), ED25519, true, ['verify'],
    ),
    privateKey: await webcrypto.subtle.importKey(
      'pkcs8', nodeKeys.privateKey.export({ type: 'pkcs8', format: 'der' }), ED25519, true, ['sign'],
    ),
    privateKeyPem: nodeKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

/**
 * Clés du certificat serveur HTTPS.
 *
 * ed25519 : compact, mais Windows/schannel refuse la poignée (SEC_E_ILLEGAL_MESSAGE).
 * ec      : P-256, accepté par Node, Windows et les navigateurs — défaut.
 *
 * La CA d'enrôlement reste Ed25519 dans tous les cas : le service de
 * certificats du Central signe les certificats clients en ED25519.
 */
async function createServerKeys(kind) {
  if (kind === 'ed25519') return createKeys()
  if (kind !== 'ec') fail("--server-key doit valoir 'ec' ou 'ed25519'")
  return createEcKeys()
}

/** Paire EC P-256 : clé publique ECDSA pour le certificat, clé privée PEM. */
async function createEcKeys() {
  const nodeKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return {
    publicKey: await webcrypto.subtle.importKey(
      'spki', nodeKeys.publicKey.export({ type: 'spki', format: 'der' }),
      { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'],
    ),
    privateKey: await webcrypto.subtle.importKey(
      'pkcs8', nodeKeys.privateKey.export({ type: 'pkcs8', format: 'der' }),
      { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'],
    ),
    privateKeyPem: nodeKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

function algorithmOf(certificate) {
  const algorithm = certificate.publicKey?.algorithm
  const name = algorithm?.name
  if (name === 'Ed25519') return ED25519
  if (name === 'ECDSA') {
    const oids = { '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521' }
    const curve = algorithm.namedCurve
    const normalized = curve === 'P-256' || curve === 'P-384' || curve === 'P-521' ? curve : oids[curve]
    if (!normalized) fail('courbe de CA non supportée')
    return { name: 'ECDSA', namedCurve: normalized }
  }
  fail('algorithme de CA non supporté')
  return null
}

function pemToDer(pem, label) {
  const body = String(pem)
    .replace(`-----BEGIN ${label}-----`, '')
    .replace(`-----END ${label}-----`, '')
    .replace(/\s+/g, '')
  if (body.length === 0) fail(`PEM ${label} illisible`)
  return Buffer.from(body, 'base64')
}

async function main() {
  const options = parseArgs(process.argv.slice(2))

  if (!validateIp(options.ip)) fail('--ip doit être une adresse IPv4 du réseau local (ex. 192.168.1.50)')
  if (options.ip.startsWith('127.')) fail('--ip ne peut pas être une adresse de boucle locale : le Pi ne pourrait pas joindre le Central')
  if (options.dns !== null && !/^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(options.dns)) {
    fail('--dns doit être un nom d’hôte valide')
  }
  if (!Number.isInteger(options.daysCa) || options.daysCa < 1 || options.daysCa > 36500) fail('--days-ca invalide')
  if (!Number.isInteger(options.daysServer) || options.daysServer < 1 || options.daysServer > 36500) fail('--days-server invalide')

  const outputDirectory = path.resolve(options.out)
  if (isInside(PROJECT_ROOT, outputDirectory)) {
    fail('le répertoire de sortie ne peut pas être dans le dépôt (règle de src/config.mjs)')
  }

  const files = {
    caCertificate: path.join(outputDirectory, 'ca-cert.pem'),
    caKey: path.join(outputDirectory, 'ca-key.pem'),
    serverCertificate: path.join(outputDirectory, 'server-cert.pem'),
    serverKey: path.join(outputDirectory, 'server-key.pem'),
  }
  const rotate = options.rotateServer
  const toCheck = rotate ? [files.caCertificate, files.caKey] : Object.values(files)
  const existing = toCheck.filter((file) => fs.existsSync(file))
  if (rotate) {
    if (existing.length !== 2) fail('rotation impossible : CA d’enrôlement absente — lancer d’abord la génération complète')
  } else if (existing.length > 0) {
    fail(`refus d’écraser une PKI existante : ${existing.map((file) => path.basename(file)).join(', ')}`)
  }

  fs.mkdirSync(outputDirectory, { recursive: true, mode: 0o700 })

  const now = new Date()
  let caKeys
  let caCertificate = null
  if (rotate) {
    caCertificate = new X509Certificate(fs.readFileSync(files.caCertificate, 'utf8'))
    const caAlgorithm = algorithmOf(caCertificate)
    caKeys = {
      privateKey: await webcrypto.subtle.importKey(
        'pkcs8', pemToDer(fs.readFileSync(files.caKey, 'utf8'), 'PRIVATE KEY'), caAlgorithm, true, ['sign'],
      ),
    }
  } else {
    if (options.caKey !== 'ec' && options.caKey !== 'ed25519') fail("--ca-key doit valoir 'ec' ou 'ed25519'")
    caKeys = options.caKey === 'ed25519' ? await createKeys() : await createEcKeys()
  }
  const serverKeys = await createServerKeys(options.serverKey)

  let ca = caCertificate
  if (!rotate) {
    ca = await X509CertificateGenerator.createSelfSigned({
      name: 'CN=MLC Centrale Enrollment CA',
      keys: caKeys,
      signingAlgorithm: options.caKey === 'ed25519' ? ED25519 : { name: 'ECDSA', namedCurve: 'P-256' },
      notBefore: new Date(now.getTime() - DAY),
      notAfter: new Date(now.getTime() + options.daysCa * DAY),
      extensions: [
        new BasicConstraintsExtension(true, undefined, true),
        new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
      ],
    }, webcrypto)
  }

  const subjectAltName = [{ type: IP, value: options.ip }]
  if (options.dns !== null) subjectAltName.push({ type: DNS, value: options.dns })

  const server = await X509CertificateGenerator.create({
    serialNumber: Buffer.from(webcrypto.getRandomValues(new Uint8Array(16))).toString('hex'),
    subject: options.dns === null ? `CN=${options.ip}` : `CN=${options.dns}`,
    issuer: ca.subject,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + options.daysServer * DAY),
    publicKey: serverKeys.publicKey,
    signingKey: caKeys.privateKey,
    signingAlgorithm: ED25519,
    extensions: [
      new BasicConstraintsExtension(false, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth]),
      new SubjectAlternativeNameExtension(subjectAltName),
    ],
  }, webcrypto)

  fs.writeFileSync(files.serverCertificate, server.toString('pem'), { encoding: 'utf8', mode: 0o644 })
  fs.writeFileSync(files.serverKey, serverKeys.privateKeyPem, { encoding: 'utf8', mode: 0o600 })

  if (!rotate) {
    fs.writeFileSync(files.caCertificate, ca.toString('pem'), { encoding: 'utf8', mode: 0o644 })
    fs.writeFileSync(files.caKey, caKeys.privateKeyPem, { encoding: 'utf8', mode: 0o600 })
  }

  process.stdout.write(rotate
    ? `[pki] Certificat serveur régénéré seul (clé ${options.serverKey === 'ed25519' ? 'Ed25519' : 'EC P-256'}) dans ${outputDirectory}\n`
    : `[pki] PKI générée dans ${outputDirectory}\n`)
  process.stdout.write('[pki] Clés privées en 0600. Sauvegarder ca-key.pem : sans elle, plus aucun nouvel enrôlement.\n\n')

  const envLines = [
    `MLC_ENROLLMENT_CA_CERTIFICATE_FILE=${files.caCertificate}`,
    `MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE=${files.caKey}`,
    `MLC_HTTPS_SERVER_CERTIFICATE_FILE=${files.serverCertificate}`,
    `MLC_HTTPS_SERVER_PRIVATE_KEY_FILE=${files.serverKey}`,
    `MLC_PUBLIC_BASE_URL=https://${options.ip}:8780`,
    `MLC_HTTP_HOST=${options.ip}`,
  ]

  if (options.writeEnv !== null) {
    const target = path.resolve(options.writeEnv)
    if (isInside(PROJECT_ROOT, target)) fail('le fichier d’environnement ne peut pas être dans le dépôt')
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
    if (/^MLC_HTTPS_SERVER_CERTIFICATE_FILE=/m.test(current)) {
      fail(`refus de dupliquer : ${path.basename(target)} contient déjà une configuration TLS`)
    }
    const separator = current.length === 0 || current.endsWith('\n') ? '' : '\n'
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.appendFileSync(target, `${separator}${envLines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
    process.stdout.write(`[pki] ${envLines.length} lignes ajoutées à ${target}\n`)
  } else {
    process.stdout.write('Lignes à ajouter au fichier d’environnement hors dépôt :\n\n')
    for (const line of envLines) process.stdout.write(`${line}\n`)
  }

  process.stdout.write('\nVérifications :\n')
  process.stdout.write(`openssl verify -CAfile "${files.caCertificate}" "${files.serverCertificate}"\n`)
  process.stdout.write(`openssl x509 -in "${files.serverCertificate}" -noout -ext subjectAltName\n`)
}

await main()
