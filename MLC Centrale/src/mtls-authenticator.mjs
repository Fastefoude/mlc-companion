import { createHash, X509Certificate } from 'node:crypto'

const DEVICE_SAN_PATTERN = /^URI:urn:mlc:device:[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function certificateIdentity(request) {
  const socket = request?.socket
  if (!socket || socket.authorized !== true || typeof socket.getPeerCertificate !== 'function') return null

  let peer
  let certificate
  try {
    peer = socket.getPeerCertificate(true)
    if (!peer?.raw) return null
    certificate = new X509Certificate(peer.raw)
  } catch {
    return null
  }

  const serialHex = certificate.serialNumber.replaceAll(':', '').toLowerCase()
  const subjectAltName = certificate.subjectAltName
  if (!/^[a-f0-9]{16,128}$/i.test(serialHex) || !DEVICE_SAN_PATTERN.test(subjectAltName)) return null

  let publicKeySha256
  try {
    publicKeySha256 = createHash('sha256')
      .update(certificate.publicKey.export({ format: 'der', type: 'spki' }))
      .digest('hex')
  } catch {
    return null
  }

  return { serialHex, publicKeySha256, subjectAltName }
}

export function createMtlsAuthenticator({ mtlsRepository } = {}) {
  return Object.freeze({
    async authenticate(request) {
      if (!mtlsRepository || typeof mtlsRepository.authenticate !== 'function') {
        return { configured: false, device: null }
      }
      const identity = certificateIdentity(request)
      if (!identity) return { configured: true, device: null }
      try {
        const device = await mtlsRepository.authenticate(identity)
        return { configured: true, device, identity: device ? identity : null }
      } catch {
        return { configured: true, device: null }
      }
    },
  })
}
