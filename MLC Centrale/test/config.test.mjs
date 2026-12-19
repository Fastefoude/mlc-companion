import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config.mjs'

const repositoryTestPath = path.dirname(fileURLToPath(import.meta.url))

test('loadConfig accepte une URL PostgreSQL locale, un fichier d’identifiants externe et fixe le port HTTP loopback', () => {
  const config = loadConfig({
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  })

  assert.equal(config.databaseUrl, 'postgresql://mlc_central@127.0.0.1:5432/mlc_central')
  assert.equal(config.operatorCredentialsFile, 'C:/secrets/mlc-central-operator.json')
  assert.equal(config.artifactStorageRoot, 'C:/data/mlc-central-artifacts')
  assert.equal(config.httpHost, '127.0.0.1')
  assert.equal(config.httpPort, 8780)
  assert.equal(config.protocol, 'http')
  assert.equal(config.leaseExpiryWorkerIntervalMilliseconds, 5_000)
})

test('loadConfig garde le relais InfluxDB désactivé par défaut et exige une configuration complète lorsqu il est activé', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central_login@postgres:5432/mlc_central',
    MLC_DEPLOYMENT_TARGET: 'docker-debian',
    MLC_OPERATOR_CREDENTIALS_FILE: '/run/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: '/var/lib/mlc-central/artifacts',
  }

  assert.equal(loadConfig(base).influxEvents, null)
  assert.throws(
    () => loadConfig({ ...base, MLC_INFLUX_EVENTS_ENABLED: 'true' }),
    /MLC_INFLUX_EVENTS_URL/,
  )
  assert.deepEqual(loadConfig({
    ...base,
    MLC_INFLUX_EVENTS_ENABLED: 'true',
    MLC_INFLUX_EVENTS_URL: 'http://influxdb:8086',
    MLC_INFLUX_EVENTS_ORG: 'mlc',
    MLC_INFLUX_EVENTS_TOKEN_FILE: '/run/secrets/influx_events_token',
  }).influxEvents, {
    url: 'http://influxdb:8086',
    org: 'mlc',
    bucket: 'mlc_agent_events',
    tokenFile: '/run/secrets/influx_events_token',
  })
})

test('loadConfig accepte le loopback IPv6 encadré pour le relais InfluxDB', () => {
  const config = loadConfig({
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    MLC_INFLUX_EVENTS_ENABLED: 'true',
    MLC_INFLUX_EVENTS_URL: 'http://[::1]:8086',
    MLC_INFLUX_EVENTS_ORG: 'mlc',
    MLC_INFLUX_EVENTS_TOKEN_FILE: 'C:/secrets/influx_events_token',
  })

  assert.deepEqual(config.influxEvents, {
    url: 'http://[::1]:8086',
    org: 'mlc',
    bucket: 'mlc_agent_events',
    tokenFile: 'C:/secrets/influx_events_token',
  })
})

test('loadConfig refuse une activation InfluxDB ambiguë ou un jeton placé dans le dépôt', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central_login@postgres:5432/mlc_central',
    MLC_DEPLOYMENT_TARGET: 'docker-debian',
    MLC_OPERATOR_CREDENTIALS_FILE: '/run/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: '/var/lib/mlc-central/artifacts',
  }
  assert.throws(() => loadConfig({ ...base, MLC_INFLUX_EVENTS_ENABLED: 'TRUE' }), /MLC_INFLUX_EVENTS_ENABLED/)
  assert.throws(() => loadConfig({
    ...base,
    MLC_INFLUX_EVENTS_ENABLED: 'true',
    MLC_INFLUX_EVENTS_URL: 'http://influxdb:8086',
    MLC_INFLUX_EVENTS_ORG: 'mlc',
    MLC_INFLUX_EVENTS_TOKEN_FILE: path.join(repositoryTestPath, 'token'),
  }), /dépôt/)
})

