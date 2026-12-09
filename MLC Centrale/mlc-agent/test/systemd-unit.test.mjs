import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const UNIT = path.join(HERE, '..', 'deploy', 'systemd', 'mlc-agent.service')

async function unitLines() {
  const body = await fs.readFile(UNIT, 'utf8')
  return body.split('\n').map((line) => line.trim())
}

test('l unité systemd déclare le compte de service, le durcissement et le redémarrage borné', async () => {
  const lines = await unitLines()
  const required = [
    '[Unit]',
    '[Service]',
    '[Install]',
    'Type=simple',
    'User=mlc-agent',
    'Group=mlc-agent',
    'ExecStart=/usr/bin/node /usr/local/lib/mlc-agent/src/main.mjs',
    'Restart=on-failure',
    'RestartSec=10s',
    'TimeoutStopSec=30s',
    'NoNewPrivileges=yes',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'PrivateTmp=yes',
    'ProtectKernelTunables=yes',
    'ProtectKernelModules=yes',
    'ProtectControlGroups=yes',
    'RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX',
    'RestrictNamespaces=yes',
    'LockPersonality=yes',
    'SystemCallArchitectures=native',
    'ReadWritePaths=/var/lib/mlc-agent',
    'WantedBy=multi-user.target',
  ]
  for (const line of required) {
    assert.equal(lines.includes(line), true, `directive manquante : ${line}`)
  }
})

test('l unité ne contient aucun chemin privilégié, shell ou amplificateur de privilèges', async () => {
  const body = await fs.readFile(UNIT, 'utf8')
  const forbidden = [
    'User=root',
    'Group=root',
    'ExecStart=/bin/sh',
    'ExecStart=/bin/bash',
    'ExecStartPre=-/bin',
    'PermissionsStartOnly',
    'NoNewPrivileges=no',
    'ProtectSystem=no',
    'AmbientCapabilities',
    'CapabilityBoundingSet=CAP_SYS_ADMIN',
    'Environment=SUDO',
  ]
  for (const line of forbidden) {
    assert.equal(body.includes(line), false, `directive interdite : ${line}`)
  }
})

test('l unité garde le JIT Node possible et réserve un seul chemin inscriptible', async () => {
  const lines = await unitLines()
  assert.equal(lines.includes('MemoryDenyWriteExecute=no'), true)

  const writable = lines.filter((line) => line.startsWith('ReadWritePaths='))
  assert.deepEqual(writable, ['ReadWritePaths=/var/lib/mlc-agent'])

  const execStarts = lines.filter((line) => line.startsWith('ExecStart='))
  assert.deepEqual(execStarts, ['ExecStart=/usr/bin/node /usr/local/lib/mlc-agent/src/main.mjs'])

  const noNewPrivileges = lines.filter((line) => line.startsWith('NoNewPrivileges='))
  assert.deepEqual(noNewPrivileges, ['NoNewPrivileges=yes'])
})
