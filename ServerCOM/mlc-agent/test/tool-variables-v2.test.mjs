import test from 'node:test'
import assert from 'node:assert/strict'
import { projectRealtimeVariables } from '../src/realtime-variables.mjs'

const payload = Object.freeze({
  formatVersion: 2,
  collectedAt: '2030-01-15T12:00:00.000Z',
  variables: Object.freeze({ systemBootedAt: '2030-01-15T10:00:00.000Z' }),
  toolVariables: Object.freeze([
    Object.freeze({ key: 'videoproj.on', type: 'boolean', state: 'available', readAt: '2030-01-15T12:00:00.000Z', value: true }),
    Object.freeze({ key: 'videoproj.hours', type: 'number', state: 'pending', readAt: '2030-01-15T12:00:00.000Z' }),
    Object.freeze({ key: 'companion.version', type: 'string', state: 'error', readAt: '2030-01-15T12:00:00.000Z', error: 'variable_introuvable' }),
  ]),
})

test('l agent accepte v1 historique et transporte la projection Tool Variables v2 bornée', () => {
  assert.deepEqual(projectRealtimeVariables(payload), payload)
  assert.throws(() => projectRealtimeVariables({ ...payload, toolVariables: [{ ...payload.toolVariables[0], key: 'project.password' }] }), { code: 'MLC_AGENT_REALTIME_VARIABLES_UNAVAILABLE' })
  assert.deepEqual(projectRealtimeVariables({
    formatVersion: 1,
    collectedAt: payload.collectedAt,
    variables: { systemBootedAt: payload.variables.systemBootedAt, 'companion.version': '5.1.0' },
  }), {
    formatVersion: 1,
    collectedAt: payload.collectedAt,
    variables: { systemBootedAt: payload.variables.systemBootedAt, 'companion.version': '5.1.0' },
  })
})