test('loadConfig refuse les URL InfluxDB non locales ou malformées', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    MLC_INFLUX_EVENTS_ENABLED: 'true',
    MLC_INFLUX_EVENTS_ORG: 'mlc',
    MLC_INFLUX_EVENTS_TOKEN_FILE: 'C:/secrets/influx_events_token',
  }

  for (const url of [
    'http://[::ffff:127.0.0.1]:8086',
    'http://[::ffff:7f00:1]:8086',
    'http://::1:8086',
    'https://outside.example',
  ]) {
    assert.throws(
      () => loadConfig({ ...base, MLC_INFLUX_EVENTS_URL: url }),
      /MLC_INFLUX_EVENTS_URL/,
      url,
    )
  }
})

test('loadConfig accepte le nom de service PostgreSQL uniquement dans le déploiement Docker Debian', () => {
  const config = loadConfig({
    MLC_DATABASE_URL: 'postgresql://mlc_central_login@postgres:5432/mlc_central',
    MLC_DEPLOYMENT_TARGET: 'docker-debian',
    MLC_OPERATOR_CREDENTIALS_FILE: '/run/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: '/var/lib/mlc-central/artifacts',
  })

  assert.equal(config.databaseUrl, 'postgresql://mlc_central_login@postgres:5432/mlc_central')
})

test('loadConfig refuse le nom de service Docker hors du déploiement Docker Debian', () => {
  assert.throws(
    () => loadConfig({ MLC_DATABASE_URL: 'postgresql://mlc_central_login@postgres:5432/mlc_central' }),
    /locale/,
  )
})

test('loadConfig refuse une base non locale', () => {
  assert.throws(
    () => loadConfig({ MLC_DATABASE_URL: 'postgresql://mlc_central@db.example.test:5432/mlc_central' }),
    /locale/,
  )
})

test('loadConfig refuse une URL PostgreSQL absente', () => {
  assert.throws(() => loadConfig({}), /MLC_DATABASE_URL/)
})

test('loadConfig refuse un fichier d’identifiants opérateur absent', () => {
  assert.throws(
    () => loadConfig({ MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central' }),
    /MLC_OPERATOR_CREDENTIALS_FILE/,
  )
})

test('loadConfig refuse une racine de stockage d’artefacts absente', () => {
  assert.throws(
    () => loadConfig({
      MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
      MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    }),
    /MLC_ARTIFACT_STORAGE_ROOT/,
  )
})

test('loadConfig accepte une CA d’enrôlement uniquement depuis des chemins externes appariés', () => {
  const config = loadConfig({
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem',
    MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
  })

  assert.deepEqual(config.enrollmentCa, {
    certificateFile: 'C:/secrets/mlc-enrollment-ca.pem',
    privateKeyFile: 'C:/secrets/mlc-enrollment-ca-key.pem',
  })
})

test('loadConfig refuse une CA d’enrôlement partielle ou placée dans le dépôt', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  }
  assert.throws(
    () => loadConfig({ ...base, MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem' }),
    /ensemble/,
  )
  assert.throws(
    () => loadConfig({
      ...base,
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: path.join(repositoryTestPath, 'ca.pem'),
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
    }),
    /dépôt/,
  )
})

test('loadConfig accepte un listener HTTPS loopback seulement avec sa paire de serveur externe et la CA d enrôlement', () => {
  const config = loadConfig({
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem',
    MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
    MLC_HTTPS_SERVER_CERTIFICATE_FILE: 'C:/secrets/mlc-central-server.pem',
    MLC_HTTPS_SERVER_PRIVATE_KEY_FILE: 'C:/secrets/mlc-central-server-key.pem',
  })

  assert.deepEqual(config.httpsListener, {
    certificateFile: 'C:/secrets/mlc-central-server.pem',
    privateKeyFile: 'C:/secrets/mlc-central-server-key.pem',
    caCertificateFile: 'C:/secrets/mlc-enrollment-ca.pem',
  })
  assert.equal(config.protocol, 'https')
})

test('loadConfig refuse un listener HTTPS partiel, hors CA ou placé dans le dépôt', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  }
  assert.throws(
    () => loadConfig({ ...base, MLC_HTTPS_SERVER_CERTIFICATE_FILE: 'C:/secrets/mlc-central-server.pem' }),
    /ensemble/,
  )
  assert.throws(
    () => loadConfig({
      ...base,
      MLC_HTTPS_SERVER_CERTIFICATE_FILE: 'C:/secrets/mlc-central-server.pem',
      MLC_HTTPS_SERVER_PRIVATE_KEY_FILE: 'C:/secrets/mlc-central-server-key.pem',
    }),
    /CA d’enrôlement/,
  )
  assert.throws(
    () => loadConfig({
      ...base,
      MLC_ENROLLMENT_CA_CERTIFICATE_FILE: 'C:/secrets/mlc-enrollment-ca.pem',
      MLC_ENROLLMENT_CA_PRIVATE_KEY_FILE: 'C:/secrets/mlc-enrollment-ca-key.pem',
      MLC_HTTPS_SERVER_CERTIFICATE_FILE: path.join(repositoryTestPath, 'server.pem'),
      MLC_HTTPS_SERVER_PRIVATE_KEY_FILE: 'C:/secrets/mlc-central-server-key.pem',
    }),
    /dépôt/,
  )
})

