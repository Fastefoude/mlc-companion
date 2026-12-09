import { randomBytes, webcrypto, X509Certificate } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

function requirePath(value, field) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${field} est requis.`)
}

async function assertMatchingPair(certificatePem, privateKeyPem) {
  try {
    const certificate = new X509Certificate(certificatePem)
    const privateKeyDer = Buffer.from(Buffer.from(privateKeyPem).toString('utf8').replace(/-----(BEGIN|END) PRIVATE KEY-----|\s/g, ''), 'base64')
    const privateKey = await webcrypto.subtle.importKey('pkcs8', privateKeyDer, { name: 'Ed25519' }, false, ['sign'])
    const publicKey = await webcrypto.subtle.importKey(
      'spki',
      certificate.publicKey.export({ type: 'spki', format: 'der' }),
      { name: 'Ed25519' },
      false,
      ['verify'],
    )
    const challenge = randomBytes(32)
    const signature = await webcrypto.subtle.sign('Ed25519', privateKey, challenge)
    if (!await webcrypto.subtle.verify('Ed25519', publicKey, signature, challenge)) throw new Error('signature invalide')
  } catch {
    throw new Error('La paire certificat et clé CA est incohérente.')
  }
}

export function createBackupCaRestorer({
  crypto,
  filesystem = { mkdir, readFile, writeFile, rm },
} = {}) {
  if (!crypto || typeof crypto.decrypt !== 'function') throw new Error('crypto.decrypt est requis.')
  if (!filesystem || ['mkdir', 'readFile', 'writeFile', 'rm'].some((name) => typeof filesystem[name] !== 'function')) {
    throw new Error('filesystem doit fournir mkdir, readFile, writeFile et rm.')
  }

  return Object.freeze({
    async restoreToStaging({ backupDirectory, stagingRoot, enrollmentCa } = {}) {
      requirePath(backupDirectory, 'backupDirectory')
      requirePath(stagingRoot, 'stagingRoot')
      if (!enrollmentCa || typeof enrollmentCa !== 'object') throw new Error('enrollmentCa est requis.')
      requirePath(enrollmentCa.certificateFile, 'enrollmentCa.certificateFile')
      requirePath(enrollmentCa.privateKeyFile, 'enrollmentCa.privateKeyFile')
      const backupPath = path.resolve(backupDirectory)
      const stagingPath = path.resolve(stagingRoot)
      const activeCertificateDirectory = path.dirname(path.resolve(enrollmentCa.certificateFile))
      const activePrivateKeyDirectory = path.dirname(path.resolve(enrollmentCa.privateKeyFile))
      if (stagingPath === activeCertificateDirectory || stagingPath === activePrivateKeyDirectory) {
        throw new Error('Le staging CA doit être distinct de la cible active.')
      }
      try {
        await filesystem.mkdir(stagingPath, { mode: 0o700 })
      } catch (error) {
        if (error?.code === 'EEXIST') throw new Error('Le staging CA doit être absent avant restauration.')
        throw error
      }
      try {
        const certificatePem = crypto.decrypt(await filesystem.readFile(path.join(backupPath, 'enrollment-ca', 'certificate.pem.aesgcm')))
        const privateKeyPem = crypto.decrypt(await filesystem.readFile(path.join(backupPath, 'enrollment-ca', 'private-key.pem.aesgcm')))
        await assertMatchingPair(certificatePem, privateKeyPem)
        const certificateFile = path.join(stagingPath, 'certificate.pem')
        const privateKeyFile = path.join(stagingPath, 'private-key.pem')
        await filesystem.writeFile(certificateFile, certificatePem, { flag: 'wx', mode: 0o600 })
        await filesystem.writeFile(privateKeyFile, privateKeyPem, { flag: 'wx', mode: 0o600 })
        return Object.freeze({ certificateFile, privateKeyFile })
      } catch (error) {
        await filesystem.rm(stagingPath, { recursive: true, force: true })
        throw error
      }
    },
  })
}
