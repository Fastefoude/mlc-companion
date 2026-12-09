import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createHealthServer } from '../src/http-server.mjs'

async function withServer(server, work) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    await work(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

test('la connexion opérateur crée une session HttpOnly et journalise le succès sans mot de passe', async () => {
  const audits = []
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async ({ login, password }) => login === 'operator' && password === 'mot-de-passe-local-solide' },
    sessionStore: { create: () => 'jeton-session', validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => '11111111-1111-4111-8111-111111111111',
  })

  await withServer(server, async (baseUrl) => {
    const login = await fetch(`${baseUrl}/api/operator/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'operator', password: 'mot-de-passe-local-solide' }),
    })

    assert.equal(login.status, 201)
    assert.deepEqual(await login.json(), { login: 'operator', role: 'administrator' })
    assert.match(login.headers.get('set-cookie'), /HttpOnly/)
    assert.match(login.headers.get('set-cookie'), /SameSite=Strict/)
    assert.doesNotMatch(JSON.stringify(audits), /mot-de-passe-local-solide/)
    assert.deepEqual(audits, [{
      id: '11111111-1111-4111-8111-111111111111', actorType: 'operator', actorId: 'operator',
      action: 'operator.login.succeeded', objectType: 'operator-session', objectId: 'operator',
      correlationId: null, result: 'success', metadataRedacted: { role: 'administrator' },
    }])
  })
})

test('une connexion opérateur refusée répond 401 et journalise un échec expurgé', async () => {
  const audits = []
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async () => false },
    sessionStore: { create: () => { throw new Error('ne doit pas créer de session') } },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => '22222222-2222-4222-8222-222222222222',
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/operator/session`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'operator', password: 'mauvais-mot-de-passe' }),
    })

    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: 'identifiants_invalides' })
    assert.deepEqual(audits, [{
      id: '22222222-2222-4222-8222-222222222222', actorType: 'operator', actorId: 'operator',
      action: 'operator.login.failed', objectType: 'operator-session', objectId: 'operator',
      correlationId: null, result: 'denied', metadataRedacted: {},
    }])
  })
})

test('la session opérateur est lue et supprimée avec un cookie valide', async () => {
  const revoked = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: {
      validate: (token) => token === 'jeton-session'
        ? { valid: true, login: 'operator', role: 'administrator' }
        : { valid: false, reason: 'unknown' },
      revoke: (token) => { revoked.push(token); return true },
    },
    auditLog: { append: async () => {} },
    createId: () => '33333333-3333-4333-8333-333333333333',
  })

  await withServer(server, async (baseUrl) => {
    const session = await fetch(`${baseUrl}/api/operator/session`, { headers: { Cookie: 'mlc_operator_session=jeton-session' } })
    assert.equal(session.status, 200)
    assert.deepEqual(await session.json(), { login: 'operator', role: 'administrator' })

    const logout = await fetch(`${baseUrl}/api/operator/session`, { method: 'DELETE', headers: { Cookie: 'mlc_operator_session=jeton-session' } })
    assert.equal(logout.status, 204)
    assert.deepEqual(revoked, ['jeton-session'])
    assert.match(logout.headers.get('set-cookie'), /Max-Age=0/)
  })
})

