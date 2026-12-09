import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = path.join(HERE, '..')
const INSTALLER = path.join(PACKAGE_DIR, 'deploy', 'install-mlc-agent-rebootctl.sh')
const SUDOERS_DIR = path.join(PACKAGE_DIR, 'deploy', 'sudoers')

async function sandbox(prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`))
  const bin = path.join(root, 'bin')
  await fs.mkdir(bin, { recursive: true })
  return {
    root,
    bin,
    target: path.join(root, 'fs'),
    dispose: () => fs.rm(root, { recursive: true, force: true }),
  }
}

async function fake(bin, name, body) {
  await fs.writeFile(path.join(bin, name), body, { mode: 0o755 })
}

function run(area, { args = [], env = {} } = {}) {
  return new Promise((resolve) => {
    execFile('bash', [INSTALLER, ...args], {
      cwd: PACKAGE_DIR,
      timeout: 30_000,
      env: {
        PATH: `${area.bin}:${process.env.PATH}`,
        HOME: area.root,
        MLC_ROOT: area.target,
        MLC_USER: 'mlc-agent',
        ...env,
      },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code ?? 1 : 0, stdout, stderr }))
  })
}

async function exists(target) {
  try {
    await fs.lstat(target)
    return true
  } catch {
    return false
  }
}

test('la règle rebootctl ne contient ni NOEXEC, ni systemctl, ni générique', async () => {
  const body = await fs.readFile(path.join(SUDOERS_DIR, 'mlc-agent-rebootctl.conf'), 'utf8')
  const commandLines = body.split('\n').filter((line) => line.trim().startsWith('mlc-agent ALL='))
  assert.equal(commandLines.length, 1, 'une seule règle de commande')
  assert.equal(commandLines[0].includes('systemctl'), false, 'aucune ligne de commande ne nomme systemctl')
  assert.equal(commandLines[0].includes('NOEXEC'), false, 'la règle rebootctl ne doit pas porter NOEXEC')
  assert.equal(commandLines[0].includes('*'), false, 'aucun générique')
  assert.match(commandLines[0], /^mlc-agent ALL=\(root\) NOPASSWD: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-agent-rebootctl\.mjs$/)

  for (const defaults of [
    'Defaults:mlc-agent !requiretty',
    'Defaults:mlc-agent env_reset',
    'Defaults:mlc-agent !setenv',
    'Defaults:mlc-agent secure_path=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  ]) {
    assert.equal(body.includes(defaults), true, `Defaults manquant : ${defaults}`)
  }
})

test('le plan par défaut de l installateur rebootctl n écrit rien', async () => {
  const area = await sandbox('mlc-reboot-plan')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const result = await run(area)

    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /install -m 0644 .*mlc-agent-rebootctl\.mjs/m)
    assert.match(result.stdout, /install -m 0440 .*mlc-agent-rebootctl\.conf/m)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')), false)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)
  } finally {
    await area.dispose()
  }
})

test('l installateur rebootctl refuse un compte absent, un visudo négatif et une règle avec systemctl', async () => {
  const area = await sandbox('mlc-reboot-guard')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 2\n')
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 0\n')
    const missingAccount = await run(area, { args: ['--apply'] })
    assert.equal(missingAccount.code, 3)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)

    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 1\n')
    const refused = await run(area, { args: ['--apply'] })
    assert.equal(refused.code, 4)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')), false)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)

    // Préflight générique : une règle qui exposerait systemctl sur une ligne
    // ALL= est refusée avant toute publication.
    const brokenSource = path.join(area.root, 'broken-agent')
    await fs.mkdir(path.join(brokenSource, 'helper'), { recursive: true })
    await fs.mkdir(path.join(brokenSource, 'deploy', 'sudoers'), { recursive: true })
    await fs.copyFile(
      path.join(PACKAGE_DIR, 'helper', 'mlc-agent-rebootctl.mjs'),
      path.join(brokenSource, 'helper', 'mlc-agent-rebootctl.mjs'),
    )
    await fs.writeFile(
      path.join(brokenSource, 'deploy', 'sudoers', 'mlc-agent-rebootctl.conf'),
      'mlc-agent ALL=(root) NOPASSWD: /usr/bin/systemctl reboot\n',
    )
    const insecure = await run(area, { args: ['--apply'], env: { MLC_SOURCE_DIR: brokenSource } })
    assert.equal(insecure.code, 5)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)
  } finally {
    await area.dispose()
  }
})

test('l installateur rebootctl publie helper et règle après validation, sans toucher les règles existantes', async () => {
  const area = await sandbox('mlc-reboot-apply')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const visudoLog = path.join(area.root, 'visudo.log')
    await fake(area.bin, 'visudo', `#!/usr/bin/env bash\necho "$@" >> '${visudoLog}'\nexit 0\n`)

    const precheckRule = path.join(area.target, 'etc/sudoers.d/mlc-agent')
    const serviceRule = path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl')
    await fs.mkdir(path.dirname(precheckRule), { recursive: true })
    await fs.writeFile(precheckRule, 'mlc-agent ALL=(root) NOPASSWD: NOEXEC: sentinelle\n', { mode: 0o440 })
    await fs.writeFile(serviceRule, 'mlc-agent ALL=(root) NOPASSWD: NOEXEC: sentinelle2\n', { mode: 0o440 })

    const result = await run(area, { args: ['--apply'] })
    assert.equal(result.code, 0, result.stderr)

    const helper = path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')
    const rule = path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')
    assert.equal(await exists(helper), true)
    assert.equal(await exists(rule), true)

    const ruleBody = await fs.readFile(rule, 'utf8')
    assert.match(ruleBody, /^mlc-agent ALL=\(root\) NOPASSWD: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-agent-rebootctl\.mjs$/m)
    const commandLines = ruleBody.split('\n').filter((line) => line.trim().startsWith('mlc-agent ALL='))
    assert.equal(commandLines.length, 1)
    assert.equal(commandLines[0].includes('systemctl'), false)
    assert.equal(commandLines[0].includes('NOEXEC'), false)

    const helperBody = await fs.readFile(helper, 'utf8')
    assert.match(helperBody, /mlc-agent-rebootctl/)
    assert.match(helperBody, /systemctl/)
    assert.match(helperBody, /reboot-orders/)

    assert.equal(await fs.readFile(precheckRule, 'utf8'), 'mlc-agent ALL=(root) NOPASSWD: NOEXEC: sentinelle\n')
    assert.equal(await fs.readFile(serviceRule, 'utf8'), 'mlc-agent ALL=(root) NOPASSWD: NOEXEC: sentinelle2\n')

    const log = await fs.readFile(visudoLog, 'utf8')
    assert.match(log, /-c/)
    assert.equal(log.includes(rule), false, 'visudo doit valider une copie temporaire')

    const second = await run(area, { args: ['--apply'] })
    assert.equal(second.code, 0, second.stderr)
    assert.equal(await fs.readFile(rule, 'utf8'), ruleBody)
  } finally {
    await area.dispose()
  }
})

test('l installateur rebootctl refuse une option inconnue et une source manquante', async () => {
  const area = await sandbox('mlc-reboot-guard2')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const unknown = await run(area, { args: ['--apply', '--force'] })
    assert.equal(unknown.code, 2)

    const broken = await run(area, {
      args: ['--apply'],
      env: { MLC_SOURCE_DIR: path.join(area.root, 'absent') },
    })
    assert.equal(broken.code, 5)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')), false)
  } finally {
    await area.dispose()
  }
})
