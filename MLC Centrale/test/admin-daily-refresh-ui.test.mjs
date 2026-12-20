import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { serveAdminAsset } from '../src/admin-ui.mjs'

class Element {
  constructor() { this.children = []; this.listeners = new Map(); this.textContent = ''; this.checked = false; this.disabled = false }
  addEventListener(type, listener) { this.listeners.set(type, listener) }
  append(...children) { this.children.push(...children) }
  replaceChildren(...children) { this.children = children }
  querySelector(selector) { return selector === 'input[name=dailyRefreshTarget]:checked' ? this.children.flatMap((item) => item.children ?? []).find((item) => item.name === 'dailyRefreshTarget' && item.checked) ?? null : null }
  async trigger(type) { return this.listeners.get(type)?.({ preventDefault() {} }) }
}

function asset(path) {
  let body = null
  assert.equal(serveAdminAsset({ url: path }, { writeHead() {}, end(value) { body = value } }), true)
  return body
}

async function drain() { await new Promise((resolve) => setImmediate(resolve)); await new Promise((resolve) => setImmediate(resolve)) }

test('le moniteur quotidien cible un appareil, affiche les états et ne confirme pas avant preuve', async () => {
  const page = asset('/admin')
  assert.match(page, /Variables quotidiennes/)
  assert.match(page, /Ne déclarez jamais de secrets/)
  const elements = new Map()
  const get = (id) => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id) }
  const calls = []
  const first = '11111111-1111-4111-8111-111111111111'
  const second = '22222222-2222-4222-8222-222222222222'
  const statuses = new Map([[first, { state: 'requested', requestedAt: '2030-01-01T00:00:00.000Z', claimedAt: null, completedAt: null, expiresAt: '2030-01-01T00:05:00.000Z' }], [second, null]])
  new Script(asset('/admin/daily-refresh-ui.js')).runInNewContext({
    document: { getElementById: get, createElement: () => new Element(), createTextNode: (text) => ({ textContent: text, children: [] }) },
    fetch: async (path, options = {}) => {
      calls.push([path, options])
      if (path === '/api/devices?limit=100&offset=0') return { ok: true, json: async () => ({ items: [{ id: first, displayName: 'Premier' }, { id: second, displayName: 'Second' }] }) }
      if (path === '/api/admin/csrf') return { ok: true, json: async () => ({ csrfToken: 'csrf' }) }
      if (path === `/api/admin/devices/${first}/daily-variables/refresh`) return { ok: true, status: 202, json: async () => ({ ...statuses.get(first), state: 'requested' }) }
      if (path === `/api/admin/devices/${first}/daily-variables/refresh/status`) return { ok: true, json: async () => statuses.get(first) }
      throw new Error('appel inattendu ' + path)
    },
    setInterval() { return { id: 1 } }, clearInterval() {},
  })
  await drain()
  const target = get('daily-refresh-targets').children[0].children[0]
  target.checked = true
  await get('daily-refresh-form').trigger('submit'); await drain()
  assert.equal(calls.filter(([path]) => path === `/api/admin/devices/${first}/daily-variables/refresh`).length, 1)
  assert.equal(calls.filter(([path]) => path.includes(second)).length, 0, 'aucune demande ne vise le second appareil')
  assert.match(get('daily-refresh-result').textContent, /Demandé.*en attente de collecte/, 'une demande n’est pas un succès')

  statuses.set(first, { state: 'succeeded', requestedAt: '2030-01-01T00:00:00.000Z', claimedAt: '2030-01-01T00:01:00.000Z', completedAt: '2030-01-01T00:02:00.000Z', expiresAt: '2030-01-01T00:05:00.000Z' })
  await get('daily-refresh-status').trigger('click'); await drain()
  assert.match(get('daily-refresh-result').textContent, /Réussi.*preuve de collecte reçue/, 'le succès est réservé à la preuve corrélée')
})

test('le moniteur Centrale servi lit les valeurs par appareil depuis son API PostgreSQL', () => {
  const page = asset('/admin')
  const script = asset('/admin/daily-variables-monitor-ui.js')
  assert.doesNotThrow(() => new Script(script))
  assert.match(page, /Variables reçues \(quotidiennes et à chaque changement\)/)
  assert.match(page, /Fraîcheur/)
  assert.match(script, /\/realtime-variables/)
  assert.doesNotMatch(script, /influx/i)
})
