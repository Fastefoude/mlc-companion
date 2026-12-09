import test from 'node:test'
import assert from 'node:assert/strict'

import { parseHelperArguments } from '../src/helper-arguments.mjs'

const STAGING = '/var/lib/mlc-agent/staging'
const OPERATION_ID = '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111'
const ARTIFACT = `${STAGING}/artifact-${OPERATION_ID}`
const SHA256 = 'a'.repeat(64)
const LEASE = '2026-11-29T12:00:00.000Z'

const canonical = () => [
  'precheck',
  '--operation-id', OPERATION_ID,
  '--artifact', ARTIFACT,
  '--sha256', SHA256,
  '--lease-expires-at', LEASE,
]

test('accepte la forme canonique et rend les champs normalisés', () => {
  const parsed = parseHelperArguments(canonical())

  assert.deepEqual(parsed, {
    command: 'precheck',
    operationId: OPERATION_ID,
    artifactPath: ARTIFACT,
    sha256: SHA256,
    leaseExpiresAt: LEASE,
  })
  assert.equal(Object.isFrozen(parsed), true)
})

test('refuse un verbe inconnu, absent ou un argument supplémentaire', () => {
  for (const argv of [
    ['apply', ...canonical().slice(1)],
    canonical().slice(1),
    [...canonical(), '--force'],
    [],
  ]) {
    assert.throws(() => parseHelperArguments(argv), { code: 'MLC_CENTRALCTL_ARGUMENTS_INVALID' })
  }
})

test('refuse un ordre de drapeaux différent ou un drapeau dupliqué', () => {
  const reordered = [
    'precheck',
    '--artifact', ARTIFACT,
    '--operation-id', OPERATION_ID,
    '--sha256', SHA256,
    '--lease-expires-at', LEASE,
  ]
  const duplicated = [
    'precheck',
    '--operation-id', OPERATION_ID,
    '--operation-id', OPERATION_ID,
    '--artifact', ARTIFACT,
    '--sha256', SHA256,
    '--lease-expires-at', LEASE,
  ]
  for (const argv of [reordered, duplicated]) {
    assert.throws(() => parseHelperArguments(argv), { code: 'MLC_CENTRALCTL_ARGUMENTS_INVALID' })
  }
})

test('refuse un artefact hors staging, mal nommé ou en traversée de répertoire', () => {
  for (const artifact of [
    '/tmp/artifact-' + OPERATION_ID,
    `${STAGING}/artifact-autre`,
    `${STAGING}/../identity/private-key.pem`,
    `${STAGING}/artifact-${OPERATION_ID}/..`,
  ]) {
    const argv = canonical()
    argv[4] = artifact
    assert.throws(() => parseHelperArguments(argv), { code: 'MLC_CENTRALCTL_ARGUMENTS_INVALID' })
  }
})

test('refuse un identifiant d opération non UUID', () => {
  for (const operationId of ['abc', '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a111', '2F1C9A24-6A3E-4BD1-9C6E-3C1F0F8A1111']) {
    const argv = canonical()
    argv[2] = operationId
    assert.throws(() => parseHelperArguments(argv), { code: 'MLC_CENTRALCTL_ARGUMENTS_INVALID' })
  }
})

test('refuse un SHA-256 non conforme', () => {
  for (const sha256 of ['a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64), `sha256:${'a'.repeat(64)}`]) {
    const argv = canonical()
    argv[6] = sha256
    assert.throws(() => parseHelperArguments(argv), { code: 'MLC_CENTRALCTL_ARGUMENTS_INVALID' })
  }
})

test('refuse une échéance de lease non ISO', () => {
  for (const lease of ['2026-11-29', '2026-11-29T12:00:00Z', 'demain', '2026-13-01T00:00:00.000Z']) {
    const argv = canonical()
    argv[8] = lease
    assert.throws(() => parseHelperArguments(argv), { code: 'MLC_CENTRALCTL_ARGUMENTS_INVALID' })
  }
})
