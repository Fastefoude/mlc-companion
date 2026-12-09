import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createOperatorCredentialStore } from '../src/operator-credential-store.mjs'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = path.join(projectRoot, 'scripts', 'initialize-operator-credentials.mjs')
const powershellScript = path.join(projectRoot, 'scripts', 'initialiser-operateur.ps1')

function runInitialize({ filePath, stdin }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, 'administrateur-local'], {
      env: { ...process.env, MLC_OPERATOR_CREDENTIALS_FILE: filePath },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', reject)
    child.once('close', (code) => resolve({
      code,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
    }))
    child.stdin.end(stdin)
  })
}


test('la commande initialise les identifiants seulement quand les deux mots de passe correspondent', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-central-init-credentials-'))
  const filePath = path.join(directory, 'operator.json')
  t.after(() => rm(directory, { recursive: true, force: true }))

  const mismatch = await runInitialize({ filePath, stdin: 'mot-de-passe-local-solide\nconfirmation-differente\n' })
  assert.equal(mismatch.code, 2)
  assert.match(mismatch.stderr, /ne correspondent pas/i)
  await assert.rejects(access(filePath), { code: 'ENOENT' })

  const accepted = await runInitialize({ filePath, stdin: 'mot-de-passe-local-solide\nmot-de-passe-local-solide\n' })
  assert.equal(accepted.code, 0)
  assert.match(accepted.stdout, /initialisés/i)
  const store = createOperatorCredentialStore({ filePath })
  assert.equal(await store.authenticate({ login: 'administrateur-local', password: 'mot-de-passe-local-solide' }), true)
})

test('le script PowerShell initialise le compte local sans exposer le mot de passe', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mlc-central-init-ps1-'))
  const filePath = path.join(directory, 'operator.json')
  const passwordInput = path.join(directory, 'passwords.txt')
  t.after(() => rm(directory, { recursive: true, force: true }))
  await (await import('node:fs/promises')).writeFile(passwordInput, 'mot-de-passe-local-solide\nmot-de-passe-local-solide\n', { mode: 0o600 })

  const result = spawnSync('pwsh', [
    '-NoProfile', '-NonInteractive', '-File', powershellScript,
    '-Login', 'administrateur-local',
    '-CredentialsFile', filePath,
    '-PasswordInputFile', passwordInput,
  ], { cwd: projectRoot, encoding: 'utf8', timeout: 120000 })

  assert.equal(result.status, 0, result.stderr)
  assert.equal(`${result.stdout}\n${result.stderr}`.includes('mot-de-passe-local-solide'), false)
  const store = createOperatorCredentialStore({ filePath })
  assert.equal(await store.authenticate({ login: 'administrateur-local', password: 'mot-de-passe-local-solide' }), true)
})


