import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createAdapterRegistry } from '../src/adapter-registry.mjs'
import { createAgentLoop } from '../src/agent-loop.mjs'
import { createAgentPollClient } from '../src/poll-client.mjs'
import { createRebootExecutor } from '../src/reboot-executor.mjs'
import { createRebootPrivilegedClient } from '../src/reboot-privileged-client.mjs'
import { createServerComTelemetryClient } from '../src/telemetry-client.mjs'

const OPERATION_ID = '11111111-1111-4111-8111-111111111111'
const INTENT_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = '33333333-3333-4333-8333-333333333333'
const BOOT_BEFORE = '3f1d2c4b-5a69-4e8f-9b7c-1d2e3f4a5b6c'
const EXPIRES_AT = '2030-01-15T12:00:00.000Z'
const DIGEST = 'c'.repeat(64)
const NOW = new Date('2030-01-15T11:55:00.000Z')
const CONFIGURATION = Object.freeze({ central: { baseUrl: 'https://mlc-central.invalid' }, rebootEnabled: true })
const IDENTITY = Object.freeze({
  privateKeyPem: '-----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----\n',
  clientCertificatePem: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n',
  caCertificatePem: '-----BEGIN CERTIFICATE-----\nMIIC\n-----END CERTIFICATE-----\n',
})
const LOCAL_TELEMETRY = Object.freeze({
  formatVersion: 1,
  collectedAt: NOW.toISOString(),
  host: 'mlc-agent.invalid',
  services: {},
  health: {},
  variables: {},
  errors: [],
})

function task({ expiresAt = EXPIRES_AT, operationId = OPERATION_ID, deviceId = DEVICE_ID } = {}) {
  return {
    operationId,
    adapter: 'companion-runtime',
    action: 'reboot',
    lease: { expiresAt: '2030-01-15T12:00:00.000Z' },
    reboot: {
      intentId: INTENT_ID,
      deviceId,
      executionNonce: 'nonce-execution-0001',
      expiresAt,
      targetDigest: DIGEST,
    },
  }
}

/**
 * Source d'identité de boot double : la même que celle lue par le helper
 * (`/proc/sys/kernel/random/boot_id`). `reboot()` simule un cycle de mise sous
 * tension ; la valeur suivante est tirée à la source, jamais recopiée d'une
 * constante du test.
 */
function bootSourceDouble({ initial = BOOT_BEFORE } = {}) {
  let current = initial
  return {
    read() { return current },
    reboot() { current = randomUUID(); return current },
    current() { return current },
  }
}

/**
 * Double de Centrale : sélection de cible (appareil enrôlé non archivé),
 * confirmation opérateur, poll mTLS, rapport de dispatch et preuve de boot.
 */
function centralDouble({ selected = true, confirmed = true, rebootTask = task() } = {}) {
  const reports = []
  const unknown = []
  const evidence = []
  return {
    select() { return selected ? { deviceId: DEVICE_ID, bootId: BOOT_BEFORE } : null },
    confirm() { return confirmed },
    async reportRebootDispatched({ operationId }) {
      reports.push(operationId)
      return { operationId, state: 'dispatched' }
    },
    async reportRebootUnknown({ operationId }) {
      unknown.push(operationId)
      return { operationId, state: 'execution-unknown' }
    },
    acceptTelemetryBootReport({ deviceId, bootId, bootedAt }) {
      evidence.push({ deviceId, bootId, bootedAt })
      return { deviceId, operationId: reports.at(-1) ?? null, bootId }
    },
    evidence,
    reports,
    unknown,
  }
}

