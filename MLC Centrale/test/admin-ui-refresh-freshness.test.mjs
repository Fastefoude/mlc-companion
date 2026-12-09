import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { serveAdminAsset } from '../src/admin-ui.mjs'

class Element {
  constructor() { this.children = []; this.listeners = new Map(); this.hidden = false; this.className = ''; this.textContent = ''; this.checked = false }
  addEventListener(type, listener) { this.listeners.set(type, listener) }
  replaceChildren(...children) { this.children = children }
  append(child) { this.children.push(child) }
  reset() {}
  async trigger(type) { return this.listeners.get(type)?.({ preventDefault() {} }) }
}

function servedApp() {
  let body = null
  assert.equal(serveAdminAsset({ url: '/admin/app.js' }, { writeHead() {}, end(value) { body = value } }), true)
  return body
}

async function drain() {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

function textOf(element) { return [element.textContent, ...element.children.map(textOf)].join(' ') }

async function openDevice({ report, now = Date.parse('2030-01-01T00:00:00.000Z'), deferredReport = null } = {}) {
  const elements = new Map()
  const element = (id) => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id) }
  const timers = []
  const fetches = []
  const responses = new Map([
    ['/api/devices', { items: [{ id: 'first', displayName: 'Premier' }, { id: 'second', displayName: 'Second' }] }],
    ['/api/devices/first', { id: 'first', archivedAt: null }],
    ['/api/devices/second', { id: 'second', archivedAt: null }],
    ['/api/operations?deviceId=first', { items: [] }], ['/api/operations?deviceId=second', { items: [] }],
    ['/api/devices/first/enrollment-invitations', { items: [] }], ['/api/devices/second/enrollment-invitations', { items: [] }],
    ['/api/devices/first/report', { report }], ['/api/devices/second/report', { report }],
  ])
  const context = {
    document: { getElementById: element, createElement: () => new Element() }, crypto: { randomUUID: () => 'request-id' }, confirm: () => false, URL,
    Date: class extends Date { static now() { return now } },
    setInterval(callback, delay) { const timer = { callback, delay, cleared: false }; timers.push(timer); return timer },
    clearInterval(timer) { timer.cleared = true },
    fetch(path) {
      fetches.push(path)
      if (deferredReport?.has(path)) return deferredReport.get(path).promise
      const value = responses.get(path)
      return Promise.resolve({ status: 200, ok: true, json: async () => value })
    },
  }
  new Script(servedApp()).runInNewContext(context)
  await element('refresh').trigger('click'); await drain()
  await element('devices').children[0].trigger('click'); await drain()
  return { element, timers, fetches, responses, context }
}

const recent = { collectedAt: '2029-12-31T23:59:00.000Z', receivedAt: '2029-12-31T23:59:59.000Z', services: { companion: 'active', servercom: 'inactive' }, health: {} }

test('rafraîchit seulement le rapport sélectionné toutes les 30 s avec une seule minuterie', async () => {
  const ui = await openDevice({ report: recent })
  assert.equal(ui.timers.length, 1)
  assert.equal(ui.timers[0].delay, 30_000)
  await ui.timers[0].callback(); await drain()
  assert.deepEqual(ui.fetches.filter((path) => path.includes('operations') || path.includes('enrollment-invitations')), ['/api/operations?deviceId=first', '/api/devices/first/enrollment-invitations'])
  assert.equal(ui.fetches.filter((path) => path === '/api/devices/first/report').length, 2)
})

test('qualifie sans vert trompeur les rapports à la frontière, anciens, absents, invalides et futurs', async () => {
  const cases = [
    ['frontière', { ...recent, receivedAt: '2029-12-31T23:58:00.000Z' }],
    ['ancien', { ...recent, receivedAt: '2029-12-31T23:57:59.999Z' }],
    ['absent', null],
    ['invalide', { ...recent, receivedAt: 'invalide' }],
    ['futur', { ...recent, receivedAt: '2030-01-01T00:00:01.000Z' }],
  ]
  for (const [name, report] of cases) {
    const ui = await openDevice({ report })
    await ui.timers[0].callback(); await drain()
    assert.match(textOf(ui.element('telemetry')), /Sans nouvelles — état actuel inconnu/, name)
    if (ui.element('telemetry').children.length) assert.equal(ui.element('telemetry').children[0].children[0].className, 'reported-dot neutral', name)
  }
})

