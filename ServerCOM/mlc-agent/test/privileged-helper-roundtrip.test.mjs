import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildHelperArguments, parseHelperResult } from '../src/privileged-client.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OPERATION_ID = '2f1c9a24-6a3e-4bd1-9c6e-3c1f0f8a1111'
const ARTIFACT = `/var/lib/mlc-agent/staging/artifact-${OPERATION_ID}`
const SHA256 = 'd'.repeat(64)
const LEASE = '2030-01-15T12:30:00.000Z'

function spawn(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, args, {
      shell: false,
      timeout: 20_000,
      windowsHide: true,
      env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8' },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr }))
  })
}

async function fixture(directory, name, body) {
  const file = path.join(directory, name)
  await writeFile(file, body, 'utf8')
  return file
}

test('l argv fermé du client traverse réellement un processus helper et revient validé', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-helper-'))
  try {
    const parserUrl = path.join(HERE, '..', 'src', 'helper-arguments.mjs').replace(/\\/g, '/')
    const helper = await fixture(directory, 'helper.mjs', `
import { parseHelperArguments } from 'file:///${parserUrl}'
const argv = process.argv.slice(2)
try {
  const parsed = parseHelperArguments(argv)
  process.stdout.write(JSON.stringify({
    status: 'ok',
    operationId: parsed.operationId,
    sha256: parsed.sha256,
    checkedAt: '2030-01-15T11:55:01.000Z',
  }))
} catch {
  process.stderr.write('refus')
  process.exit(2)
}
`)
    const argv = buildHelperArguments({
      operationId: OPERATION_ID,
      artifactPath: ARTIFACT,
      sha256: SHA256,
      leaseExpiresAt: LEASE,
    })

    const result = await spawn([helper, ...argv])
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stderr, '')

    const validated = parseHelperResult(result.stdout, {
      command: 'precheck',
      operationId: OPERATION_ID,
      artifactPath: ARTIFACT,
      sha256: SHA256,
      leaseExpiresAt: LEASE,
    })
    assert.deepEqual(validated, {
      command: 'precheck',
      operationId: OPERATION_ID,
      sha256: SHA256,
      checkedAt: '2030-01-15T11:55:01.000Z',
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('le helper refuse un argv altéré et le client rejette alors la sortie vide', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-helper-neg-'))
  try {
    const parserUrl = path.join(HERE, '..', 'src', 'helper-arguments.mjs').replace(/\\/g, '/')
    const helper = await fixture(directory, 'helper.mjs', `
import { parseHelperArguments } from 'file:///${parserUrl}'
try {
  const parsed = parseHelperArguments(process.argv.slice(2))
  process.stdout.write(JSON.stringify({ status: 'ok', operationId: parsed.operationId, sha256: parsed.sha256, checkedAt: '2030-01-15T11:55:01.000Z' }))
} catch {
  process.stderr.write('refus')
  process.exit(2)
}
`)
    const tampered = [...buildHelperArguments({
      operationId: OPERATION_ID,
      artifactPath: ARTIFACT,
      sha256: SHA256,
      leaseExpiresAt: LEASE,
    })]
    tampered[6] = 'E'.repeat(64)

    const result = await spawn([helper, ...tampered])
    assert.equal(result.code, 2)
    assert.equal(result.stdout, '')
    assert.throws(() => parseHelperResult(result.stdout, {
      command: 'precheck',
      operationId: OPERATION_ID,
      artifactPath: ARTIFACT,
      sha256: SHA256,
      leaseExpiresAt: LEASE,
    }), { code: 'MLC_AGENT_PRIVILEGED_UNAVAILABLE' })

    const source = await readFile(path.join(HERE, '..', 'src', 'privileged-client.mjs'), 'utf8')
    assert.equal(source.includes('shell: true'), false)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