/** Double de l'état durable de l'agent (opérations). */
function stateStoreDouble() {
  const records = new Map()
  return {
    async list() { return [...records.values()] },
    async load(operationId) { return records.get(operationId) ?? null },
    async save(record, { expectedState } = {}) {
      const current = records.get(record.operationId)
      if (expectedState !== undefined && (current?.state ?? null) !== expectedState) {
        throw Object.assign(new Error('transition refusée'), { code: 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE' })
      }
      records.set(record.operationId, record)
      return record
    },
    snapshot() { return [...records.values()] },
  }
}

/**
 * Double du port privilégié (helper root) : il lit l'identité de boot à la
 * source AVANT d'écrire l'ordre atomique, puis provoque le redémarrage simulé
 * de cette même source. Aucun exec, aucun systemctl.
 */
function privilegedPortDouble({ bootSource, preexistingOrder = false } = {}) {
  const orders = []
  const calls = []
  const exec = async (file, args, options) => {
    calls.push({ file, args, options })
    const flag = (name) => args[args.indexOf(name) + 1]
    const operationId = flag('--operation-id')
    if (preexistingOrder || orders.some((order) => order.operationId === operationId)) {
      throw Object.assign(new Error('ordre existant'), { code: 'EEXIST' })
    }
    const bootIdBefore = bootSource.read()
    orders.push({
      operationId,
      intentId: flag('--intent-id'),
      deviceId: flag('--device-id'),
      targetDigest: flag('--target-digest'),
      expiresAt: flag('--expires-at'),
      bootIdBefore,
    })
    // Le helper exécute `systemctl reboot` : la machine repart, donc la
    // source d'identité de boot change de valeur.
    bootSource.reboot()
    return {
      stdout: `${JSON.stringify({
        status: 'ok',
        operationId,
        bootIdBefore,
        checkedAt: NOW.toISOString(),
      })}\n`,
      stderr: '',
    }
  }
  return { exec, orders, calls }
}

/** Double du POST de télémétrie : rapport / évidence-sink de Centrale. */
function telemetrySinkDouble({ central }) {
  const posts = []
  const request = (options, callback) => {
    const chunks = []
    const clientRequest = {
      write(chunk) { chunks.push(Buffer.from(chunk)) },
      end() {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        posts.push(body)
        central.acceptTelemetryBootReport({
          deviceId: DEVICE_ID,
          bootId: body.variables.bootId,
          bootedAt: body.collectedAt,
        })
        const response = {
          statusCode: 202,
          headers: { 'content-type': 'application/json' },
          on() { return response },
          once(event, handler) { if (event === 'end') setImmediate(handler); return response },
          destroy() {},
        }
        callback(response)
      },
      once() { return clientRequest },
      destroy() {},
    }
    return clientRequest
  }
  return { request, posts }
}

/**
 * Double du poll mTLS (transport réel `createAgentPollClient`) : la première
 * relève délivre l'enveloppe reboot réclamée, les suivantes répondent 204.
 */
function pollTransportDouble({ task, deliver = true }) {
  const calls = []
  const request = (options, onResponse) => {
    calls.push(options)
    const first = deliver && calls.length === 1
    const response = {
      statusCode: first ? 200 : 204,
      headers: first ? { 'content-type': 'application/json' } : {},
      on(event, handler) {
        if (event === 'data' && first) handler(Buffer.from(JSON.stringify(task)))
        return response
      },
      once(event, handler) { if (event === 'end') setImmediate(handler); return response },
    }
    setImmediate(() => onResponse(response))
    return { once() { return this }, end() {}, destroy() {} }
  }
  return { request, calls }
}

/** Double de l'agent de collecte local (127.0.0.1:3110). */
function localTelemetryRequest() {
  return (options, callback) => {
    const body = Buffer.from(JSON.stringify(LOCAL_TELEMETRY), 'utf8')
    const response = {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      on(event, handler) {
        if (event === 'data') handler(body)
        if (event === 'end') setImmediate(handler)
        return response
      },
      once(event, handler) {
        if (event === 'end') setImmediate(handler)
        return response
      },
    }
    setImmediate(() => callback(response))
    return { end() {}, once() { return this }, destroy() {} }
  }
}

function compose({
  rebootEnabled = true,
  prerequisites = { clockAttested: true, nonceRegistryDurable: true, postBootEvidenceValidated: true },
  central = centralDouble(),
  bootSource = bootSourceDouble(),
  preexistingOrder = false,
  deliverTask = true,
  rebootTask = task(),
  registry = null,
} = {}) {
  const stateStore = stateStoreDouble()
  const configuration = Object.freeze({
    central: CONFIGURATION.central,
    rebootEnabled: rebootEnabled === true,
  })
  const port = privilegedPortDouble({ bootSource, preexistingOrder })
  const transport = pollTransportDouble({ task: rebootTask, deliver: deliverTask })
  const pollClient = createAgentPollClient({
    loadIdentity: () => IDENTITY,
    request: transport.request,
  })
  const privilegedClient = createRebootPrivilegedClient({
    enabled: rebootEnabled,
    runtimePrerequisites: prerequisites,
    run: createRebootExecutor({ exec: port.exec }).run,
    now: () => NOW,
  })
  const loop = createAgentLoop({
    configuration,
    pollClient,
    ...(registry === null ? {} : { registry }),
    localDeviceId: DEVICE_ID,
    stateStore,
    operationClient: {
      async renewLease() { throw new Error('aucun renouvellement attendu sur la voie reboot') },
      async reportEvent() { throw new Error('aucun événement générique attendu sur la voie reboot') },
      reportRebootDispatched: (request) => central.reportRebootDispatched(request),
      reportRebootUnknown: (request) => central.reportRebootUnknown(request),
    },
    artifactClient: { async download() { throw new Error('aucun artefact attendu sur la voie reboot') } },
    privilegedClient,
    logger: { info() {} },
    now: () => NOW,
  })
  const sink = telemetrySinkDouble({ central })
  const telemetry = createServerComTelemetryClient({
    loadIdentity: () => IDENTITY,
    localRequest: localTelemetryRequest(),
    request: sink.request,
    bootIdentity: { async read() { return bootSource.read() } },
  })
  return { loop, central, port, stateStore, telemetry, sink, bootSource, pollClient, transport }
}

test('cycle complet composé sur doubles : sélection, confirmation, exécution privilégiée, observation post-boot, preuve, rapport final', async () => {
  const central = centralDouble()
  const bootSource = bootSourceDouble()

  // 1) Sélection de la cible enrôlée et confirmation opérateur explicite.
  assert.deepEqual(central.select(), { deviceId: DEVICE_ID, bootId: BOOT_BEFORE })
  assert.equal(central.confirm(), true)

  const { loop, port, stateStore, telemetry, sink, pollClient, transport } = compose({ central, bootSource })

  // Cycle de télémétrie précédent : le bootId d'avant est lu à la source.
  await telemetry.publish({ configuration: CONFIGURATION })
  assert.equal(sink.posts.length, 1)
  assert.equal(sink.posts[0].variables.bootId, BOOT_BEFORE)
  const bootIdBeforeObserved = bootSource.current()

  // 2) Premier cycle : poll, claim, exécution sur le port privilégié double.
  const first = await loop.runOnce()
  assert.deepEqual(first, { action: 'dispatched', operationId: OPERATION_ID })
  assert.deepEqual(stateStore.snapshot().map((record) => record.state), ['dispatched'])

  // Une seule exécution privilégiée, argv figé, sans shell, cible liée.
  assert.equal(port.calls.length, 1)
  assert.deepEqual(port.calls[0].args, [
    'reboot',
    '--operation-id', OPERATION_ID,
    '--intent-id', INTENT_ID,
    '--expires-at', EXPIRES_AT,
    '--device-id', DEVICE_ID,
    '--target-digest', DIGEST,
  ])
  assert.equal(port.calls[0].options.shell, false)
  assert.equal(port.calls[0].args.includes('--no-block'), false)

  // L'ordre atomique porte la cible liée et la preuve de boot lue à la source
  // juste avant l'ordre (valeur observée, pas une constante du test).
  assert.equal(port.orders.length, 1)
  assert.equal(port.orders[0].operationId, OPERATION_ID)
  assert.equal(port.orders[0].deviceId, DEVICE_ID)
  assert.equal(port.orders[0].targetDigest, DIGEST)
  assert.equal(port.orders[0].bootIdBefore, bootIdBeforeObserved)
  assert.equal(bootIdBeforeObserved, BOOT_BEFORE)

  // Rapport de dispatch à Centrale, aucune incertitude.
  assert.deepEqual(central.reports, [OPERATION_ID])
  assert.deepEqual(central.unknown, [])

  // 3) Observation post-boot depuis la source d'identité double : la valeur a
  // été tirée par le redémarrage simulé, le test ne la connaît qu'en la lisant.
  const bootIdAfter = bootSource.current()
  assert.notEqual(bootIdAfter, BOOT_BEFORE)

  // 4) Second cycle de poll après l'exécution : le transport réel interroge de
  // nouveau Centrale, qui ne redélivre plus l'intention (204). La preuve
  // bootId remonte alors par la télémétrie vers le double de rapport.
  assert.deepEqual(await pollClient.poll({ configuration: CONFIGURATION }), { task: null })
  assert.equal(transport.calls.length, 2)
  // La boucle, elle, reste tenue par l'état durable `dispatched` : aucune
  // seconde exécution privilégiée, le retour d'information ne rejoue jamais
  // root (limite connue : cet état n'est pas terminal, cf. commentaire de
  // transmission).
  assert.deepEqual(await loop.runOnce(), { action: 'blocked', reason: 'operation-state-active' })
  assert.equal(port.calls.length, 1)
  await telemetry.publish({ configuration: CONFIGURATION })
  assert.equal(sink.posts.length, 2)
  assert.equal(sink.posts[1].variables.bootId, bootIdAfter)
  assert.equal(central.evidence.length, 2)
  assert.deepEqual(central.evidence[1], {
    deviceId: DEVICE_ID,
    bootId: bootIdAfter,
    bootedAt: NOW.toISOString(),
  })

  // 5) Le rapport final porte les deux valeurs, distinctes.
  const report = Object.freeze({
    deviceId: central.evidence.at(-1).deviceId,
    operationId: central.reports[0],
    bootIdBefore: port.orders[0].bootIdBefore,
    bootIdAfter: central.evidence.at(-1).bootId,
  })
  assert.deepEqual(report, {
    deviceId: DEVICE_ID,
    operationId: OPERATION_ID,
    bootIdBefore: BOOT_BEFORE,
    bootIdAfter,
  })
  assert.notEqual(report.bootIdBefore, report.bootIdAfter)
})

test('refus 1 : reboot désactivé dans la configuration ne franchit jamais la frontière', async () => {
  const { loop, central, port, sink } = compose({ rebootEnabled: false })
  const registry = createAdapterRegistry({ rebootEnabled: false })
  assert.deepEqual(registry.supported(), [{ adapter: 'companion-runtime', actions: ['precheck'] }])

  const result = await loop.runOnce()
  assert.equal(result.action, 'rejected')
  assert.equal(result.reason, 'unsupported-adapter')
  assert.deepEqual(port.calls, [])
  assert.deepEqual(port.orders, [])
  assert.deepEqual(central.reports, [])
  assert.deepEqual(sink.posts, [])
})

test('refus 2 : prérequis non attestés (horloge) bloquent l exécution privilégiée', async () => {
  const { loop, central, port } = compose({
    prerequisites: { clockAttested: false, nonceRegistryDurable: true, postBootEvidenceValidated: true },
  })

  const result = await loop.runOnce()
  assert.equal(result.action, 'execution-unknown')
  assert.deepEqual(port.calls, [])
  assert.deepEqual(port.orders, [])
  assert.deepEqual(central.reports, [])
  assert.deepEqual(central.unknown, [])
})

test('refus 3 : intention expirée refusée par la validation d enveloppe avant tout état, ordre ou exécution', async () => {
  const expired = task({ expiresAt: '2030-01-15T11:54:59.000Z' })
  const central = centralDouble({ rebootTask: expired })
  const { loop, port, stateStore } = compose({ central, rebootTask: expired })

  const result = await loop.runOnce()
  assert.deepEqual(result, { action: 'rejected', reason: 'reboot-expired' })
  assert.deepEqual(stateStore.snapshot(), [])
  assert.deepEqual(port.calls, [])
  assert.deepEqual(port.orders, [])
  assert.deepEqual(central.reports, [])
})

test('refus 4 : ordre déjà écrit pour le même operationId (O_EXCL) refuse un second passage', async () => {
  const central = centralDouble()
  const { loop, port, stateStore } = compose({ central, preexistingOrder: true })

  const result = await loop.runOnce()
  assert.equal(result.action, 'execution-unknown')
  assert.deepEqual(port.orders, [])
  assert.deepEqual(central.reports, [])
  assert.equal(port.calls.length, 1)
  // Un refus survenu AVANT acceptation privilégiée laisse l'état durable
  // `awaiting-privileged-action` (aucun rapport d'incertitude n'est envoyé).
  assert.deepEqual(stateStore.snapshot().map((record) => record.state), ['awaiting-privileged-action'])
  assert.deepEqual(central.unknown, [])
})

test('le cycle nominal exige une sélection et une confirmation : sans confirmation, aucun poll exécutable', async () => {
  const central = centralDouble({ confirmed: false })
  const { loop, port } = compose({ central, deliverTask: false })

  const result = await loop.runOnce()
  assert.deepEqual(result, { action: 'idle' })
  assert.deepEqual(port.calls, [])
  assert.deepEqual(central.reports, [])
})
