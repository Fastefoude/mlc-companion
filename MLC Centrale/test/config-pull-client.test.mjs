import test from 'node:test'
import assert from 'node:assert/strict'
import { createConfigPullClient } from '../src/config-pull-client.mjs'

const channel = { baseUrl: 'http://192.168.1.50:3000', token: 'a'.repeat(64) }
const revision = 'b'.repeat(64)
const projection = {
  schemaVersion: 1,
  revision,
  configuration: {
    enabled: true,
    central: { baseUrl: 'https://mlc-central.example.invalid' },
    device: { publicId: 'mlc-device-001' },
  },
}

test('le client de pull tire une projection expurgée avec le canal de l appareil et un timeout borné', async () => {
  const calls = []
  const client = createConfigPullClient({
    fetch: async (url, options) => {
      calls.push({ url, options })
      return { ok: true, status: 200, json: async () => ({ ok: true, projection }) }
    },
    timeoutMilliseconds: 1_000,
  })

  const result = await client.pull(channel)

  assert.deepEqual(result, { ok: true, projection })
  assert.equal(calls[0].url, 'http://192.168.1.50:3000/api/config-projection')
  assert.equal(calls[0].options.headers.authorization, `Bearer ${channel.token}`)
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  assert.doesNotMatch(JSON.stringify(result), /token|secret|credential|password/i)
})

test('le client expurge un refus ou une réponse invalide du ServerCOM', async () => {
  const client = createConfigPullClient({
    fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: { detail: 'secret server detail' } }) }),
  })

  assert.deepEqual(await client.pull(channel), { ok: false, reason: 'refuse_par_servercom' })
})
