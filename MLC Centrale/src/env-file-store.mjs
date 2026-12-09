import { readFile, writeFile, rename, chmod } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * Lecture/écriture du fichier d'environnement du lanceur (`dev.env`).
 *
 * Le serveur ne persiste aucune configuration : tout vient des variables
 * d'environnement lues par scripts/lancer-mlc-centrale.ps1. Modifier un réglage
 * durable, c'est donc réécrire ce fichier — en préservant les commentaires et
 * l'ordre des clés existantes.
 */
export function createEnvFileStore({ filePath }) {
  if (typeof filePath !== 'string' || filePath.length === 0) {
    throw new Error('filePath est requis.')
  }

  async function readRaw() {
    try {
      return await readFile(filePath, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return ''
      throw error
    }
  }

  function parse(text) {
    const values = new Map()
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed.length === 0 || trimmed.startsWith('#')) continue
      const index = trimmed.indexOf('=')
      if (index <= 0) continue
      values.set(trimmed.slice(0, index).trim(), trimmed.slice(index + 1).trim())
    }
    return values
  }

  async function read() {
    return Object.fromEntries(parse(await readRaw()))
  }

  /**
   * Réécrit les clés fournies. Écriture atomique : fichier temporaire puis
   * `rename`, pour ne jamais laisser un `dev.env` tronqué si le processus meurt.
   */
  async function write(updates) {
    const raw = await readRaw()
    const lines = raw.length === 0 ? [] : raw.split(/\r?\n/)
    const remaining = new Map(Object.entries(updates))

    const next = lines.map((line) => {
      const trimmed = line.trim()
      if (trimmed.length === 0 || trimmed.startsWith('#')) return line
      const index = trimmed.indexOf('=')
      if (index <= 0) return line
      const key = trimmed.slice(0, index).trim()
      if (!remaining.has(key)) return line
      const value = remaining.get(key)
      remaining.delete(key)
      return `${key}=${value}`
    })

    for (const [key, value] of remaining) {
      next.push(`${key}=${value}`)
    }

    const body = next.join('\n').replace(/\n+$/, '') + '\n'
    const temporary = join(dirname(filePath), `.dev.env.${randomUUID()}.tmp`)
    await writeFile(temporary, body, { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, filePath)
    try {
      await chmod(filePath, 0o600)
    } catch {
      // Windows : les modes POSIX ne s'appliquent pas réellement, sans conséquence.
    }
    return Object.fromEntries(parse(body))
  }

  return Object.freeze({ read, write })
}
