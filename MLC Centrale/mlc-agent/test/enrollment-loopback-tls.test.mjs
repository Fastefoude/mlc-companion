import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes, randomUUID, webcrypto } from 'node:crypto'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import 'reflect-metadata'
import {
  BasicConstraintsExtension,
  DNS,
  KeyUsageFlags,
  KeyUsagesExtension,
  SubjectAlternativeNameExtension,
  X509CertificateGenerator,
  cryptoProvider,
} from '@peculiar/x509'
import { createHealthServer } from '../../src/http-server.mjs'
import { createMtlsAuthenticator } from '../../src/mtls-authenticator.mjs'
import { createEnrollmentCertificateService } from '../../src/enrollment-certificate-service.mjs'
import { createEnrollmentClient } from '../src/enrollment-client.mjs'
import { createMtlsIdentityClient, loadMtlsIdentity } from '../src/mtls-identity-client.mjs'
import { createAgentPollClient } from '../src/poll-client.mjs'
import { createAgentOperationClient } from '../src/operation-client.mjs'
import { createAgentArtifactClient } from '../src/artifact-client.mjs'
import { createOperationStateStore } from '../src/operation-state-store.mjs'
import { createOperationResumer } from '../src/operation-resume.mjs'
import { createAdapterRegistry } from '../src/adapter-registry.mjs'
import { createAgentLoop } from '../src/agent-loop.mjs'
import { rotateIdentity } from '../src/identity-rotation.mjs'
import { createCertificateRenewalClient } from '../src/certificate-renewal-client.mjs'
import { createIdentityRetention } from '../src/identity-retention.mjs'
import { createEnrollmentCsr } from '../src/identity.mjs'
import { persistEnrolledIdentity } from '../src/identity-store.mjs'

const ED25519 = Object.freeze({ name: 'Ed25519' })
const DAY = 24 * 60 * 60 * 1_000
const IDENTITY_PATH = '/var/lib/mlc-agent/identity'
const ARTIFACT_BYTES = Buffer.from('artefact-loopback-mlc', 'utf8')
const ARTIFACT_SHA256 = createHash('sha256').update(ARTIFACT_BYTES).digest('hex')
cryptoProvider.set(webcrypto)

function temporaryFilesystem(root) {
  const map = (value) => {
    if (value === '/var/lib/mlc-agent') return root
    if (typeof value !== 'string' || !value.startsWith('/var/lib/mlc-agent/')) throw new Error('Chemin fixture invalide.')
    return path.join(root, value.slice('/var/lib/mlc-agent/'.length))
  }
  return Object.freeze({
    map,
    readdir: (value) => import('node:fs/promises').then(({ readdir }) => readdir(map(value))),
    lstat: (value) => import('node:fs/promises').then(({ lstat }) => lstat(map(value))),
    mkdir: (value, options) => import('node:fs/promises').then(({ mkdir }) => mkdir(map(value), options)),
    writeFile: (value, contents, options) => import('node:fs/promises').then(({ writeFile }) => writeFile(map(value), contents, options)),
    rename: (from, to) => import('node:fs/promises').then(({ rename }) => rename(map(from), map(to))),
    rm: (value, options) => import('node:fs/promises').then(({ rm }) => rm(map(value), options)),
    readFile: (value, encoding) => import('node:fs/promises').then(({ readFile }) => readFile(map(value), encoding)),
    lstatSync(value) {
      const metadata = fs.lstatSync(map(value))
      const directory = value === IDENTITY_PATH
      return {
        isFile: () => metadata.isFile(),
        isDirectory: () => metadata.isDirectory(),
        isSymbolicLink: () => metadata.isSymbolicLink(),
        mode: directory ? 0o40700 : 0o100600,
        uid: 4242,
        gid: 4242,
      }
    },
    readFileSync: (value, encoding) => fs.readFileSync(map(value), encoding),
  })
}

async function createKeys() {
  const keys = await webcrypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])
  return {
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64')}\n-----END PRIVATE KEY-----\n`,
  }
}

async function createTlsMaterials() {
  const now = new Date()
  const caKeys = await createKeys()
  const serverKeys = await createKeys()
  const ca = await X509CertificateGenerator.createSelfSigned({
    name: 'CN=MLC Agent Loopback CA',
    keys: caKeys,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + 365 * DAY),
    extensions: [
      new BasicConstraintsExtension(true, undefined, true),
      new KeyUsagesExtension(KeyUsageFlags.keyCertSign | KeyUsageFlags.cRLSign, true),
    ],
  }, webcrypto)
  const server = await X509CertificateGenerator.create({
    serialNumber: randomBytes(20).toString('hex'),
    subject: 'CN=localhost',
    issuer: ca.subject,
    publicKey: serverKeys.publicKey,
    signingKey: caKeys.privateKey,
    signingAlgorithm: ED25519,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + DAY),
    extensions: [
      new KeyUsagesExtension(KeyUsageFlags.digitalSignature, true),
      new SubjectAlternativeNameExtension([{ type: DNS, value: 'localhost' }]),
    ],
  }, webcrypto)
  return {
    caCertificatePem: ca.toString('pem'),
    caPrivateKeyPem: caKeys.privateKeyPem,
    serverCertificatePem: server.toString('pem'),
    serverPrivateKeyPem: serverKeys.privateKeyPem,
  }
}

