import test from 'node:test'
import assert from 'node:assert/strict'
import { createAuditLogRepository } from '../src/audit-log-repository.mjs'

function createClientHarness() {
  const calls = []
  return {
    calls,
    createClient() {
      return {
        async connect() { calls.push(['connect']) },
        async query(sql, parameters) {
          calls.push(['query', sql, parameters])
          return { rows: [{
            id: parameters[0],
            actor_type: parameters[1],
            actor_id: parameters[2],
            action: parameters[3],
            object_type: parameters[4],
            object_id: parameters[5],
            correlation_id: parameters[6],
            result: parameters[7],
            metadata_redacted: parameters[8],
          }] }
        },
        async end() { calls.push(['end']) },
      }
    },
  }
}

test('le repository audit ajoute une entrée structurée et ferme la connexion', async () => {
  const harness = createClientHarness()
  const repository = createAuditLogRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => harness.createClient(),
  })

  const entry = await repository.append({
    id: '11111111-1111-4111-8111-111111111111',
    actorType: 'operator',
    actorId: 'operator',
    action: 'operator.login.succeeded',
    objectType: 'operator-session',
    objectId: 'operator',
    correlationId: null,
    result: 'success',
    metadataRedacted: { role: 'administrator' },
  })

  assert.deepEqual(entry, {
    id: '11111111-1111-4111-8111-111111111111',
    actorType: 'operator',
    actorId: 'operator',
    action: 'operator.login.succeeded',
    objectType: 'operator-session',
    objectId: 'operator',
    correlationId: null,
    result: 'success',
    metadataRedacted: { role: 'administrator' },
  })
  assert.match(harness.calls[1][1], /INSERT INTO audit_log/)
  assert.equal(harness.calls.at(-1)[0], 'end')
})

test('le repository audit refuse des métadonnées qui ne sont pas un objet', async () => {
  const repository = createAuditLogRepository({
    databaseUrl: 'postgresql://mlc_central_login@127.0.0.1:5432/mlc_central',
    createClient: () => { throw new Error('ne doit pas se connecter') },
  })

  await assert.rejects(
    repository.append({
      id: '11111111-1111-4111-8111-111111111111',
      actorType: 'operator', actorId: 'operator', action: 'operator.login.succeeded',
      objectType: 'operator-session', objectId: 'operator', result: 'success', metadataRedacted: [],
    }),
    /metadataRedacted doit être un objet/,
  )
})
