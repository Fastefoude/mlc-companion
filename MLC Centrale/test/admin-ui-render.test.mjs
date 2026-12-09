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
    this.className = ''
    this.textContent = ''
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
  const handled = serveAdminAsset({ url: path }, {
    writeHead() {},
    end(value) { body = value },
  })
  assert.equal(handled, true)
  return body
}

async function drain() {
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
}

test('le JavaScript servi rend les champs d’une opération sans HTML et indique un artefact absent', async () => {
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  const operation = {
    id: 'op-42<script>',
    adapterKind: 'servercom',
    action: 'install-release',
    artifactId: null,
    state: 'queued',
    attempt: 2,
  }
  const responses = new Map([
    ['/api/devices', { items: [{ id: 'device-1', displayName: 'Centrale' }] }],
    ['/api/devices/device-1', { id: 'device-1', archivedAt: null }],
    ['/api/operations?deviceId=device-1', { items: [operation] }],
    ['/api/devices/device-1/enrollment-invitations', { items: [] }],
    ['/api/devices/device-1/report', { report: { collectedAt: '2030-01-15T12:00:00.000Z', receivedAt: '2030-01-15T12:00:01.000Z', host: '<server>', services: { companion: 'active' }, health: { cpuPercent: 0, memoryPercent: 0, temperatureC: null, diskPercent: 0, overallState: 'ok' } } }],
  ])
  const fetches = []
  const context = {
    document: {
      getElementById: element,
      createElement: () => new Element(),
    },
    crypto: { randomUUID: () => 'request-id' },
    fetch: async (path) => {
      fetches.push(path)
      return { status: 200, ok: true, json: async () => responses.get(path) }
    },
    confirm: () => false,
    URL,
  }

  new Script(servedAsset('/admin/app.js')).runInNewContext(context)
  await element('refresh').trigger('click')
  await drain()
  await element('devices').children[0].trigger('click')
  await drain()

  assert.deepEqual(fetches.filter((path) => path.startsWith('/api/operations')),
    ['/api/operations?deviceId=device-1'])
  assert.equal(fetches.filter((path) => path.startsWith('/api/operations') && path !== '/api/operations?deviceId=device-1').length, 0,
    'le détail ne doit pas émettre de requête supplémentaire vers les opérations')
  assert.equal(element('operations').children.length, 1)
  assert.equal(element('operations').children[0].textContent,
    'ID: op-42<script> · Adaptateur: servercom · Action: install-release · Artefact: aucun · État: queued · Tentative: 2')
  assert.equal(element('operations').children[0].children.length, 0,
    'le rendu doit rester textContent et ne pas créer de HTML depuis les données')
  assert.doesNotMatch(element('telemetry').textContent, /CPU rapporté|Mémoire rapportée|Température rapportée|Disque rapporté|Santé rapportée/)
  assert.match(element('telemetry').textContent, /Hôte : <server>/)
  assert.equal(element('telemetry').children.length, 4, 'les quatre voyants sont ajoutés sans HTML de données')
  assert.match(element('telemetry').children[0].children[1].textContent, /État rapporté Companion : Hors ligne — sans nouvelles\. Dernier état rapporté : Actif/)
})

test('le JavaScript servi rend une liste d’opérations vide lisible', async () => {
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  const responses = new Map([
    ['/api/devices', { items: [{ id: 'device-empty', displayName: 'Centrale' }] }],
    ['/api/devices/device-empty', { id: 'device-empty', archivedAt: null }],
    ['/api/operations?deviceId=device-empty', { items: [] }],
    ['/api/devices/device-empty/enrollment-invitations', { items: [] }],
  ])
  new Script(servedAsset('/admin/app.js')).runInNewContext({
    document: { getElementById: element, createElement: () => new Element() },
    crypto: { randomUUID: () => 'request-id' },
    fetch: async (path) => ({ status: 200, ok: true, json: async () => responses.get(path) }),
    confirm: () => false,
    URL,
  })
  await element('refresh').trigger('click')
  await drain()
  await element('devices').children[0].trigger('click')
  await drain()

  assert.equal(element('operations').children.length, 1)
  assert.equal(element('operations').children[0].textContent, 'Aucune opération pour cet appareil.')
})

async function renderTelemetry(report, { lastSeenAt = null } = {}) {
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  const responses = new Map([
    ['/api/devices', { items: [{ id: 'device-report', displayName: 'Centrale' }] }],
    ['/api/devices/device-report', { id: 'device-report', archivedAt: null, lastSeenAt }],
    ['/api/operations?deviceId=device-report', { items: [] }],
    ['/api/devices/device-report/enrollment-invitations', { items: [] }],
    ['/api/devices/device-report/report', { report }],
  ])
  new Script(servedAsset('/admin/app.js')).runInNewContext({
    document: { getElementById: element, createElement: () => new Element() },
    crypto: { randomUUID: () => 'request-id' },
    fetch: async (path) => ({ status: 200, ok: true, json: async () => responses.get(path) }),
    confirm: () => false,
    URL,
  })
  await element('refresh').trigger('click')
  await drain()
  await element('devices').children[0].trigger('click')
  await drain()
  return element('telemetry')
}