test('un identifiant refusé hors format est expurgé du journal d’échec', async () => {
  const audits = []
  const server = createHealthServer({
    database: { ping: async () => true },
    credentialStore: { authenticate: async () => false },
    sessionStore: { create: () => { throw new Error('ne doit pas créer de session') } },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => '44444444-4444-4444-8444-444444444444',
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/operator/session`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login: 'x'.repeat(128), password: 'mauvais-mot-de-passe' }),
    })
    assert.equal(response.status, 401)
    assert.equal(audits[0].actorId, 'unknown')
    assert.equal(audits[0].objectId, 'unknown')
  })
})

test('un agent identifié par appareil et Bearer token franchit la frontière locale sans exposer son secret', async () => {
  const calls = []
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async (input) => {
        calls.push(input)
        return input.devicePublicId === 'mlc-agent-001' && input.token === 'a'.repeat(43)
          ? { id: '11111111-1111-4111-8111-111111111111', devicePublicId: input.devicePublicId }
          : null
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const refused = await fetch(`${baseUrl}/api/agent/v1/identity`, { method: 'GET' })
    assert.equal(refused.status, 401)

    const accepted = await fetch(`${baseUrl}/api/agent/v1/identity`, {
      headers: {
        Authorization: `Bearer ${'a'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-001',
      },
    })
    assert.equal(accepted.status, 200)
    assert.deepEqual(await accepted.json(), { devicePublicId: 'mlc-agent-001' })
    assert.deepEqual(calls, [{ devicePublicId: 'mlc-agent-001', token: 'a'.repeat(43) }])
  })
})

test('un agent sous lease active télécharge uniquement l artefact validé lié à son opération', async () => {
  const authorizations = []
  const openings = []
  const content = Buffer.from('artifact binary test\n', 'utf8')
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-artifact-001' }),
    },
    operationRepository: {
      authorizeArtifactDownload: async (input) => {
        authorizations.push(input)
        return {
          operationId: input.operationId,
          artifact: {
            id: '33333333-3333-4333-8333-333333333333', kind: 'companion-runtime', version: '4.0.0',
            sha256: 'a'.repeat(64), byteSize: content.byteLength, storageKey: 'a'.repeat(64),
          },
        }
      },
    },
    artifactStore: {
      openVerifiedReadStream: async (input) => {
        openings.push(input)
        return { byteSize: content.byteLength, stream: Readable.from([content]) }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/operations/22222222-2222-4222-8222-222222222222/artifact`, {
      headers: {
        Authorization: `Bearer ${'g'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-artifact-001',
      },
    })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/octet-stream')
    assert.equal(response.headers.get('content-length'), String(content.byteLength))
    assert.equal(response.headers.get('x-mlc-artifact-sha256'), 'a'.repeat(64))
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), content)
    assert.deepEqual(authorizations, [{
      operationId: '22222222-2222-4222-8222-222222222222',
      deviceId: '11111111-1111-4111-8111-111111111111',
      leaseOwner: 'device:11111111-1111-4111-8111-111111111111',
    }])
    assert.deepEqual(openings, [{ storageKey: 'a'.repeat(64), sha256: 'a'.repeat(64), byteSize: content.byteLength }])
  })
})

test('le poll agent réclame transactionnellement une tâche typée avant toute attente', async () => {
  const claims = []
  let waits = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-poll-001' }),
    },
    operationRepository: {
      claim: async (input) => {
        claims.push(input)
        return {
          id: '22222222-2222-4222-8222-222222222222',
          deviceId: input.deviceId,
          adapterKind: 'companion-runtime',
          action: 'install-release',
          artifactId: '33333333-3333-4333-8333-333333333333',
          leaseExpiresAt: '2030-01-01T00:00:30.000Z',
        }
      },
    },
    agentPollWaiter: { wait: async () => { waits += 1; return { aborted: false } } },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/poll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'b'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-poll-001',
      },
      body: JSON.stringify({ waitMs: 5 }),
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      operationId: '22222222-2222-4222-8222-222222222222',
      lease: { expiresAt: '2030-01-01T00:00:30.000Z' },
      adapter: 'companion-runtime',
      action: 'install-release',
    })
    assert.deepEqual(claims, [{
      deviceId: '11111111-1111-4111-8111-111111111111',
      leaseOwner: 'device:11111111-1111-4111-8111-111111111111',
      leaseDurationMilliseconds: 30_000,
    }])
    assert.equal(waits, 1)
  })
})