test('le rendu concret distingue communication récente et états de services rapportés', async () => {
  const ui = await openDevice({ report: recent })
  const rows = ui.element('telemetry').children

  assert.equal(rows.length, 4, 'les quatre voyants sont rendus dans le DOM de la vue appareil')
  assert.equal(rows[2].children[0].className, 'reported-dot active', 'une réception Centrale récente est positive')
  assert.match(rows[2].children[1].textContent, /Communication : En ligne — rapport reçu par Centrale/)
  assert.match(rows[0].children[1].textContent, /État rapporté Companion : Actif/)
  assert.match(rows[1].children[1].textContent, /État rapporté ServerCOM : Inactif/)
})

test('le dernier démarrage rapporté utilise les seuils stricts, le rapport récent et la date locale', async () => {
  const now = Date.parse('2030-01-01T00:00:00.000Z')
  const cases = [
    ['récent', '2029-12-25T00:00:00.000Z', 'reported-dot active', /Dernier démarrage de l’appareil : 25 déc\. 2029.*UTC/],
    ['frontière sept jours', '2029-12-25T00:00:00.000Z', 'reported-dot active', /moins de 7 jours/],
    ['au-delà de sept jours', '2029-12-24T23:59:59.999Z', 'reported-dot warning', /plus de 7 jours/],
    ['frontière trente jours', '2029-12-02T00:00:00.000Z', 'reported-dot warning', /plus de 7 jours/],
    ['au-delà de trente jours', '2029-12-01T23:59:59.999Z', 'reported-dot inactive', /plus de 30 jours/],
    ['futur', '2030-01-01T00:00:00.001Z', 'reported-dot neutral', /date indisponible/],
    ['invalide', 'invalide', 'reported-dot neutral', /date indisponible/],
    ['calendrier impossible', '2030-02-30T00:00:00.000Z', 'reported-dot neutral', /date indisponible/],
  ]

  for (const [name, bootedAt, className, text] of cases) {
    const ui = await openDevice({
      now,
      report: { ...recent, variables: { systemBootedAt: bootedAt } },
    })
    const row = ui.element('telemetry').children.at(-1)
    assert.equal(row.children[0].className, className, name)
    assert.match(row.children[1].textContent, text, name)
    assert.match(row.children[1].textContent, /Dernier état rapporté reçu par Centrale le/, name)
  }

  const stale = await openDevice({
    now,
    report: { ...recent, receivedAt: '2029-12-31T23:57:59.999Z', variables: { systemBootedAt: '2029-12-01T00:00:00.000Z' } },
  })
  const row = stale.element('telemetry').children.at(-1)
  assert.equal(row.children[0].className, 'reported-dot neutral')
  assert.match(row.children[1].textContent, /rapport périmé/)
})

test('annule le timer précédent et ignore la réponse tardive du premier appareil', async () => {
  const deferred = new Map()
  const ui = await openDevice({ report: recent, deferredReport: deferred })
  let resolveFirst
  deferred.set('/api/devices/first/report', { promise: new Promise((resolve) => { resolveFirst = resolve }) })
  const runningRefresh = ui.timers[0].callback()
  await drain()
  ui.responses.set('/api/devices/second/report', { report: { ...recent, services: { companion: 'active', servercom: 'active' } } })
  await ui.element('devices').children[1].trigger('click'); await drain()
  resolveFirst({ status: 200, ok: true, json: async () => ({ report: { ...recent, services: { companion: 'inactive' } } }) })
  await runningRefresh; await drain()
  assert.equal(ui.timers.filter((timer) => !timer.cleared).length, 1)
  assert.match(textOf(ui.element('telemetry')), /État rapporté Companion : Actif/, 'le rapport du second appareil reste rendu')
  assert.doesNotMatch(textOf(ui.element('telemetry')), /État rapporté Companion : Inactif/, 'la réponse tardive du premier appareil ne remplace pas le second')
})
