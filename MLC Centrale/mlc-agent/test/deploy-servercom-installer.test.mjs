import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = path.join(HERE, '..')
const PROJECT_DIR = path.join(PACKAGE_DIR, '..', '..')
const INSTALLER = path.join(PROJECT_DIR, 'ServerCOM', 'installateur', 'install-mlc-agent.sh')
const SERVERCOM_AGENT = path.join(PROJECT_DIR, 'ServerCOM', 'mlc-agent')
const CONFIGCTL_DIR = path.join(PROJECT_DIR, 'ServerCOM', 'tools', 'mlc-agent-manager')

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
      cwd: path.dirname(INSTALLER),
      timeout: 120_000,
      env: {
        PATH: `${area.bin}:${process.env.PATH}`,
        HOME: area.root,
        TMPDIR: area.root,
        MLC_AGENT_INSTALL_TEST_MODE: '1',
        MLC_AGENT_INSTALL_ROOT: area.target,
        MLC_AGENT_SOURCE_DIR: SERVERCOM_AGENT,
        MLC_AGENT_CONFIGCTL_DIR: CONFIGCTL_DIR,
        MLC_AGENT_NODE: process.execPath,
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

async function available() {
  try {
    await fs.access(INSTALLER)
    await fs.access(SERVERCOM_AGENT)
    await fs.access(CONFIGCTL_DIR)
    return true
  } catch {
    return false
  }
}

const skip = (await available()) ? false : 'arbre ServerCOM absent : test hors paquet'

test('le plan de l installeur ServerCOM annonce le helper et la règle rebootctl sans rien écrire', { skip }, async () => {
  const area = await sandbox('mlc-sc-plan')
  try {
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 0\n')
    const result = await run(area)

    assert.equal(result.code, 2, result.stderr)
    assert.match(result.stdout, /install -m 0644 helper\/mlc-agent-rebootctl\.mjs/m)
    assert.match(result.stdout, /install -m 0440 deploy\/sudoers\/mlc-agent-rebootctl\.conf/m)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')), false)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)
    assert.equal(await exists(area.target), false)
  } finally {
    await area.dispose()
  }
})

test('l installeur ServerCOM publie helper, règle rebootctl et répertoire d ordres dans la racine de test', { skip }, async () => {
  const area = await sandbox('mlc-sc-apply')
  try {
    const visudoLog = path.join(area.root, 'visudo.log')
    await fake(area.bin, 'visudo', `#!/usr/bin/env bash\necho "$@" >> '${visudoLog}'\nexit 0\n`)

    const result = await run(area, { args: ['--apply'] })
    assert.equal(result.code, 0, result.stderr)

    const helper = path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')
    const rule = path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')
    const orders = path.join(area.target, 'var/lib/mlc-agent/reboot-orders')
    assert.equal(await exists(helper), true)
    assert.equal(await exists(rule), true)
    assert.equal(await exists(orders), true)

    const ruleBody = await fs.readFile(rule, 'utf8')
    assert.match(ruleBody, /^mlc-agent ALL=\(root\) NOPASSWD: \/usr\/bin\/node \/usr\/local\/sbin\/mlc-agent-rebootctl\.mjs$/m)
    const commandLines = ruleBody.split('\n').filter((line) => line.trim().startsWith('mlc-agent ALL='))
    assert.equal(commandLines.length, 1)
    assert.equal(commandLines[0].includes('systemctl'), false)

    const helperBody = await fs.readFile(helper, 'utf8')
    assert.match(helperBody, /reboot-orders/)
    assert.match(helperBody, /systemctl/)

    const log = await fs.readFile(visudoLog, 'utf8')
    assert.match(log, /-c/)
    assert.equal(log.includes(rule), false, 'visudo doit valider une copie temporaire, jamais la destination')
    assert.equal(log.split('\n').filter((line) => line.includes('-c')).length >= 5, true)

    // Configuration initiale : activation reboot par défaut.
    const config = JSON.parse(await fs.readFile(path.join(area.target, 'etc/mlc-agent/agent.json'), 'utf8'))
    assert.equal(config.rebootEnabled, true)
    assert.equal(config.enabled, false)

    // Aucune écriture hors de la racine de test : la racine elle-même reste le
    // seul conteneur créé.
    assert.equal(await exists(path.join(area.root, 'etc')), false)
    assert.equal(await exists(path.join(area.root, 'usr')), false)
  } finally {
    await area.dispose()
  }
})

test('l installeur ServerCOM refuse une règle rebootctl qui exposerait systemctl', { skip }, async () => {
  const area = await sandbox('mlc-sc-guard')
  try {
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 0\n')
    const copy = path.join(area.root, 'agent-copy')
    await fs.cp(SERVERCOM_AGENT, copy, { recursive: true })

    const ruleCopy = path.join(copy, 'deploy', 'sudoers', 'mlc-agent-rebootctl.conf')
    await fs.writeFile(ruleCopy, 'mlc-agent ALL=(root) NOPASSWD: /usr/bin/systemctl reboot\n')

    // Le manifeste de la copie est réaligné sur la règle altérée : le préflight
    // d'intégrité passe, seul le garde anti-systemctl doit refuser.
    await new Promise((resolve, reject) => {
      execFile('bash', ['-c', `
        set -eu
        cd "$1"
        hash=$(sha256sum -b ./deploy/sudoers/mlc-agent-rebootctl.conf | cut -d' ' -f1)
        sed -i "s|^[0-9a-f]* \\*\\./deploy/sudoers/mlc-agent-rebootctl\\.conf$|$hash *./deploy/sudoers/mlc-agent-rebootctl.conf|" prebundle-manifest.sha256
        sha256sum -c prebundle-manifest.sha256 >/dev/null
      `, 'bash', copy], (error, stdout, stderr) => (error ? reject(new Error(`${error.message} ${stderr}`)) : resolve(stdout)))
    })

    const result = await run(area, { args: ['--apply'], env: { MLC_AGENT_SOURCE_DIR: copy } })
    assert.equal(result.code, 3, result.stderr)
    assert.match(result.stderr, /contrôle d'unités/)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')), false)
  } finally {
    await area.dispose()
  }
})

test('l installeur ServerCOM refuse un visudo négatif sans publier le rebootctl', { skip }, async () => {
  const area = await sandbox('mlc-sc-visudo')
  try {
    await fake(area.bin, 'visudo', '#!/usr/bin/env bash\nexit 1\n')
    const result = await run(area, { args: ['--apply'] })

    assert.equal(result.code, 4, result.stderr)
    assert.equal(await exists(path.join(area.target, 'etc/sudoers.d/mlc-agent-rebootctl')), false)
    assert.equal(await exists(path.join(area.target, 'usr/local/sbin/mlc-agent-rebootctl.mjs')), false)
  } finally {
    await area.dispose()
  }
})
