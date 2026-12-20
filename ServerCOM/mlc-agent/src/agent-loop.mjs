import { createAdapterRegistry } from './adapter-registry.mjs'
import { createAgentArtifactClient } from './artifact-client.mjs'
import { createAgentOperationClient } from './operation-client.mjs'
import { createAgentPollClient } from './poll-client.mjs'
import { createOperationStateStore } from './operation-state-store.mjs'
import { createOperationResumer } from './operation-resume.mjs'
import { validateRebootTask } from './reboot-task.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const STAGING_DIRECTORY = '/var/lib/mlc-agent/staging'
const VERIFIED_EVENT = Object.freeze({
  phase: 'staging',
  percent: 100,
  code: 'artifact.verified',
  message: 'Artefact vérifié dans le staging local.',
  observedVersion: '1',
})
const FAILURE_REASONS = Object.freeze({
  lease: 'lease-renewal-failed',
  artifact: 'artifact-unavailable',
  event: 'event-report-failed',
  state: 'state-persistence-failed',
  precheck: 'precheck-failed',
})
const TERMINAL_STATES = Object.freeze(new Set(['done', 'failed', 'stopped-lease-lost']))

function unavailable() {
  const error = new Error('Boucle mlc-agent indisponible.')
  error.code = 'MLC_AGENT_LOOP_UNAVAILABLE'
  return error
}

function defaultLogger() {
  return Object.freeze({
    info(event) {
      process.stdout.write(`${JSON.stringify(event)}\n`)
    },
  })
}

function reasonFor(error) {
  if (error?.code === 'MLC_AGENT_ARTIFACT_UNAVAILABLE') return FAILURE_REASONS.artifact
  if (error?.code === 'MLC_AGENT_OPERATION_STATE_UNAVAILABLE') return FAILURE_REASONS.state
  if (error?.code === 'MLC_AGENT_OPERATION_UNAVAILABLE') return FAILURE_REASONS.event
  return FAILURE_REASONS.state
}