test('le client agent enrôle contre le endpoint Central HTTPS loopback ancré par la CA bootstrap et publie l identité temporaire', async () => {
  const temporaryDirectory = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'mlc-agent-enrollment-loopback-'))
  const deviceId = randomUUID()
  const token = 'b'.repeat(43)
  const pendingTask = { value: null }
  let server
  try {
    const materials = await createTlsMaterials()
    const caCertificateFile = path.join(temporaryDirectory, 'ca.pem')
    const caPrivateKeyFile = path.join(temporaryDirectory, 'ca-key.pem')
    const bootstrapFile = path.join(temporaryDirectory, 'bootstrap.json')
    const identityFilesystem = temporaryFilesystem(path.join(temporaryDirectory, 'identity-root'))
    await mkdir(path.join(temporaryDirectory, 'identity-root'), { recursive: true })
    await Promise.all([
      writeFile(caCertificateFile, materials.caCertificatePem, { mode: 0o600 }),
      writeFile(caPrivateKeyFile, materials.caPrivateKeyPem, { mode: 0o600 }),
      writeFile(bootstrapFile, '{}\n', { mode: 0o600 }),
    ])

    const enrollmentCertificateService = createEnrollmentCertificateService({ caCertificateFile, caPrivateKeyFile })
    const enrollmentRepository = {
      async consumeInvitation({ token: receivedToken, actorId, issueCertificate }) {
        assert.equal(receivedToken, token)
        assert.equal(actorId, 'enrollment-service')
        const issued = await issueCertificate({ deviceId })
        return issued
      },
    }
    server = createHealthServer({
      database: { ping: async () => true },
      enrollmentRepository,
      enrollmentCertificateService,
      certificateRenewalService: {
        async renew({ deviceId: renewDeviceId, csrPem }) {
          const issued = await enrollmentCertificateService.issueClientCertificate({
            deviceId: renewDeviceId,
            csrPem,
          })
          return {
            certificateId: randomUUID(),
            certificatePem: issued.certificatePem,
            caCertificatePem: issued.caCertificatePem,
            serialHex: issued.serialHex,
            subjectAltName: issued.subjectAltName,
            notBefore: issued.notBefore,
            notAfter: issued.notAfter,
          }
        },
      },
      mtlsAuthenticator: createMtlsAuthenticator({
        mtlsRepository: {
          authenticate: async () => ({ id: deviceId, devicePublicId: 'mlc-agent-loopback-001' }),
        },
      }),
      operationRepository: {
        async expireLeases() { return 0 },
        async claim() { return pendingTask.value },
        async renewLease({ operationId }) {
          return { id: operationId, leaseExpiresAt: new Date(Date.now() + 30_000) }
        },
        async recordAgentEvent({ operationId, phase, percent, code }) {
          return { operationId, phase, percent, code }
        },
        async authorizeArtifactDownload({ operationId }) {
          return {
            artifact: {
              id: operationId,
              storageKey: 'loopback/artifact',
              sha256: ARTIFACT_SHA256,
              byteSize: ARTIFACT_BYTES.length,
              version: '1',
            },
          }
        },
      },
      artifactStore: {
        async openVerifiedReadStream({ byteSize }) {
          return { byteSize, stream: Readable.from([ARTIFACT_BYTES]) }
        },
      },
      tls: {
        key: materials.serverPrivateKeyPem,
        cert: materials.serverCertificatePem,
        ca: materials.caCertificatePem,
      },
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const { port } = server.address()
    const bootstrap = Object.freeze({
      formatVersion: 1,
      token,
      central: Object.freeze({ baseUrl: `https://localhost:${port}` }),
      enrollmentCa: Object.freeze({ certificatePem: materials.caCertificatePem }),
    })

    const client = createEnrollmentClient({
      loadBootstrapInvitation: () => bootstrap,
      persistEnrolledIdentity: (input) => persistEnrolledIdentity({ ...input, filesystem: identityFilesystem, identityDirectory: IDENTITY_PATH, createId: () => 'loopback' }),
      removeBootstrapInvitation: () => unlink(bootstrapFile),
    })
    const result = await client.enroll()

    assert.deepEqual(result, { identityDirectory: IDENTITY_PATH })
    assert.deepEqual((await readdir(identityFilesystem.map(IDENTITY_PATH))).sort(), ['ca-certificate.pem', 'client-certificate.pem', 'private-key.pem'])
    assert.match(await readFile(path.join(identityFilesystem.map(IDENTITY_PATH), 'client-certificate.pem'), 'utf8'), /BEGIN CERTIFICATE/)
    await assert.rejects(readFile(bootstrapFile, 'utf8'), { code: 'ENOENT' })

    const loadedIdentity = loadMtlsIdentity({
      filesystem: identityFilesystem,
      expectedUserId: 4242,
      expectedGroupId: 4242,
    })
    assert.deepEqual(Object.keys(loadedIdentity).sort(), ['caCertificatePem', 'clientCertificatePem', 'privateKeyPem'])
    assert.doesNotThrow(() => tls.createSecureContext({
      ca: loadedIdentity.caCertificatePem,
      cert: loadedIdentity.clientCertificatePem,
      key: loadedIdentity.privateKeyPem,
    }))
    const mtlsIdentityClient = createMtlsIdentityClient({
      loadIdentity: () => loadedIdentity,
    })
    assert.deepEqual(await mtlsIdentityClient.getIdentity({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
    }), { deviceId, devicePublicId: 'mlc-agent-loopback-001' })

    const pollClient = createAgentPollClient({ loadIdentity: () => loadedIdentity })
    assert.deepEqual(await pollClient.poll({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
    }), { task: null })

    const operationClient = createAgentOperationClient({ loadIdentity: () => loadedIdentity })
    const operationId = randomUUID()
    const renewed = await operationClient.renewLease({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
      operationId,
    })
    assert.equal(renewed.operationId, operationId)
    assert.match(renewed.lease.expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)

    assert.deepEqual(await operationClient.reportEvent({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
      operationId,
      event: {
        phase: 'staging',
        percent: 40,
        code: 'artifact.staged',
        message: 'Artefact préparé.',
        observedVersion: '1.0.0',
      },
    }), { operationId, phase: 'staging', percent: 40, code: 'artifact.staged' })

    const stagingDirectory = path.join(temporaryDirectory, 'artifact-staging')
    await mkdir(stagingDirectory, { mode: 0o700 })
    const artifactClient = createAgentArtifactClient({ loadIdentity: () => loadedIdentity })
    const downloaded = await artifactClient.download({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
      operationId,
      stagingDirectory,
    })
    assert.deepEqual(downloaded, {
      sha256: ARTIFACT_SHA256,
      byteSize: ARTIFACT_BYTES.length,
      artifactPath: path.join(stagingDirectory, `artifact-${operationId}`),
    })
    assert.deepEqual(await readFile(downloaded.artifactPath), ARTIFACT_BYTES)

    const stateStore = createOperationStateStore({ filesystem: identityFilesystem, createId: () => 'loopback' })
    await stateStore.save({
      formatVersion: 1,
      operationId,
      leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      adapter: 'companion-runtime',
      action: 'precheck',
      state: 'verified',
      updatedAt: new Date().toISOString(),
    })
    const stored = await stateStore.load(operationId)
    assert.equal(stored.formatVersion, 1)
    assert.equal(stored.operationId, operationId)
    assert.equal(stored.adapter, 'companion-runtime')
    assert.equal(stored.action, 'precheck')
    assert.equal(stored.state, 'verified')
    assert.match(stored.leaseExpiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    assert.match(stored.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)

    const resumer = createOperationResumer({ stateStore })
    assert.deepEqual(await resumer.resume({ operationId }), {
      action: 'require-operator-decision',
      state: 'verified',
      operationId,
    })

    const unknownStaging = path.join(temporaryDirectory, 'unknown-staging')
    await mkdir(unknownStaging, { mode: 0o700 })
    pendingTask.value = {
      id: randomUUID(),
      leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      adapterKind: 'servercom-release',
      action: 'apply',
    }
    const unknownTask = (await pollClient.poll({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
    })).task
    pendingTask.value = null

    assert.equal(unknownTask.adapter, 'servercom-release')
    const registry = createAdapterRegistry()
    assert.throws(() => registry.resolveTask(unknownTask), { code: 'MLC_AGENT_ADAPTER_UNSUPPORTED' })
    assert.deepEqual(await readdir(unknownStaging), [])
    await assert.rejects(
      readFile(`/var/lib/mlc-agent/operations/${unknownTask.operationId}.json`, 'utf8'),
      { code: 'ENOENT' },
    )

    const loopStaging = path.join(temporaryDirectory, 'loop-staging')
    await mkdir(loopStaging, { mode: 0o700 })
    const loopOperationId = randomUUID()
    pendingTask.value = {
      id: loopOperationId,
      leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      adapterKind: 'companion-runtime',
      action: 'precheck',
    }
    const logs = []
    const loop = createAgentLoop({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
      stagingDirectory: loopStaging,
      pollClient: createAgentPollClient({ loadIdentity: () => loadedIdentity }),
      registry: createAdapterRegistry(),
      stateStore,
      operationClient: createAgentOperationClient({ loadIdentity: () => loadedIdentity }),
      artifactClient: createAgentArtifactClient({ loadIdentity: () => loadedIdentity }),
      logger: { info(event) { logs.push(event.event) } },
    })
    assert.deepEqual(await loop.runOnce(), { action: 'verified', operationId: loopOperationId })
    pendingTask.value = null

    const loopState = await stateStore.load(loopOperationId)
    assert.equal(loopState.state, 'verified')
    assert.equal(loopState.adapter, 'companion-runtime')
    assert.equal(loopState.action, 'precheck')
    assert.deepEqual(await readFile(path.join(loopStaging, `artifact-${loopOperationId}`)), ARTIFACT_BYTES)
    assert.deepEqual(logs, ['mlc_agent.operation_verified'])

    const rotationCsr = await createEnrollmentCsr()
    const rotatedIssued = await enrollmentCertificateService.issueClientCertificate({
      deviceId,
      csrPem: rotationCsr.csrPem,
    })
    const rotated = await rotateIdentity({
      filesystem: identityFilesystem,
      createId: () => 'loopback-rot',
      identity: {
        privateKeyPem: rotationCsr.privateKeyPem,
        clientCertificatePem: rotatedIssued.certificatePem,
        caCertificatePem: rotatedIssued.caCertificatePem,
      },
    })
    assert.equal(rotated.previousDirectory, `${IDENTITY_PATH}.previous-loopback-rot`)
    assert.equal(
      await readFile(path.join(identityFilesystem.map(rotated.previousDirectory), 'client-certificate.pem'), 'utf8'),
      loadedIdentity.clientCertificatePem,
    )
    assert.equal(
      await readFile(path.join(identityFilesystem.map(IDENTITY_PATH), 'client-certificate.pem'), 'utf8'),
      rotatedIssued.certificatePem,
    )

    const rotatedIdentity = loadMtlsIdentity({
      filesystem: identityFilesystem,
      expectedUserId: 4242,
      expectedGroupId: 4242,
    })
    assert.deepEqual(await createMtlsIdentityClient({ loadIdentity: () => rotatedIdentity }).getIdentity({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
    }), { deviceId, devicePublicId: 'mlc-agent-loopback-001' })

    const renewalLogs = []
    const renewedLoop = createAgentLoop({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
      stagingDirectory: loopStaging,
      pollClient: createAgentPollClient({ loadIdentity: () => rotatedIdentity }),
      registry: createAdapterRegistry(),
      stateStore,
      operationClient: createAgentOperationClient({ loadIdentity: () => rotatedIdentity }),
      artifactClient: createAgentArtifactClient({ loadIdentity: () => rotatedIdentity }),
      renewalClient: createCertificateRenewalClient({
        loadIdentity: () => loadMtlsIdentity({
          filesystem: identityFilesystem,
          expectedUserId: 4242,
          expectedGroupId: 4242,
        }),
        renewBeforeDays: 120,
      }),
      rotateIdentity: (input) => rotateIdentity({
        filesystem: identityFilesystem,
        createId: () => 'loop-renew',
        ...input,
      }),
      retention: createIdentityRetention({ filesystem: identityFilesystem, keep: 1 }),
      logger: { info(event) { renewalLogs.push(event.event) } },
    })
    assert.deepEqual(await renewedLoop.runOnce(), { action: 'idle' })
    assert.deepEqual(renewalLogs, [])

    const afterRenewal = await readFile(path.join(identityFilesystem.map(IDENTITY_PATH), 'client-certificate.pem'), 'utf8')
    assert.notEqual(afterRenewal, rotatedIssued.certificatePem)
    assert.equal(
      await readFile(path.join(identityFilesystem.map(`${IDENTITY_PATH}.previous-loop-renew`), 'client-certificate.pem'), 'utf8'),
      rotatedIssued.certificatePem,
    )
    const remainingPrevious = (await readdir(path.join(identityFilesystem.map('/var/lib/mlc-agent'))))
      .filter((entry) => entry.startsWith('identity.previous-'))
    assert.deepEqual(remainingPrevious, ['identity.previous-loop-renew'])
    assert.deepEqual(await createMtlsIdentityClient({
      loadIdentity: () => loadMtlsIdentity({
        filesystem: identityFilesystem,
        expectedUserId: 4242,
        expectedGroupId: 4242,
      }),
    }).getIdentity({
      configuration: { central: { baseUrl: `https://localhost:${port}` } },
    }), { deviceId, devicePublicId: 'mlc-agent-loopback-001' })
  } finally {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await rm(temporaryDirectory, { recursive: true, force: true })
  }
})