test('deux polls concurrents ne distribuent qu’une tâche et les polls sans tâche restent vides après attente', async () => {
  const waits = []
  let claimCount = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async (input) => input.devicePublicId === 'mlc-agent-poll-002'
        ? { id: '11111111-1111-4111-8111-111111111111', devicePublicId: input.devicePublicId }
        : null,
    },
    operationRepository: {
      claim: async () => {
        claimCount += 1
        if (claimCount === 1) {
          return {
            id: '22222222-2222-4222-8222-222222222222', adapterKind: 'companion-runtime',
            action: 'install-release', leaseExpiresAt: '2030-01-01T00:00:30.000Z',
          }
        }
        return null
      },
    },
    agentPollWaiter: {
      wait: async ({ waitMs }) => {
        waits.push(waitMs)
        return { waitMs, aborted: false }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const poll = () => fetch(`${baseUrl}/api/agent/v1/poll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'b'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-poll-002',
      },
      body: JSON.stringify({ waitMs: 5 }),
    })
    const [first, second] = await Promise.all([poll(), poll()])
    const statuses = [first.status, second.status].sort()

    assert.deepEqual(statuses, [200, 204])
    assert.equal(claimCount, 3)
    assert.deepEqual(waits, [5, 5])
  })
})

test('un poll agent refuse une attente hors borne sans attendre', async () => {
  let waits = 0
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: { authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-poll-002' }) },
    agentPollWaiter: { wait: async () => { waits += 1; return { aborted: false } } },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/poll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'c'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-poll-002',
      },
      body: JSON.stringify({ waitMs: 25_001 }),
    })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'requete_invalide' })
    assert.equal(waits, 0)
  })
})

test('le renouvellement de lease agent exige le propriétaire et retourne la nouvelle échéance', async () => {
  const renewals = []
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-renew-001' }),
    },
    operationRepository: {
      renewLease: async (input) => {
        renewals.push(input)
        return { id: input.operationId, leaseExpiresAt: '2030-01-01T00:01:00.000Z' }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/operations/22222222-2222-4222-8222-222222222222/lease`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'d'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-renew-001',
      },
      body: '{}',
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      operationId: '22222222-2222-4222-8222-222222222222',
      lease: { expiresAt: '2030-01-01T00:01:00.000Z' },
    })
    assert.deepEqual(renewals, [{
      operationId: '22222222-2222-4222-8222-222222222222',
      deviceId: '11111111-1111-4111-8111-111111111111',
      leaseOwner: 'device:11111111-1111-4111-8111-111111111111',
      leaseDurationMilliseconds: 30_000,
    }])
  })
})

