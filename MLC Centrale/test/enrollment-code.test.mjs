import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeEnrollmentCode, parseEnrollmentCode } from '../src/enrollment-code.mjs'

const CA = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBmTCCAU+gAwIBAgIUexample',
  '-----END CERTIFICATE-----',
].join('\n') + '\n'
const TOKEN = 'a'.repeat(43)
const URL_BASE = 'https://mlc-central.exemple.lan:8443'

test('le code d’enrôlement encode le jeton, l’URL et la CA puis se relit à l’identique', () => {
  const code = encodeEnrollmentCode({ centralBaseUrl: URL_BASE, token: TOKEN, caCertificatePem: CA })
  assert.match(code, /^mlc1\.[A-Za-z0-9_-]+$/)
  assert.deepEqual(parseEnrollmentCode(code), {
    centralBaseUrl: URL_BASE,
    token: TOKEN,
    caCertificatePem: CA,
    allowInsecureTransport: false,
  })
})

test('l’URL centrale est normalisée vers son origine canonique', () => {
  const code = encodeEnrollmentCode({ centralBaseUrl: `${URL_BASE}/`, token: TOKEN, caCertificatePem: CA })
  assert.equal(parseEnrollmentCode(code).centralBaseUrl, URL_BASE)
})

test('le code refuse toute matière absente ou non conforme', () => {
  const invalid = [
    { centralBaseUrl: 'http://mlc-central.exemple.lan', token: TOKEN, caCertificatePem: CA },
    { centralBaseUrl: `${URL_BASE}/admin`, token: TOKEN, caCertificatePem: CA },
    { centralBaseUrl: 'https://user:secret@mlc-central.exemple.lan', token: TOKEN, caCertificatePem: CA },
    { centralBaseUrl: URL_BASE, token: 'trop-court', caCertificatePem: CA },
    { centralBaseUrl: URL_BASE, token: TOKEN, caCertificatePem: 'pas-un-certificat' },
    { centralBaseUrl: URL_BASE, token: TOKEN },
  ]
  for (const input of invalid) {
    assert.throws(() => encodeEnrollmentCode(input), { code: 'MLC_ENROLLMENT_CODE_INVALID' })
  }
})

test('un code relu est refusé s’il est tronqué, altéré ou d’un autre préfixe', () => {
  const code = encodeEnrollmentCode({ centralBaseUrl: URL_BASE, token: TOKEN, caCertificatePem: CA })
  const cases = [
    code.slice(0, -4),
    `${code}A`,
    code.replace('mlc1.', 'mlc2.'),
    'mlc1.pas-du-base64url!',
    '',
  ]
  for (const candidate of cases) {
    assert.throws(() => parseEnrollmentCode(candidate), { code: 'MLC_ENROLLMENT_CODE_INVALID' })
  }
})

test('un code ne contient aucune clé privée et reste de taille raisonnable', () => {
  const code = encodeEnrollmentCode({ centralBaseUrl: URL_BASE, token: TOKEN, caCertificatePem: CA })
  assert.equal(code.includes('PRIVATE KEY'), false)
  assert.ok(code.length < 8 * 1024, `code trop long : ${code.length}`)
})
