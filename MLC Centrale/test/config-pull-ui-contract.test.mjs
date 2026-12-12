import test from 'node:test'
import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { serveAdminAsset } from '../src/admin-ui.mjs'

function asset(path) {
  let body = null
  assert.equal(serveAdminAsset({ url: path }, { writeHead() {}, end(value) { body = value } }), true)
  return body
}

test('l UI de pull de configuration demande confirmation, utilise CSRF et rend seulement le résultat expurgé', () => {
  const page = asset('/admin')
  const script = asset('/admin/config-pull-ui.js')
  assert.doesNotThrow(() => new Script(script))
  assert.match(page, /id="config-pull-form"/)
  assert.match(page, /Actualiser la config/)
  assert.match(page, /src="\/admin\/config-pull-ui\.js"/)
  assert.match(script, /confirm\(/)
  assert.match(script, /\/api\/admin\/devices\//)
  assert.match(script, /\/config-pull/)
  assert.match(script, /x-mlc-csrf/)
  assert.doesNotMatch(script, /authorization|bearer|reboot/i)
})
