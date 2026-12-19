import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const composeUrl = new URL('../deploy/docker/compose.yaml', import.meta.url)
const influxComposeUrl = new URL('../deploy/docker/compose.influx.yaml', import.meta.url)

test('le compose Influx optionnel isole son service privé, ses secrets et son volume', async () => {
  const [compose, influxCompose] = await Promise.all([
    readFile(composeUrl, 'utf8'),
    readFile(influxComposeUrl, 'utf8'),
  ])

  assert.doesNotMatch(compose, /influxdb:|MLC_INFLUX|influx_events_token|mlc_central_influx_events_data/)
  assert.match(influxCompose, /influxdb:\n    image: influxdb:2\.7\.11-alpine/)
  assert.doesNotMatch(influxCompose, /8086:8086/)
  assert.match(influxCompose, /DOCKER_INFLUXDB_INIT_BUCKET: mlc_agent_events/)
  assert.match(influxCompose, /DOCKER_INFLUXDB_INIT_RETENTION: 2160h/)
  assert.match(influxCompose, /influx_events_token/)
  assert.match(influxCompose, /mlc_central_influx_events_data:/)
})

test('le compose PostgreSQL reste autonome, sur loopback, avec secret externe et volume persistant', async () => {
  const compose = await readFile(composeUrl, 'utf8')

  assert.match(compose, /image: postgres:18\.7-bookworm/)
  assert.match(compose, /127\.0\.0\.1:5432:5432/)
  assert.match(compose, /POSTGRES_PASSWORD_FILE: \/run\/secrets\/postgres_password/)
  assert.match(compose, /file: \$\{MLC_POSTGRES_PASSWORD_FILE:\?[^}]+\}/)
  assert.match(compose, /mlc_central_postgres_data:/)
  assert.match(compose, /pg_isready -U \$\$POSTGRES_USER -d \$\$POSTGRES_DB/)
})