test('le renouvellement de lease expirée est refusé sans révéler l opération', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-renew-002' }),
    },
    operationRepository: { renewLease: async () => null },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/operations/22222222-2222-4222-8222-222222222222/lease`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'e'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-renew-002',
      },
      body: '{}',
    })

    assert.equal(response.status, 409)
    assert.deepEqual(await response.json(), { error: 'lease_invalide_ou_expiree' })
  })
})

test('la remontée d’événement agent exige la lease active du bon appareil et persiste seulement un payload borné', async () => {
  const reports = []
  const server = createHealthServer({
    database: { ping: async () => true },
    deviceIdentityRepository: {
      authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-event-001' }),
    },
    operationRepository: {
      recordAgentEvent: async (input) => {
        reports.push(input)
        return { operationId: input.operationId, sequence: 3 }
      },
    },
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/agent/v1/operations/22222222-2222-4222-8222-222222222222/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'f'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-event-001',
      },
      body: JSON.stringify({
        phase: 'downloading', percent: 25, code: 'download.started',
        message: 'Téléchargement démarré', observedVersion: '4.0.0',
      }),
    })

    assert.equal(response.status, 202)
    assert.deepEqual(await response.json(), {
      operationId: '22222222-2222-4222-8222-222222222222', sequence: 3,
    })
    assert.deepEqual(reports, [{
      operationId: '22222222-2222-4222-8222-222222222222',
      deviceId: '11111111-1111-4111-8111-111111111111',
      leaseOwner: 'device:11111111-1111-4111-8111-111111111111',
      phase: 'downloading', percent: 25, code: 'download.started',
      message: 'Téléchargement démarré', observedVersion: '4.0.0',
    }])
  })
})

test('un administrateur connecté crée une opération avec clé d’idempotence et audit structuré', async () => {
  const created = []
  const audits = []
  const ids = ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777']
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    operationRepository: {
      create: async (input) => {
        created.push(input)
        return { ...input, state: 'queued', leaseOwner: null, leaseExpiresAt: null, attempt: 0 }
      },
    },
    auditLog: { append: async (entry) => audits.push(entry) },
    createId: () => ids.shift(),
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/operations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'mlc_operator_session=jeton-session',
        'Idempotency-Key': 'operation-http-test-001',
      },
      body: JSON.stringify({
        deviceId: '22222222-2222-4222-8222-222222222222',
        adapterKind: 'companion-runtime',
        action: 'install-release',
        artifactId: null,
      }),
    })

    assert.equal(response.status, 201)
    assert.equal(created.length, 1)
    assert.deepEqual(created[0], {
      id: '66666666-6666-4666-8666-666666666666',
      deviceId: '22222222-2222-4222-8222-222222222222',
      adapterKind: 'companion-runtime', action: 'install-release', artifactId: null,
      idempotencyKey: 'operation-http-test-001', requestedBy: 'operator',
    })
    assert.equal(audits[0].action, 'operation.create')
    assert.equal(audits[0].objectId, '66666666-6666-4666-8666-666666666666')
    assert.deepEqual(await response.json(), { ...created[0], state: 'queued', leaseOwner: null, leaseExpiresAt: null, attempt: 0 })
  })
})

test('la création nouvelle réveille activement le long-poll du seul appareil ciblé', async () => {
  const queued = new Map()
  const waiters = new Map()
  let waitStarted
  const started = new Promise((resolve) => { waitStarted = resolve })
  const wakeCalls = []
  const waiter = {
    maximumWaitMs: 25_000,
    wait: ({ deviceId, waitMs }) => new Promise((resolve) => {
      waiters.set(deviceId, () => resolve({ waitMs, aborted: false, woken: true }))
      waitStarted()
    }),
    wake: (deviceId) => {
      wakeCalls.push(deviceId)
      const resolve = waiters.get(deviceId)
      if (!resolve) return 0
      waiters.delete(deviceId)
      resolve()
      return 1
    },
  }
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    deviceIdentityRepository: {
      authenticate: async () => ({ id: '11111111-1111-4111-8111-111111111111', devicePublicId: 'mlc-agent-wake-001' }),
    },
    agentPollWaiter: waiter,
    operationRepository: {
      expireLeases: async () => [],
      claim: async ({ deviceId }) => queued.get(deviceId) ?? null,
      create: async (input) => {
        const operation = {
          ...input, state: 'queued', leaseOwner: null, leaseExpiresAt: null, attempt: 0, wasCreated: true,
        }
        queued.set(input.deviceId, {
          id: input.id, deviceId: input.deviceId, adapterKind: input.adapterKind, action: input.action,
          leaseExpiresAt: '2030-01-01T00:00:30.000Z',
        })
        return operation
      },
    },
    auditLog: { append: async () => {} },
    createId: (() => {
      const ids = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333']
      return () => ids.shift()
    })(),
  })

  await withServer(server, async (baseUrl) => {
    const poll = fetch(`${baseUrl}/api/agent/v1/poll`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${'f'.repeat(43)}`,
        'X-MLC-Device-Id': 'mlc-agent-wake-001',
      },
      body: JSON.stringify({ waitMs: 25_000 }),
    })
    await started

    const creation = await fetch(`${baseUrl}/api/operations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'mlc_operator_session=jeton-session',
        'Idempotency-Key': 'operation-http-wake-001',
      },
      body: JSON.stringify({
        deviceId: '11111111-1111-4111-8111-111111111111',
        adapterKind: 'companion-runtime', action: 'install-release', artifactId: null,
      }),
    })
    assert.equal(creation.status, 201)
    assert.equal('wasCreated' in await creation.json(), false)

    const task = await poll
    assert.equal(task.status, 200)
    assert.equal((await task.json()).operationId, '22222222-2222-4222-8222-222222222222')
    assert.deepEqual(wakeCalls, ['11111111-1111-4111-8111-111111111111'])
  })
})

test('un administrateur reprend explicitement une opération expirée après preuve bornée', async () => {
  const resumes = []
  const audits = []
  const wakes = []
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    operationRepository: {
      resumeExpired: async (input) => {
        resumes.push(input)
        return {
          id: input.id, deviceId: '11111111-1111-4111-8111-111111111111', adapterKind: 'companion-runtime',
          action: 'install-release', artifactId: null, idempotencyKey: input.idempotencyKey,
          state: 'queued', leaseOwner: null, leaseExpiresAt: null, attempt: 0,
          requestedBy: input.requestedBy, resumedFromOperationId: input.sourceOperationId, wasCreated: true,
        }
      },
    },
    auditLog: { append: async (entry) => audits.push(entry) },
    agentPollWaiter: { wake: (deviceId) => { wakes.push(deviceId); return 1 } },
    createId: (() => {
      const ids = ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd']
      return () => ids.shift()
    })(),
  })

  await withServer(server, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/operations/22222222-2222-4222-8222-222222222222/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Cookie: 'mlc_operator_session=jeton-session',
        'Idempotency-Key': 'resume-http-test-001',
      },
      body: JSON.stringify({
        decision: 'confirmed-safe-to-retry',
        evidence: {
          source: 'operator-inspection', observedAt: '2030-01-01T00:02:00.000Z',
          summary: 'Le Pi ne signale aucune installation active.',
        },
      }),
    })

    assert.equal(response.status, 201)
    assert.deepEqual(resumes, [{
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', sourceOperationId: '22222222-2222-4222-8222-222222222222',
      idempotencyKey: 'resume-http-test-001', requestedBy: 'operator', decision: 'confirmed-safe-to-retry',
      evidence: {
        source: 'operator-inspection', observedAt: '2030-01-01T00:02:00.000Z',
        summary: 'Le Pi ne signale aucune installation active.',
      },
    }])
    assert.equal(audits[0].action, 'operation.resume')
    assert.deepEqual(audits[0].metadataRedacted, {
      resumedOperationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', decision: 'confirmed-safe-to-retry', evidenceSource: 'operator-inspection',
    })
    assert.deepEqual(wakes, ['11111111-1111-4111-8111-111111111111'])
    const body = await response.json()
    assert.equal(body.resumedFromOperationId, '22222222-2222-4222-8222-222222222222')
    assert.equal('wasCreated' in body, false)
  })
})

test('la reprise refuse une décision automatique ou une source non expirée', async () => {
  const server = createHealthServer({
    database: { ping: async () => true },
    sessionStore: { validate: () => ({ valid: true, login: 'operator', role: 'administrator' }) },
    operationRepository: { resumeExpired: async () => null },
    auditLog: { append: async () => { throw new Error('ne doit pas auditer') } },
  })

  await withServer(server, async (baseUrl) => {
    const invalid = await fetch(`${baseUrl}/api/operations/22222222-2222-4222-8222-222222222222/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=jeton-session', 'Idempotency-Key': 'resume-http-test-002' },
      body: JSON.stringify({ decision: 'automatique', evidence: {} }),
    })
    assert.equal(invalid.status, 400)
    assert.deepEqual(await invalid.json(), { error: 'requete_invalide' })

    const impossible = await fetch(`${baseUrl}/api/operations/22222222-2222-4222-8222-222222222222/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'mlc_operator_session=jeton-session', 'Idempotency-Key': 'resume-http-test-003' },
      body: JSON.stringify({
        decision: 'confirmed-safe-to-retry',
        evidence: { source: 'operator-inspection', observedAt: '2030-01-01T00:02:00.000Z', summary: 'Contrôle explicite.' },
      }),
    })
    assert.equal(impossible.status, 409)
    assert.deepEqual(await impossible.json(), { error: 'reprise_impossible' })
  })
})