export function createAgentLoop({
  configuration,
  stagingDirectory = STAGING_DIRECTORY,
  pollClient = createAgentPollClient(),
  registry = null,
  // Identité locale de l'agent (deviceId lié au certificat client mTLS). Sans
  // elle, aucune intention reboot n'est acceptée : la cible ne peut pas être
  // comparée à l'appareil réellement visé.
  localDeviceId = null,
  stateStore = createOperationStateStore(),
  operationResumer = null,
  operationClient = createAgentOperationClient(),
  artifactClient = createAgentArtifactClient(),
  renewalClient = null,
  rotateIdentity = null,
  retention = null,
  privilegedClient = null,
  logger = defaultLogger(),
  now = () => new Date(),
} = {}) {
  if (!configuration || typeof configuration !== 'object'
    || typeof stagingDirectory !== 'string' || stagingDirectory.length === 0
    || !pollClient || typeof pollClient.poll !== 'function'
    || (registry !== null && (typeof registry !== 'object' || typeof registry.resolveTask !== 'function'))
    || (localDeviceId !== null && (typeof localDeviceId !== 'string' || !UUID.test(localDeviceId)))
    || !stateStore || typeof stateStore.save !== 'function' || typeof stateStore.list !== 'function' || typeof stateStore.load !== 'function'
    || (operationResumer !== null && typeof operationResumer.resume !== 'function')
    || !operationClient || typeof operationClient.renewLease !== 'function'
    || typeof operationClient.reportEvent !== 'function'
    || !artifactClient || typeof artifactClient.download !== 'function'
    || (renewalClient !== null && typeof renewalClient.renewIfNeeded !== 'function')
    || (rotateIdentity !== null && typeof rotateIdentity !== 'function')
    || (retention !== null && typeof retention.purge !== 'function')
    || (privilegedClient !== null && typeof privilegedClient.runPrecheck !== 'function' && typeof privilegedClient.requestReboot !== 'function')
    || !logger || typeof logger.info !== 'function'
    || typeof now !== 'function') throw unavailable()

  const resumer = operationResumer ?? createOperationResumer({ stateStore, now })
  // La capacité reboot n'est déclarée que si la configuration l'ouvre
  // explicitement ; la valeur par défaut du registre reste fermée.
  const adapterRegistry = registry ?? createAdapterRegistry({
    rebootEnabled: configuration.rebootEnabled === true,
    localDeviceId,
  })

  const failure = async (operationId, adapter, action, leaseExpiresAt, reason, expectedState = null) => {
    if (expectedState !== null) {
      try {
        await stateStore.save({
          formatVersion: 1,
          operationId,
          leaseExpiresAt,
          adapter,
          action,
          state: 'failed',
          updatedAt: now().toISOString(),
        }, { expectedState })
      } catch {
        // l'échec de persistance ne remplace pas la cause première
      }
    }
    logger.info({ event: 'mlc_agent.operation_failed', reason })
    return Object.freeze({ action: 'failed', reason })
  }

  const blockIfActiveState = async () => {
    try {
      const records = await stateStore.list()
      const active = records.filter((record) => !record || !TERMINAL_STATES.has(record.state))
      if (active.length > 0) {
        for (const record of active) {
          const decision = await resumer.resume({ operationId: record.operationId })
          if (decision.action !== 'stop' && decision.action !== 'require-operator-decision') throw unavailable()
          // Un persistant post-frontière reboot est re-signalé après reconnexion,
          // mais n'est jamais ré-exécuté par l'agent.
          if (record?.kind === 'reboot' && (record.state === 'awaiting-privileged-action' || record.state === 'execution-unknown')) {
            // Une chute après acceptation privilégiée mais avant la sauvegarde
            // laisse l'état durable `awaiting-privileged-action` : la frontière
            // a pu être franchie, l'exécution est donc incertaine. On le
            // persiste puis on le signale à Centrale de façon idempotente.
            let uncertain = record.state === 'execution-unknown'
            if (!uncertain) {
              try {
                await stateStore.save(
                  { ...record, state: 'execution-unknown', updatedAt: now().toISOString() },
                  { expectedState: 'awaiting-privileged-action' },
                )
                uncertain = true
              } catch {
                // La persistance sera retentée au prochain démarrage ; ne pas
                // signaler un état non durable et ne jamais rejouer root.
                uncertain = false
              }
            }
            if (uncertain) {
              try { await operationClient.reportRebootUnknown?.({ configuration, operationId: record.operationId }) } catch {}
            }
          }
        }
        logger.info({ event: 'mlc_agent.operation_blocked' })
        return Object.freeze({ action: 'blocked', reason: 'operation-state-active' })
      }
      return null
    } catch {
      logger.info({ event: 'mlc_agent.operation_blocked' })
      return Object.freeze({ action: 'blocked', reason: 'operation-state-unavailable' })
    }
  }

  return Object.freeze({
    async runOnce() {
      if (renewalClient) {
        try {
          const outcome = await renewalClient.renewIfNeeded({ configuration })
          if (outcome?.renewed === true && rotateIdentity) {
            try {
              await rotateIdentity({ identity: outcome.identity })
              if (retention) {
                try {
                  await retention.purge()
                } catch {
                  logger.info({ event: 'mlc_agent.retention_failed' })
                }
              }
            } catch {
              logger.info({ event: 'mlc_agent.rotation_failed' })
            }
          }
        } catch {
          logger.info({ event: 'mlc_agent.renewal_failed' })
        }
      }

      const prePollBlock = await blockIfActiveState()
      if (prePollBlock) return prePollBlock

      const polled = await pollClient.poll({ configuration })
      const task = polled?.task ?? null
      if (!task) return Object.freeze({ action: 'idle' })

      let resolved
      try {
        resolved = adapterRegistry.resolveTask(task)
      } catch {
        logger.info({ event: 'mlc_agent.operation_rejected' })
        return Object.freeze({ action: 'rejected', reason: 'unsupported-adapter' })
      }

      const postPollBlock = await blockIfActiveState()
      if (postPollBlock) return postPollBlock

      const { operationId, adapter, action, leaseExpiresAt } = resolved
      // Refresh ne traverse aucune voie privilégiée ni artefact. Il est refusé
      // si l'ordre métier est expiré, puis le runtime force une lecture locale
      // daily corrélée avant de publier la preuve par le transport mTLS.
      if (action === 'refresh-daily-variables') {
        if (Date.parse(resolved.refresh.expiresAt) <= now().getTime()) {
          logger.info({ event: 'mlc_agent.operation_rejected', reason: 'refresh-expired' })
          return Object.freeze({ action: 'rejected', reason: 'refresh-expired', operationId })
        }
        return Object.freeze({ action: 'refresh-daily-variables', operationId, refresh: resolved.refresh })
      }
      // Reboot suit une voie distincte : aucun artefact, renouvellement ou
      // événement générique ne peut le faire passer pour confirmé.
      if (action === 'reboot') {
        if (!privilegedClient || typeof privilegedClient.requestReboot !== 'function') {
          logger.info({ event: 'mlc_agent.operation_rejected' })
          return Object.freeze({ action: 'rejected', reason: 'reboot-boundary-unavailable' })
        }
        // Validation locale de l'enveloppe AVANT tout état durable : le
        // deviceId de l'intention doit être l'identité locale de l'agent,
        // l'échéance future et l'enveloppe strictement conforme. Une intention
        // visant un autre appareil est rejetée sans aucune action.
        let envelope
        try {
          envelope = validateRebootTask(task, {
            enabled: configuration.rebootEnabled === true,
            deviceId: localDeviceId,
            now,
          })
        } catch (error) {
          const reason = error?.code === 'MLC_AGENT_REBOOT_EXPIRED' ? 'reboot-expired'
            : error?.code === 'MLC_AGENT_REBOOT_DISABLED' ? 'reboot-disabled'
              : 'reboot-target-mismatch'
          logger.info({ event: 'mlc_agent.operation_rejected', reason })
          return Object.freeze({ action: 'rejected', reason })
        }
        const { operationId } = envelope
        const reboot = Object.freeze({
          intentId: envelope.intentId,
          deviceId: envelope.deviceId,
          executionNonce: envelope.executionNonce,
          expiresAt: envelope.expiresAt,
          targetDigest: envelope.targetDigest,
        })
        const record = {
          formatVersion: 1,
          kind: 'reboot',
          operationId,
          intentId: reboot.intentId,
          deviceId: reboot.deviceId,
          executionNonce: reboot.executionNonce,
          expiresAt: reboot.expiresAt,
          targetDigest: reboot.targetDigest,
          leaseExpiresAt,
          adapter,
          action,
          state: 'awaiting-privileged-action',
          updatedAt: now().toISOString(),
        }
        try {
          await stateStore.save(record)
        } catch {
          logger.info({ event: 'mlc_agent.operation_failed', reason: FAILURE_REASONS.state })
          return Object.freeze({ action: 'failed', reason: FAILURE_REASONS.state })
        }
        let privilegedAccepted = false
        try {
          const result = await privilegedClient.requestReboot(Object.freeze({ operationId, ...reboot }))
          if (result?.status !== 'accepted') throw new Error('reboot-refused')
          privilegedAccepted = true
          if (typeof operationClient.reportRebootDispatched !== 'function') throw new Error('reboot-dispatch-report-unavailable')
          const dispatched = await operationClient.reportRebootDispatched({ configuration, operationId })
          if (dispatched?.operationId !== operationId || dispatched?.state !== 'dispatched') throw new Error('reboot-dispatch-report-refused')
          await stateStore.save({ ...record, state: 'dispatched', updatedAt: now().toISOString() }, { expectedState: 'awaiting-privileged-action' })
        } catch {
          if (privilegedAccepted) {
            try {
              await stateStore.save({ ...record, state: 'execution-unknown', updatedAt: now().toISOString() }, { expectedState: 'awaiting-privileged-action' })
              await operationClient.reportRebootUnknown?.({ configuration, operationId })
            } catch {
              // The durable local state is retried after reconnect; never replay root.
            }
          }
          logger.info({ event: 'mlc_agent.operation_failed', reason: 'reboot-dispatch-unknown' })
          return Object.freeze({ action: 'execution-unknown', operationId })
        }
        return Object.freeze({ action: 'dispatched', operationId })
      }
      const persist = async (state, expectedState = null) => {
        await stateStore.save({
          formatVersion: 1,
          operationId,
          leaseExpiresAt,
          adapter,
          action,
          state,
          updatedAt: now().toISOString(),
        }, { expectedState })
      }

      try {
        await persist('claimed')
      } catch (error) {
        return await failure(operationId, adapter, action, leaseExpiresAt, reasonFor(error))
      }

      try {
        await operationClient.renewLease({ configuration, operationId })
      } catch {
        return await failure(operationId, adapter, action, leaseExpiresAt, FAILURE_REASONS.lease, 'claimed')
      }

      let artifact
      try {
        artifact = await artifactClient.download({ configuration, operationId, stagingDirectory })
      } catch (error) {
        return await failure(operationId, adapter, action, leaseExpiresAt, reasonFor(error), 'claimed')
      }

      try {
        await persist('verified', 'claimed')
      } catch (error) {
        return await failure(operationId, adapter, action, leaseExpiresAt, reasonFor(error), 'claimed')
      }

      if (privilegedClient) {
        try {
          await privilegedClient.runPrecheck({
            operationId,
            artifactPath: artifact.artifactPath,
            sha256: artifact.sha256,
            leaseExpiresAt,
          })
        } catch {
          return await failure(operationId, adapter, action, leaseExpiresAt, FAILURE_REASONS.precheck, 'verified')
        }
      }

      try {
        await operationClient.reportEvent({ configuration, operationId, event: VERIFIED_EVENT })
      } catch {
        return await failure(operationId, adapter, action, leaseExpiresAt, FAILURE_REASONS.event, 'verified')
      }

      logger.info({
        event: 'mlc_agent.operation_verified',
        sha256: artifact.sha256,
        byteSize: artifact.byteSize,
      })
      return Object.freeze({ action: 'verified', operationId })
    },
  })
}
