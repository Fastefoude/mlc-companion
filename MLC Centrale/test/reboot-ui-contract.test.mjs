import test from 'node:test'
import assert from 'node:assert/strict'
import { serveAdminAsset } from '../src/admin-ui.mjs'

function asset(path) {
  let body = null
  const handled = serveAdminAsset({ url: path }, { writeHead() {}, end(value) { body = value } })
  assert.equal(handled, true)
  return body
}

test('l UI reboot rend une sélection unique et un envoi direct sans confirmation à deux temps', () => {
  const page = asset('/admin')
  const script = asset('/admin/reboot-ui.js')
  assert.match(page, /id="reboot-targets"/)
  assert.match(page, /id="reboot-push-form"/)
  assert.doesNotMatch(page, /id="reboot-confirm-form"/)
  assert.match(page, /src="\/admin\/reboot-ui\.js"/)
  assert.match(script, /input\.type='radio'/)
  assert.match(script, /\/api\/admin\/devices\//)
  assert.match(script, /\/reboot-push/)
  assert.doesNotMatch(script, /\/api\/admin\/reboot-intents/)
  assert.doesNotMatch(script, /targetDigest/)
  assert.match(script, /x-mlc-csrf/)
  assert.doesNotMatch(script, /\/api\/operations/)
})
