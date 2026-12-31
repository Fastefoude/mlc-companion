import test from 'node:test'
import assert from 'node:assert/strict'
import { isUsableRebootAddress } from '../src/reboot-address.mjs'

test('adresse annoncée : IPv4 unicast canonique uniquement', () => {
  for (const address of ['192.168.10.3', '10.0.0.1', '172.20.1.2']) assert.equal(isUsableRebootAddress(address), true, address)
  for (const address of [null, '', '0.0.0.0', '127.0.0.1', '169.254.1.1', '224.0.0.1', '255.255.255.255', '256.0.0.1', '192.168.01.2', '::1']) assert.equal(isUsableRebootAddress(address), false, String(address))
})
