import test from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../src/config.mjs'

const BASE = {
  MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
  MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
  MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
}

const TLS = {
  MLC_HTTPS_SERVER_CERTIFICATE_FILE: 'C:/secrets/server.crt',
  MLC_HTTPS_SERVER_PRIVATE_KEY_FILE: 'C:/secrets/server.key',
  MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/enrollment-ca.crt',
  MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/enrollment-ca.key',
}

test('le listener reste loopback par défaut sur 8780', () => {
  const config = loadConfig({ ...BASE })
  assert.equal(config.httpHost, '127.0.0.1')
  assert.equal(config.httpPort, 8780)
})

test('un hôte et un port explicites sont honorés derrière TLS', () => {
  const config = loadConfig({
    ...BASE,
    ...TLS,
    MLC_HTTP_HOST: '0.0.0.0',
    MLC_HTTP_PORT: '8443',
  })
  assert.equal(config.httpHost, '0.0.0.0')
  assert.equal(config.httpPort, 8443)
  assert.equal(config.protocol, 'https')
})

test('un bind non-loopback sans TLS est refusé', () => {
  for (const host of ['0.0.0.0', '192.168.0.50', 'central.mlc.lan']) {
    assert.throws(
      () => loadConfig({ ...BASE, MLC_HTTP_HOST: host }),
      /TLS/,
      `bind non-loopback accepté sans TLS: ${host}`,
    )
  }
})

test('un port hors contrat est refusé', () => {
  for (const port of ['0', '65536', 'abc', '80.5', '-1', '']) {
    assert.throws(() => loadConfig({ ...BASE, MLC_HTTP_PORT: port }), /MLC_HTTP_PORT/)
  }
})

test('un hôte au format invalide est refusé même derrière TLS', () => {
  for (const host of ['', ' ', 'espaces dedans', 'hote/../etc', 'a'.repeat(300)]) {
    assert.throws(() => loadConfig({ ...BASE, ...TLS, MLC_HTTP_HOST: host }), /MLC_HTTP_HOST/)
  }
})

test('loopback reste accepté sans TLS, quel que soit le port', () => {
  const config = loadConfig({ ...BASE, MLC_HTTP_HOST: '127.0.0.1', MLC_HTTP_PORT: '9780' })
  assert.equal(config.httpHost, '127.0.0.1')
  assert.equal(config.httpPort, 9780)
  assert.equal(config.protocol, 'http')
})
