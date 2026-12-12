import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const composeUrl = new URL('../deploy/docker/compose.yaml', import.meta.url)

test('le compose ajoute InfluxDB privé avec le bucket événements et un secret externe', async () => {
  const compose = await readFile(composeUrl, 'utf8')

  assert.match(compose, /influxdb:\n    image: influxdb:2\.7\.11-alpine/)
  assert.doesNotMatch(compose, /8086:8086/)
  assert.match(compose, /DOCKER_INFLUXDB_INIT_BUCKET: mlc_agent_events/)
  assert.match(compose, /DOCKER_INFLUXDB_INIT_RETENTION: 2160h/)
  assert.match(compose, /influx_events_token/)
  assert.match(compose, /mlc_central_influx_events_data:/)
})

test('le compose isole PostgreSQL sur loopback avec secret externe et volume persistant', async () => {
  const compose = await readFile(composeUrl, 'utf8')

  assert.match(compose, /image: postgres:18\.7-bookworm/)
  assert.match(compose, /127\.0\.0\.1:5432:5432/)
  assert.match(compose, /POSTGRES_PASSWORD_FILE: \/run\/secrets\/postgres_password/)
  assert.match(compose, /file: \$\{MLC_POSTGRES_PASSWORD_FILE:\?[^}]+\}/)
  assert.match(compose, /mlc_central_postgres_data:/)
  assert.match(compose, /pg_isready -U \$\$POSTGRES_USER -d \$\$POSTGRES_DB/)
})