function textOf(element) {
  return [element.textContent, ...element.children.map(textOf)].join(' ')
}

function nativeReportedDate(value) {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const formatter = new Intl.DateTimeFormat('fr-FR', {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    timeZone, timeZoneName: 'short',
  })
  const zone = formatter.formatToParts(new Date(value)).find((part) => part.type === 'timeZoneName')?.value
  assert.ok(timeZone, 'le fuseau local résolu est explicite')
  assert.ok(zone, 'la date native contient le nom du fuseau')
  return formatter.format(new Date(value))
}

test('la télémétrie rend les services comme des observations rapportées datées', async () => {
  const collectedAtValue = new Date(Date.now() - 2_000).toISOString()
  const receivedAtValue = new Date(Date.now() - 1_000).toISOString()
  const telemetry = await renderTelemetry({
    collectedAt: collectedAtValue,
    receivedAt: receivedAtValue,
    host: '<agent>',
    services: { companion: 'active', servercom: 'inactive' },
    health: { cpuPercent: 0, memoryPercent: 0, temperatureC: 0, diskPercent: 0, overallState: 'ok' },
  })

  const rendered = textOf(telemetry)
  const receivedAt = nativeReportedDate(receivedAtValue)
  const collectedAt = nativeReportedDate(collectedAtValue)
  assert.ok(rendered.includes('Dernier état rapporté reçu par Centrale le ' + receivedAt), 'le rendu UI ne lève pas d’exception et inclut une date native avec fuseau')
  assert.ok(rendered.includes('Collecté : ' + collectedAt))
  assert.match(rendered, /État rapporté Companion : Actif/)
  assert.match(rendered, /État rapporté ServerCOM : Inactif/)
  assert.match(rendered, /Couleur : dernier état rapporté, pas l’état actuel/)
  assert.equal(telemetry.children.length, 4, 'les voyants restent du texte accessible, sans HTML de données')
  assert.equal(telemetry.children[0].children[0].className, 'reported-dot active', 'active est vert avec un libellé lisible')
  assert.equal(telemetry.children[1].children[0].className, 'reported-dot inactive', 'inactive est rouge avec un libellé lisible')
  const styles = servedAsset('/admin/style.css')
  assert.match(styles, /\.reported-dot\.active\{background:var\(--green\)/, 'active est vert dans la feuille servie')
  assert.match(styles, /\.reported-dot\.inactive\{background:#ff6b79/, 'inactive est rouge dans la feuille servie')
  assert.match(styles, /\.reported-dot\.neutral\{background:#7e8b9e/, 'unknown et absent sont gris dans la feuille servie')
  assert.equal(telemetry.children[2].children[0].className, 'reported-dot active', 'une réception Centrale récente est positive')
  assert.match(telemetry.children[2].children[1].textContent, /Communication : En ligne — rapport reçu par Centrale/)
})

test('la télémétrie qualifie les données absentes, unknown et les dates illisibles comme indisponibles', async () => {
  const withoutReport = await renderTelemetry(null)
  assert.match(withoutReport.textContent, /Aucun rapport d’agent disponible/)
  assert.match(withoutReport.textContent, /État réel des processus et santé actuelle : indisponibles/)

  const incomplete = await renderTelemetry({
    collectedAt: 'date invalide',
    receivedAt: null,
    host: '<script>agent</script>',
    services: { companion: 'unknown' },
    health: {},
  })
  const rendered = textOf(incomplete)
  assert.match(rendered, /Collecté : indisponible/)
  assert.match(rendered, /Reçu : indisponible/)
  assert.match(rendered, /État rapporté Companion : Hors ligne — sans nouvelles\. Dernier état rapporté : indisponible/)
  assert.match(rendered, /État rapporté ServerCOM : Hors ligne — sans nouvelles\. Dernier état rapporté : indisponible/)
  assert.match(rendered, /Hôte : <script>agent<\/script>/)
  assert.equal(incomplete.children.length, 4, 'une valeur injectée ne devient pas du HTML')
  assert.equal(incomplete.children[0].children[0].className, 'reported-dot neutral', 'unknown est gris')
  assert.equal(incomplete.children[1].children[0].className, 'reported-dot neutral', 'un service absent est gris')
})

test('la télémétrie rend les dates PostgreSQL Date comme les ISO et masque les métriques détaillées', async () => {
  const telemetry = await renderTelemetry({
    collectedAt: new Date('2030-01-15T12:00:00.000Z'),
    receivedAt: new Date('2030-01-15T12:00:01.000Z'),
    host: 'servercom-a',
    services: { companion: 'active', servercom: 'inactive' },
    health: { cpuPercent: 17, memoryPercent: 23, temperatureC: 42, diskPercent: 31 },
  }, { lastSeenAt: new Date('2030-01-15T12:00:01.000Z') })

  const rendered = textOf(telemetry)
  const collectedAt = nativeReportedDate('2030-01-15T12:00:00.000Z')
  const receivedAt = nativeReportedDate('2030-01-15T12:00:01.000Z')
  assert.ok(rendered.includes('Collecté : ' + collectedAt))
  assert.ok(rendered.includes('Reçu : ' + receivedAt))
  assert.ok(rendered.includes('Dernière activité agent : ' + receivedAt))
  assert.doesNotMatch(rendered, /CPU rapporté|Mémoire rapportée|Température rapportée|Disque rapporté|Santé rapportée/)
})

test('la liste rend le voyant de communication, expire sans sélection et redevient récente après lecture Centrale', async () => {
  const elements = new Map()
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, new Element())
    return elements.get(id)
  }
  let now = Date.parse('2030-01-01T00:00:00.000Z')
  const timers = []
  let devices = [
    { id: 'fresh', displayName: 'Récent', enrollmentState: 'pending', lastSeenAt: '2029-12-31T23:59:59.000Z' },
    { id: 'stale', displayName: 'Ancien', enrollmentState: 'enrolled', lastSeenAt: '2029-12-31T23:57:59.999Z' },
    { id: 'unknown', displayName: 'Inconnu', enrollmentState: 'pending', lastSeenAt: null },
    { id: 'future', displayName: 'Futur', enrollmentState: 'pending', lastSeenAt: '2030-01-01T00:00:01.000Z' },
  ]
  const fetches = []
  let readFails = false
  new Script(servedAsset('/admin/app.js')).runInNewContext({
    document: { getElementById: element, createElement: () => new Element() },
    crypto: { randomUUID: () => 'request-id' }, confirm: () => false, URL,
    Date: class extends Date { static now() { return now } },
    setInterval(callback, delay) { const timer = { callback, delay, cleared: false }; timers.push(timer); return timer },
    clearInterval(timer) { timer.cleared = true },
    fetch: async (path) => {
      fetches.push(path)
      if (readFails) throw new Error('Centrale indisponible')
      if (path === '/api/devices') return { status: 200, ok: true, json: async () => ({ items: devices }) }
      throw new Error('aucune lecture de détail autorisée sans sélection')
    },
  })

  await element('refresh').trigger('click')
  await drain()
  const rows = element('devices').children
  assert.equal(rows.length, 4)
  assert.match(textOf(rows[0]), /Communication : En ligne — rapport reçu par Centrale/)
  assert.equal(rows[0].children[3].children[0].className, 'reported-dot active')
  assert.match(textOf(rows[1]), /Communication : Hors ligne — sans nouvelles/)
  assert.equal(rows[1].children[3].children[0].className, 'reported-dot neutral')
  assert.match(textOf(rows[2]), /Communication : état indisponible/)
  assert.equal(rows[2].children[3].children[0].className, 'reported-dot neutral')
  assert.match(textOf(rows[3]), /Communication : état indisponible/)
  assert.equal(rows[3].children[3].children[0].className, 'reported-dot neutral')
  assert.deepEqual(rows.map((row) => textOf(row).includes('pending') || textOf(row).includes('enrolled')), [true, true, true, true], 'enrollmentState reste affiché séparément')
  assert.equal(timers.length, 1, 'une seule minuterie de liste est active sans sélection')
  assert.equal(timers[0].delay, 30_000)
  assert.equal(fetches.filter((path) => path.includes('/report')).length, 0, 'la liste ne lit aucun rapport par appareil')

  readFails = true
  await element('refresh').trigger('click')
  await drain()
  assert.match(element('status').textContent, /Impossible de joindre le Central/, 'une erreur de lecture Centrale est distinguée et conserve le dernier rendu')
  assert.match(textOf(element('devices').children[0]), /Communication : En ligne — rapport reçu par Centrale/)
  readFails = false

  now += 120_000
  await timers[0].callback()
  assert.match(textOf(element('devices').children[0]), /Communication : Hors ligne — sans nouvelles/)

  devices = [{ ...devices[0], lastSeenAt: new Date(now - 1_000).toISOString() }]
  await element('refresh').trigger('click')
  await drain()
  assert.match(textOf(element('devices').children[0]), /Communication : En ligne — rapport reçu par Centrale/)
  assert.equal(timers.filter((timer) => !timer.cleared).length, 1, 'un rafraîchissement ne duplique pas la minuterie')
})
