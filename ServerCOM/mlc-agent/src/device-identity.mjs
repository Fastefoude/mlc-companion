import { X509Certificate } from 'node:crypto'
import { loadMtlsIdentity } from './mtls-identity-client.mjs'

const DEVICE_URN = /^URI:urn:mlc:device:([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i

function unavailable() {
  const error = new Error('Identité locale de l agent indisponible.')
  error.code = 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE'
  return error
}

/**
 * Lit le deviceId local depuis le SAN du certificat client mTLS
 * (`URI:urn:mlc:device:<uuid>`). C'est la même identité que celle authentifiée
 * par la Centrale sur le canal mTLS, mais vérifiable hors réseau : elle sert de
 * référence locale pour refuser une intention reboot adressée à un autre
 * appareil.
 */
export function readDeviceIdFromCertificate(certificatePem, { parseCertificate = (pem) => new X509Certificate(pem) } = {}) {
  if (typeof certificatePem !== 'string' || certificatePem.length === 0 || typeof parseCertificate !== 'function') throw unavailable()

  let subjectAltName
  try {
    subjectAltName = parseCertificate(certificatePem).subjectAltName
  } catch {
    throw unavailable()
  }
  if (typeof subjectAltName !== 'string' || subjectAltName.length === 0) throw unavailable()

  const matches = []
  for (const entry of subjectAltName.split(',')) {
    const match = DEVICE_URN.exec(entry.trim())
    if (match) matches.push(match[1].toLowerCase())
  }
  // Aucune identité, ou plusieurs : la comparaison serait ambiguë, donc refus.
  if (matches.length !== 1) throw unavailable()
  return matches[0]
}

/**
 * Identité locale de l'agent. Lecture purement locale des fichiers d'identité
 * mTLS (modes et propriétaires déjà contrôlés par `loadMtlsIdentity`) : aucun
 * réseau, aucun secret exposé. Fermée si le certificat ou son SAN manque.
 */
export function createLocalDeviceIdentity({ loadIdentity = loadMtlsIdentity, parseCertificate } = {}) {
  if (typeof loadIdentity !== 'function') throw unavailable()
  const options = parseCertificate === undefined ? {} : { parseCertificate }
  if (options.parseCertificate !== undefined && typeof options.parseCertificate !== 'function') throw unavailable()
  return Object.freeze({
    read() {
      try {
        const identity = loadIdentity()
        if (!identity || typeof identity !== 'object' || typeof identity.clientCertificatePem !== 'string') throw unavailable()
        return readDeviceIdFromCertificate(identity.clientCertificatePem, options)
      } catch (error) {
        if (error?.code === 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE') throw error
        throw unavailable()
      }
    },
  })
}
