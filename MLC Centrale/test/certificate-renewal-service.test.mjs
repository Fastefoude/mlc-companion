import test from 'node:test'
import assert from 'node:assert/strict'
import { createCertificateRenewalService } from '../src/certificate-renewal-service.mjs'

const DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const CERTIFICATE_ID = '22222222-2222-4222-8222-222222222222'

test('renew délègue la signature au service de certificats puis retourne le matériau public du certificat renouvelé', async () => {
  let repositoryInput
  const issuedMaterial = {
    serialHex: 'a'.repeat(32),
    publicKeySha256: 'b'.repeat(64),
    subjectAltName: `URI:urn:mlc:device:${DEVICE_ID}`,
    notBefore: '2030-01-15T12:00:00.000Z',
    notAfter: '2030-04-15T12:00:00.000Z',
    certificatePem: '-----BEGIN CERTIFICATE-----\nrenewed\n-----END CERTIFICATE-----\n',
    caCertificatePem: '-----BEGIN CERTIFICATE-----\nca\n-----END CERTIFICATE-----\n',
  }
  const enrollmentRepository = {
    async renewCertificate(input) {
      repositoryInput = input
      const issued = await input.issueCertificate({ deviceId: DEVICE_ID, csrPem: 'csr-renewal' })
      assert.deepEqual(issued, { id: CERTIFICATE_ID, ...issuedMaterial })
      return {
        id: CERTIFICATE_ID,
        deviceId: DEVICE_ID,
        serialHex: issuedMaterial.serialHex,
        publicKeySha256: issuedMaterial.publicKeySha256,
        subjectAltName: issuedMaterial.subjectAltName,
        notBefore: issuedMaterial.notBefore,
        notAfter: issuedMaterial.notAfter,
      }
    },
  }
  const certificateService = {
    async issueClientCertificate(input) {
      assert.deepEqual(input, { deviceId: DEVICE_ID, csrPem: 'csr-renewal' })
      return issuedMaterial
    },
  }
  const service = createCertificateRenewalService({
    enrollmentRepository,
    enrollmentCertificateService: certificateService,
    createId: () => CERTIFICATE_ID,
  })

  const renewed = await service.renew({ deviceId: DEVICE_ID, csrPem: 'csr-renewal' })

  assert.deepEqual(repositoryInput, {
    deviceId: DEVICE_ID,
    csrPem: 'csr-renewal',
    actorId: 'certificate-renewal-service',
    issueCertificate: repositoryInput.issueCertificate,
  })
  assert.deepEqual(renewed, {
    certificateId: CERTIFICATE_ID,
    certificatePem: issuedMaterial.certificatePem,
    caCertificatePem: issuedMaterial.caCertificatePem,
    serialHex: issuedMaterial.serialHex,
    subjectAltName: issuedMaterial.subjectAltName,
    notBefore: issuedMaterial.notBefore,
    notAfter: issuedMaterial.notAfter,
  })
})