test('loadConfig borne l’intervalle configurable du worker d’expiration', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  }
  assert.equal(loadConfig({ ...base, MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS: '1200' }).leaseExpiryWorkerIntervalMilliseconds, 1_200)
  assert.throws(
    () => loadConfig({ ...base, MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS: '999' }),
    /MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS/,
  )
  assert.throws(
    () => loadConfig({ ...base, MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS: '60001' }),
    /MLC_LEASE_EXPIRY_WORKER_INTERVAL_MS/,
  )
})

test('loadConfig accepte une configuration de sauvegarde externe isolée des racines actives', () => {
  const config = loadConfig({
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
    MLC_BACKUP_KEY_FILE: 'C:/secrets/mlc-backup.key',
    MLC_BACKUP_ROOT: 'C:/backups/mlc-central',
  })

  assert.deepEqual(config.backup, {
    keyFile: 'C:/secrets/mlc-backup.key',
    root: 'C:/backups/mlc-central',
  })
})

test('loadConfig refuse une configuration de sauvegarde partielle ou située dans une racine interdite', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  }

  assert.throws(
    () => loadConfig({ ...base, MLC_BACKUP_ROOT: 'C:/backups/mlc-central' }),
    /MLC_BACKUP_KEY_FILE et MLC_BACKUP_ROOT/,
  )
  assert.throws(
    () => loadConfig({
      ...base,
      MLC_BACKUP_KEY_FILE: 'C:/secrets/mlc-backup.key',
      MLC_BACKUP_ROOT: 'C:/data/mlc-central-artifacts/backups',
    }),
    /stockage d’artefacts/,
  )
  assert.throws(
    () => loadConfig({
      ...base,
      MLC_BACKUP_KEY_FILE: 'C:/backups/mlc-central/mlc-backup.key',
      MLC_BACKUP_ROOT: 'C:/backups/mlc-central',
    }),
    /clé de sauvegarde/,
  )
})

test('loadConfig active la voie reboot par défaut et suit MLC_REBOOT_ENABLED', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  }
  assert.equal(loadConfig(base).rebootEnabled, true)
  assert.equal(loadConfig({ ...base, MLC_REBOOT_ENABLED: 'false' }).rebootEnabled, false)
  assert.equal(loadConfig({ ...base, MLC_REBOOT_ENABLED: 'true' }).rebootEnabled, true)
})

test('loadConfig refuse une valeur MLC_REBOOT_ENABLED ambiguë (fail-closed)', () => {
  const base = {
    MLC_DATABASE_URL: 'postgresql://mlc_central@127.0.0.1:5432/mlc_central',
    MLC_OPERATOR_CREDENTIALS_FILE: 'C:/secrets/mlc-central-operator.json',
    MLC_ARTIFACT_STORAGE_ROOT: 'C:/data/mlc-central-artifacts',
  }
  for (const value of ['oui', '1', '', 'TRUE ', 'enabled']) {
    assert.throws(() => loadConfig({ ...base, MLC_REBOOT_ENABLED: value }), /MLC_REBOOT_ENABLED/)
  }
})
