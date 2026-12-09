import test from 'node:test'
import assert from 'node:assert/strict'
import { createLocalDeviceIdentity, readDeviceIdFromCertificate } from '../src/device-identity.mjs'

const DEVICE_ID = '33333333-3333-4333-8333-333333333333'

// Certificat auto-signé Ed25519 portant uniquement
// `URI:urn:mlc:device:<uuid>` dans son SAN : même forme que le certificat
// client émis par la Centrale à l enrôlement.
const CLIENT_CERTIFICATE_PEM = `-----BEGIN CERTIFICATE-----
MIIBIjCB1aADAgECAgEBMAUGAytlcDAZMRcwFQYDVQQDEw5tbGMtYWdlbnQtdGVz
dDAeFw0yOTAxMDEwMDAwMDBaFw0zMTAxMDEwMDAwMDBaMBkxFzAVBgNVBAMTDm1s
Yy1hZ2VudC10ZXN0MCowBQYDK2VwAyEAJbJmcIEFCJvLyTNN5Hf0ojkHXW8BmSKR
s0B/3edmHJGjQjBAMD4GA1UdEQQ3MDWGM3VybjptbGM6ZGV2aWNlOjMzMzMzMzMz
LTMzMzMtNDMzMy04MzMzLTMzMzMzMzMzMzMzMzAFBgMrZXADQQAP9wjXYtsFhomJ
VuwsireEXUC61Wva4AMNKmcab2JFXGu+w+hs2uj+JrzfRdEOLIzxw/bzfivP58tb
Q0GaE1MN
-----END CERTIFICATE-----
`

test('readDeviceIdFromCertificate lit l identité locale depuis le SAN du certificat client réel', () => {
  assert.equal(readDeviceIdFromCertificate(CLIENT_CERTIFICATE_PEM), DEVICE_ID)
})

test('readDeviceIdFromCertificate normalise la casse et accepte les autres entrées SAN', () => {
  const parser = () => ({
    subjectAltName: `DNS:mlc-agent.invalid, URI:urn:mlc:device:${DEVICE_ID.toUpperCase()}, IP Address:10.0.0.1`,
  })
  assert.equal(readDeviceIdFromCertificate('pem', { parseCertificate: parser }), DEVICE_ID)
})

test('readDeviceIdFromCertificate refuse une identité absente, ambiguë ou non conforme', () => {
  for (const certificatePem of [null, undefined, 42, '', 'pas-un-pem']) {
    assert.throws(() => readDeviceIdFromCertificate(certificatePem), { code: 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE' })
  }
  for (const subjectAltName of [
    undefined,
    '',
    'DNS:mlc-agent.invalid',
    'URI:urn:mlc:device:pas-un-uuid',
    'URI:urn:mlc:device:',
    `URI:urn:other:device:${DEVICE_ID}`,
    `URI:urn:mlc:device:${DEVICE_ID}, URI:urn:mlc:device:44444444-4444-4444-8444-444444444444`,
  ]) {
    assert.throws(
      () => readDeviceIdFromCertificate('pem', { parseCertificate: () => ({ subjectAltName }) }),
      { code: 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE' },
      `SAN refusé attendu : ${String(subjectAltName)}`,
    )
  }
  assert.throws(
    () => readDeviceIdFromCertificate('pem', { parseCertificate: () => { throw new Error('certificat illisible') } }),
    { code: 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE' },
  )
})

test('createLocalDeviceIdentity lit le certificat client de l identité mTLS locale', () => {
  const identity = createLocalDeviceIdentity({
    loadIdentity: () => Object.freeze({ clientCertificatePem: CLIENT_CERTIFICATE_PEM }),
  })
  assert.equal(identity.read(), DEVICE_ID)
})

test('createLocalDeviceIdentity reste fermée si l identité locale est absente ou illisible', () => {
  for (const loadIdentity of [
    () => { throw new Error('fichier absent') },
    () => null,
    () => Object.freeze({ clientCertificatePem: '' }),
    () => Object.freeze({ clientCertificatePem: 'pas-un-pem' }),
  ]) {
    const identity = createLocalDeviceIdentity({ loadIdentity })
    assert.throws(() => identity.read(), { code: 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE' })
  }
  assert.throws(() => createLocalDeviceIdentity({ loadIdentity: 'file' }), { code: 'MLC_AGENT_DEVICE_IDENTITY_UNAVAILABLE' })
})
