import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = path.join(HERE, '..')
const INSTALLER = path.join(PACKAGE_DIR, 'deploy', 'install-mlc-agent-servicectl.sh')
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

test('les règles sudoers installées ne contiennent jamais systemctl ni de générique', async () => {
  const files = await fs.readdir(SUDOERS_DIR)
  const rules = files.filter((name) => name.endsWith('.conf'))
  assert.deepEqual(rules.sort(), ['mlc-agent-rebootctl.conf', 'mlc-agent-servicectl.conf', 'mlc-agent.conf'])

  for (const name of rules) {
    const body = await fs.readFile(path.join(SUDOERS_DIR, name), 'utf8')
    const commandLines = body.split('\n').filter((line) => line.trim().startsWith('mlc-agent ALL='))
    assert.equal(commandLines.length, 1, `${name} doit contenir exactement une règle de commande`)
    assert.equal(commandLines[0].includes('systemctl'), false, `${name} ne doit jamais autoriser systemctl directement`)
    assert.equal(commandLines[0].includes('*'), false, `${name} ne doit contenir aucun générique`)
    assert.equal(commandLines[0].includes('NOPASSWD'), true, `${name} doit conserver NOPASSWD borne`)
    // Décision (a) du lot 2 : la règle rebootctl ne porte PAS NOEXEC, car le
    // helper doit exécuter `/usr/bin/systemctl reboot`. Les deux autres règles
    // conservent NOEXEC.
    if (name === 'mlc-agent-rebootctl.conf') {
      assert.equal(commandLines[0].includes('NOEXEC'), false, `${name} ne doit pas porter NOEXEC`)
    } else {
      assert.equal(commandLines[0].includes('NOEXEC'), true, `${name} doit conserver NOEXEC`)
    }
  }
})

test('la règle de service cible uniquement le helper de service', async () => {
  const body = await fs.readFile(path.join(SUDOERS_DIR, 'mlc-agent-servicectl.conf'), 'utf8')
  assert.match(
    body,
    /^mlc-agent ALL=\(root\) NOPASSWD: NOEXEC: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-agent-servicectl\.mjs$/m,
  )
})

test('le plan par défaut du second installateur n écrit rien', async () => {
  const area = await sandbox('mlc-svc-plan')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const result = await run(area)

    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /install -m 0644 .*mlc-agent-servicectl\.mjs/m)
    assert.match(result.stdout, /install -m 0440 .*mlc-agent-servicectl\.conf/m)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-servicectl.mjs')), false)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl')), false)
  } finally {
    await area.dispose()
  }
})

test('le second installateur refuse un compte absent et un visudo négatif sans rien publier', async () => {
  const area = await sandbox('mlc-svc-guard')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 2\n')
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 0\n')
    const missingAccount = await run(area, { args: ['--apply'] })
    assert.equal(missingAccount.code, 3)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl')), false)

    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 1\n')
    const refused = await run(area, { args: ['--apply'] })
    assert.equal(refused.code, 4)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl')), false)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-servicectl.mjs')), false)
  } finally {
    await area.dispose()
  }
})

test('le second installateur publie helper et règle après validation, sans toucher la règle precheck', async () => {
  const area = await sandbox('mlc-svc-apply')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const visudoLog = path.join(area.root, 'visudo.log')
    await fake(area.bin, 'visudo', `#!/usr/bin/env bash\necho "$@" >> '${visudoLog}'\nexit 0\n`)

    const firstRule = path.join(area.target, 'etc/sudoers.d/mlc-agent')
    await fs.mkdir(path.dirname(firstRule), { recursive: true })
    await fs.writeFile(firstRule, 'mlc-agent ALL=(root) NOPASSWD: NOEXEC: sentinelle\n', { mode: 0o440 })

    const result = await run(area, { args: ['--apply'] })
    assert.equal(result.code, 0, result.stderr)

    const helper = path.join(area.target, 'usr/local/sbin/mlc-agent-servicectl.mjs')
    const rule = path.join(area.target, 'etc/sudoers.d/mlc-agent-servicectl')
    assert.equal(await exists(helper), true)
    assert.equal(await exists(rule), true)

    const ruleBody = await fs.readFile(rule, 'utf8')
    assert.match(ruleBody, /^mlc-agent ALL=\(root\) NOPASSWD: NOEXEC: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-agent-servicectl\.mjs$/m)
    assert.equal(ruleBody.includes('systemctl'), false)
    assert.equal(ruleBody.includes('*'), false)

    assert.equal(
      await fs.readFile(firstRule, 'utf8'),
      'mlc-agent ALL=(root) NOPASSWD: NOEXEC: sentinelle\n',
      'la règle precheck existante ne doit pas être modifiée',
    )

    const log = await fs.readFile(visudoLog, 'utf8')
    assert.match(log, /-c/)
    assert.equal(log.includes(rule), false)

    const second = await run(area, { args: ['--apply'] })
    assert.equal(second.code, 0, second.stderr)
    assert.equal(await fs.readFile(rule, 'utf8'), ruleBody)
  } finally {
    await area.dispose()
  }
})

test('le second installateur refuse une option inconnue et une source manquante', async () => {
  const area = await sandbox('mlc-svc-guard2')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const unknown = await run(area, { args: ['--apply', '--force'] })
    assert.equal(unknown.code, 2)

    const broken = await run(area, {
      args: ['--apply'],
      env: { MLC_SOURCE_DIR: path.join(area.root, 'absent') },
    })
    assert.equal(broken.code, 5)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-servicectl.mjs')), false)
  } finally {
    await area.dispose()
  }
})
