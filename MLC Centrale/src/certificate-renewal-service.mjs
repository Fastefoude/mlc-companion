import { randomUUID } from 'node:crypto'

export function createCertificateRenewalService({
  enrollmentRepository,
  enrollmentCertificateService,
  createId = randomUUID,
} = {}) {
  if (typeof enrollmentRepository?.renewCertificate !== 'function') {
    throw new Error('enrollmentRepository.renewCertificate est requis.')
  }
  if (typeof enrollmentCertificateService?.issueClientCertificate !== 'function') {
    throw new Error('enrollmentCertificateService.issueClientCertificate est requis.')
  }
  if (typeof createId !== 'function') {
    throw new Error('createId est invalide.')
  }

  return Object.freeze({
    async renew({ deviceId, csrPem }) {
      let issuedMaterial
      const certificate = await enrollmentRepository.renewCertificate({
        deviceId,
        csrPem,
        actorId: 'certificate-renewal-service',
        issueCertificate: async (input) => {
          issuedMaterial = await enrollmentCertificateService.issueClientCertificate(input)
          return { id: createId(), ...issuedMaterial }
        },
      })
      if (!certificate || !issuedMaterial) {
        throw new Error('Renouvellement refusé.')
      }
      return Object.freeze({
        certificateId: certificate.id,
        certificatePem: issuedMaterial.certificatePem,
        caCertificatePem: issuedMaterial.caCertificatePem,
        serialHex: certificate.serialHex,
        subjectAltName: certificate.subjectAltName,
        notBefore: certificate.notBefore,
        notAfter: certificate.notAfter,
      })
    },
  })
}
