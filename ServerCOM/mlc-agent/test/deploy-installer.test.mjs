import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = path.join(HERE, '..')
const INSTALLER = path.join(PACKAGE_DIR, 'deploy', 'install-mlc-centralctl.sh')
const SUDOERS_SOURCE = path.join(PACKAGE_DIR, 'deploy', 'sudoers', 'mlc-agent.conf')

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
  const file = path.join(bin, name)
  await fs.writeFile(file, body, { mode: 0o755 })
  return file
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

test('le plan par défaut n installe rien et annonce les modes attendus', async () => {
  const area = await sandbox('mlc-deploy-plan')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const result = await run(area)

    assert.equal(result.code, 0, result.stderr)
    assert.match(result.stdout, /install -m 0644 .*mlc-centralctl\.mjs/m)
    assert.match(result.stdout, /install -m 0644 .*helper-arguments\.mjs/m)
    assert.match(result.stdout, /install -m 0440 .*mlc-agent\.conf/m)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), false)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false)
  } finally {
    await area.dispose()
  }
})

test('l installateur refuse un compte cible absent sans rien écrire', async () => {
  const area = await sandbox('mlc-deploy-account')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 2\n')
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 0\n')
    const result = await run(area, { args: ['--apply'] })

    assert.equal(result.code, 3)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), false)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false)
  } finally {
    await area.dispose()
  }
})

test('l installateur n active pas la règle sudoers si visudo refuse le fichier', async () => {
  const area = await sandbox('mlc-deploy-visudo')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\necho "parse error" >&2\nexit 1\n')
    const result = await run(area, { args: ['--apply'] })

    assert.equal(result.code, 4, result.stdout)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent')), false)
  } finally {
    await area.dispose()
  }
})

test('l installateur installe helper, parseur et règle après validation visudo', async () => {
  const area = await sandbox('mlc-deploy-apply')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const visudoLog = path.join(area.root, 'visudo.log')
    await fake(area.bin, 'visudo', `#!/usr/bin/env bash\necho "$@" >> '${visudoLog}'\nexit 0\n`)

    const result = await run(area, { args: ['--apply'] })
    assert.equal(result.code, 0, result.stderr)

    const helper = path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')
    const parser = path.join(area.target, 'usr/local/src/helper-arguments.mjs')
    const rule = path.join(area.target, 'etc/sudoers.d/mlc-agent')

    assert.equal(await exists(helper), true)
    assert.equal(await exists(parser), true)
    assert.equal(await exists(rule), true)

    const helperBody = await fs.readFile(helper, 'utf8')
    assert.match(helperBody, /mlc-centralctl/)
    assert.match(await fs.readFile(parser, 'utf8'), /parseHelperArguments/)

    const ruleBody = await fs.readFile(rule, 'utf8')
    assert.match(ruleBody, /^mlc-agent ALL=\(root\) NOPASSWD: NOEXEC: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-centralctl\.mjs$/m)
    assert.equal(ruleBody.includes('*'), false)

    const log = await fs.readFile(visudoLog, 'utf8')
    assert.match(log, /-c/)
    assert.equal(log.includes(rule), false, 'visudo doit valider une copie temporaire, jamais la destination')

    const second = await run(area, { args: ['--apply'] })
    assert.equal(second.code, 0, second.stderr)
    assert.equal(await fs.readFile(rule, 'utf8'), ruleBody)
  } finally {
    await area.dispose()
  }
})

test('l installateur refuse une option inconnue et une source manquante', async () => {
  const area = await sandbox('mlc-deploy-guard')
  try {
    await fake(area.bin, 'getent', '#!/usr/bin/env bash\nexit 0\n')
    const unknown = await run(area, { args: ['--apply', '--force'] })
    assert.equal(unknown.code, 2)

    const broken = await run(area, {
      args: ['--apply'],
      env: { MLC_SOURCE_DIR: path.join(area.root, 'absent') },
    })
    assert.equal(broken.code, 5)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-centralctl.mjs')), false)
  } finally {
    await area.dispose()
  }
})
