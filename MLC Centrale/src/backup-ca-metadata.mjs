import { createHash, createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

// Un fichier fraîchement écrit peut être momentanément indisponible (antivirus
// Windows, fs sous charge) : ces codes sont réessayés un nombre borné de fois.
// Un refus définitif (lien, répertoire, même fichier, lecture impossible) n'est
// jamais masqué : le message public reste identique.
const TRANSIENT_FS_CODES = Object.freeze(['EBUSY', 'EAGAIN', 'EPERM', 'EMFILE', 'ENFILE', 'ENOENT'])
const LSTAT_ATTEMPTS = 4
const LSTAT_RETRY_DELAY_MS = 15

async function lstatWithRetry(filesystem, target) {
  let lastError
  for (let attempt = 1; attempt <= LSTAT_ATTEMPTS; attempt += 1) {
    try {
      return await filesystem.lstat(target)
    } catch (error) {
      lastError = error
      if (!TRANSIENT_FS_CODES.includes(error?.code) || attempt === LSTAT_ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, LSTAT_RETRY_DELAY_MS * attempt))
    }
  }
  throw lastError
}

function publicKeySha256(publicKey) {
  return sha256(publicKey.export({ type: 'spki', format: 'der' }))
}

async function readRegularFile(filePath, filesystem) {
  const metadata = await lstatWithRetry(filesystem, filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Matière CA externe invalide.')
  return filesystem.readFile(filePath)
}

function identifiesSameFile(left, right) {
  const usable = (value) => (typeof value === 'number' || typeof value === 'bigint') && value !== 0
  return usable(left.ino) && usable(right.ino) && left.dev === right.dev && left.ino === right.ino
}

async function requireDistinctRegularSources(certificateFile, privateKeyFile, filesystem) {
  const [certificate, privateKey] = await Promise.all([
    lstatWithRetry(filesystem, certificateFile),
    lstatWithRetry(filesystem, privateKeyFile),
  ])
  if (!certificate.isFile() || certificate.isSymbolicLink()
    || !privateKey.isFile() || privateKey.isSymbolicLink()
    || identifiesSameFile(certificate, privateKey)) {
    throw new Error('Matière CA externe invalide.')
  }
}

function requireDistinctFilePair(certificateFile, privateKeyFile) {
  if (typeof certificateFile !== 'string' || certificateFile.trim() === '') throw new Error('Matière CA externe invalide.')
  if (typeof privateKeyFile !== 'string' || privateKeyFile.trim() === '') throw new Error('Matière CA externe invalide.')
  if (certificateFile === privateKeyFile) throw new Error('Matière CA externe invalide.')
}

export function createBackupCaMetadata({ filesystem = { lstat, readFile } } = {}) {
  if (!filesystem || typeof filesystem.lstat !== 'function' || typeof filesystem.readFile !== 'function') {
    throw new Error('filesystem doit fournir lstat et readFile.')
  }

  return Object.freeze({
    async inspect({ certificateFile, privateKeyFile } = {}) {
      requireDistinctFilePair(certificateFile, privateKeyFile)
      try {
        await requireDistinctRegularSources(certificateFile, privateKeyFile, filesystem)
      } catch {
        throw new Error('Matière CA externe invalide.')
      }
      let certificateMetadata
      try {
        const certificate = await readRegularFile(certificateFile, filesystem)
        certificateMetadata = Object.freeze({
          sha256: sha256(certificate),
          byteSize: certificate.byteLength,
          publicKeySha256: publicKeySha256(new X509Certificate(certificate).publicKey),
        })
      } catch {
        throw new Error('Matière CA externe invalide.')
      }

      try {
        const privateKey = await readRegularFile(privateKeyFile, filesystem)
        return Object.freeze({
          certificate: certificateMetadata,
          privateKey: Object.freeze({
            sha256: sha256(privateKey),
            byteSize: privateKey.byteLength,
            publicKeySha256: publicKeySha256(createPublicKey(createPrivateKey(privateKey))),
          }),
        })
      } catch {
        throw new Error('Matière CA externe invalide.')
      }
    },
  })
}
