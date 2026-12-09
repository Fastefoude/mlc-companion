import test from 'node:test'
import assert from 'node:assert/strict'
import { determineSourceAddress, isIpv4Literal } from '../src/source-address.mjs'

// Double de socket : aucun socket réel n'est ouvert. Il reproduit le contrat
// minimal attendu par le module (once/connect/address/close) et permet de
// prouver que la règle « IP source de la route vers la cible » est bien suivie.
function fakeSocket({ address = '192.168.1.67', failConnect = false, failAddress = false, calls } = {}) {
  const listeners = new Map()
  return {
    once(event, handler) {
      listeners.set(event, handler)
      return this
    },
    connect(port, host, callback) {
      calls.push({ op: 'connect', port, host })
      if (failConnect) {
        const handler = listeners.get('error')
        if (typeof handler === 'function') handler(new Error('EADDRNOTAVAIL'))
        return
      }
      callback()
    },
    address() {
      calls.push({ op: 'address' })
      if (failAddress) throw new Error('EINVAL')
      return { address, family: 'IPv4', port: 9 }
    },
    close() {
      calls.push({ op: 'close' })
    },
  }
}

test('l IP source est celle que le socket lie vers l hôte de la Centrale', async () => {
  const calls = []
  const socket = fakeSocket({ address: '192.168.1.67', calls })
  const source = await determineSourceAddress({
    destination: '192.168.1.10',
    createSocket: () => socket,
  })

  assert.equal(source, '192.168.1.67')
  assert.deepEqual(calls[0], { op: 'connect', port: 9, host: '192.168.1.10' })
  assert.equal(calls.at(-1).op, 'close', 'le socket doit toujours être fermé')
})

test('un port explicite est transmis au connect sans émettre de trafic', async () => {
  const calls = []
  const source = await determineSourceAddress({
    destination: '192.168.1.10',
    port: 8443,
    createSocket: () => fakeSocket({ address: '192.168.1.67', calls }),
  })

  assert.equal(source, '192.168.1.67')
  assert.deepEqual(calls[0], { op: 'connect', port: 8443, host: '192.168.1.10' })
})

test('un connect en échec refuse explicitement, sans valeur par défaut', async () => {
  const calls = []
  await assert.rejects(
    determineSourceAddress({ destination: '192.168.1.10', createSocket: () => fakeSocket({ failConnect: true, calls }) }),
    { code: 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE' },
  )
  assert.equal(calls.at(-1).op, 'close')
})

test('une adresse non routable 0.0.0.0 est refusée', async () => {
  await assert.rejects(
    determineSourceAddress({ destination: '192.168.1.10', createSocket: () => fakeSocket({ address: '0.0.0.0' }) }),
    { code: 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE' },
  )
})

test('une réponse qui n est pas une IPv4 littérale est refusée', async () => {
  await assert.rejects(
    determineSourceAddress({ destination: '192.168.1.10', createSocket: () => fakeSocket({ address: 'fe80::1' }) }),
    { code: 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE' },
  )
  await assert.rejects(
    determineSourceAddress({ destination: '192.168.1.10', createSocket: () => fakeSocket({ failAddress: true }) }),
    { code: 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE' },
  )
})

test('une destination invalide est refusée avant toute ouverture de socket', async () => {
  let opened = 0
  const createSocket = () => {
    opened += 1
    return fakeSocket()
  }
  for (const destination of [undefined, '', 42, 'x'.repeat(254)]) {
    await assert.rejects(
      determineSourceAddress({ destination, createSocket }),
      { code: 'MLC_AGENT_SOURCE_ADDRESS_UNAVAILABLE' },
    )
  }
  assert.equal(opened, 0, 'aucun socket ne doit être ouvert pour une entrée invalide')
})

test('isIpv4Literal n accepte que des octets canoniques', () => {
  assert.equal(isIpv4Literal('192.168.1.67'), true)
  assert.equal(isIpv4Literal('0.0.0.0'), true)
  assert.equal(isIpv4Literal('192.168.01.67'), false)
  assert.equal(isIpv4Literal('256.1.1.1'), false)
  assert.equal(isIpv4Literal('mlc-central.local'), false)
  assert.equal(isIpv4Literal(''), false)
})
