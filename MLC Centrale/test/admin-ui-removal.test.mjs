import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { serveAdminAsset } from '../src/admin-ui.mjs'

class Element {
  constructor() {
    this.children = []
    this.listeners = new Map()
    this.hidden = false
    this.checked = false
    this.disabled = false
    this.className = ''
    this.textContent = ''
    this.value = ''
    this.tabIndex = 0
  }

  addEventListener(type, listener) { this.listeners.set(type, listener) }
  replaceChildren(...children) { this.children = children }
  append(child) { this.children.push(child) }
  reset() {}
  async trigger(type) { return this.listeners.get(type)?.({ preventDefault() {} }) }
}

function servedAsset(path) {
  let body = null
  const handled = serveAdminAsset({ url: path }, { writeHead() {}, end(value) { body = value } })
  assert.equal(handled, true)
  return body
}

async function drain() {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

const device = { id: 'device-del', displayName: 'Pi à supprimer', enrollmentState: 'enrolled', lastSeenAt: null }

function contextFor({ operations, deleteResponses, confirms }) {
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  let deleteIndex = 0
  const fetches = []
  const context = {
    document: { getElementById: element, createElement: () => new Element() },
    crypto: { randomUUID: () => 'request-id' },
    confirm: (message) => { confirms.push(message); return true },
    URL,
    fetch: async (path, options = {}) => {
      fetches.push({ path, method: options.method || 'GET' })
      if (options.method === 'DELETE') {
        const next = deleteResponses[Math.min(deleteIndex++, deleteResponses.length - 1)]
        return {
          status: next.status,
          ok: next.status >= 200 && next.status < 300,
          json: async () => next.body,
        }
      }
      if (path === '/api/devices') return { status: 200, ok: true, json: async () => ({ items: [device] }) }
      if (path === '/api/devices/device-del') return { status: 200, ok: true, json: async () => ({ id: device.id, archivedAt: null, lastSeenAt: null }) }
      if (path === '/api/operations?deviceId=device-del') return { status: 200, ok: true, json: async () => ({ items: operations }) }
      if (path === '/api/devices/device-del/enrollment-invitations') return { status: 200, ok: true, json: async () => ({ items: [] }) }
      if (path === '/api/devices/device-del/report') return { status: 200, ok: true, json: async () => ({ report: null }) }
      return { status: 404, ok: false, json: async () => ({}) }
    },
  }
  new Script(servedAsset('/admin/app.js')).runInNewContext(context)
  return { element, fetches }
}

test('le dialogue de suppression annonce le nombre d’opérations actives et envoie la confirmation', async () => {
  const confirms = []
  const { element, fetches } = contextFor({
    operations: [
      { id: 'op-1', adapterKind: 'companion', action: 'install-release', artifactId: null, state: 'queued', attempt: 0 },
      { id: 'op-2', adapterKind: 'companion', action: 'install-release', artifactId: null, state: 'done', attempt: 0 },
    ],
    deleteResponses: [{ status: 204, body: null }],
    confirms,
  })
  await element('refresh').trigger('click')
  await drain()
  await element('devices').children[0].trigger('click')
  await drain()
  await element('delete-device').trigger('click')
  await drain()

  assert.equal(confirms.length, 1)
  assert.match(confirms[0], /1 opération\(s\) en cours ou en attente seront arrêtées avant suppression/)
  const deletes = fetches.filter((call) => call.method === 'DELETE')
  assert.equal(deletes.length, 1)
  assert.equal(deletes[0].path, '/api/devices/device-del?confirm=1')
  assert.equal(element('device-action-status').textContent, 'Appareil supprimé.')
})

test('si une opération apparaît après le calcul local, un second dialogue annonce le compte serveur', async () => {
  const confirms = []
  const { element, fetches } = contextFor({
    operations: [],
    deleteResponses: [
      { status: 409, body: { error: 'confirmation_requise', operations: 2, pending: 1, inProgress: 1 } },
      { status: 204, body: null },
    ],
    confirms,
  })
  await element('refresh').trigger('click')
  await drain()
  await element('devices').children[0].trigger('click')
  await drain()
  await element('delete-device').trigger('click')
  await drain()

  assert.equal(confirms.length, 2)
  assert.match(confirms[1], /2 opération\(s\) en cours ou en attente seront arrêtées avant suppression/)
  const deletes = fetches.filter((call) => call.method === 'DELETE')
  assert.deepEqual(deletes.map((call) => call.path), [
    '/api/devices/device-del',
    '/api/devices/device-del?confirm=1',
  ])
})
