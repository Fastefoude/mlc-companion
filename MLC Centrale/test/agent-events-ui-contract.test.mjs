import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { serveAdminAsset } from '../src/admin-ui.mjs'

function asset(path) {
  let body = null
  assert.equal(serveAdminAsset({ url: path }, { writeHead() {}, end(value) { body = value } }), true)
  return body
}

test('l UI événements propose les 11 types, pagination 20 et affiche seulement la projection Tool Variables', () => {
  const page = asset('/admin')
  const script = asset('/admin/agent-events-ui.js')
  assert.doesNotThrow(() => new Script(script))
  assert.match(page, /id="agent-events-form"/)
  assert.match(page, /Source long terme InfluxDB/)
  assert.match(page, /src="\/admin\/agent-events-ui\.js"/)
  assert.match(script, /limit:20/)
  assert.match(script, /\/api\/admin\/agent-events/)
  assert.match(script, /x-mlc-csrf/)
  for (const type of ['main_started', 'main_stopped', 'main_failed', 'started', 'stopped', 'enrollment_succeeded', 'enrollment_failed', 'loop_failed', 'telemetry_failed', 'reboot_executed', 'realtime_variables']) assert.match(script, new RegExp(type))
  assert.match(page, /ne déclarez jamais un secret/)
  assert.match(script, /item\.toolVariables/)
  assert.match(script, /Tool Variables/)
  assert.doesNotMatch(script, /item\.payload|innerHTML/)
})

test('la section événements agent reste dans la console cachée avant connexion', () => {
  const page = asset('/admin')

  assert.match(page, /<section id="console" hidden>/)
  assert.match(page, /id="agent-events-console"[\s\S]*<\/section><script src="\/admin\/agent-events-ui\.js"><\/script><\/section><\/main>/)
})
