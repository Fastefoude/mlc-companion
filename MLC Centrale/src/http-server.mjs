import { randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { createAgentPollWaiter, MAX_AGENT_POLL_WAIT_MS } from './agent-poll-waiter.mjs'
import { createConfigPullClient } from './config-pull-client.mjs'
import { serveAdminAsset } from './admin-ui.mjs'
import { encodeEnrollmentCode } from './enrollment-code.mjs'
import { isValidRebootHost } from './reboot-destination.mjs'

const SESSION_COOKIE = 'mlc_operator_session'
const MAX_JSON_BYTES = 8 * 1024
const MAX_DEVICE_REPORT_JSON_BYTES = 16 * 1024
const MAX_AGENT_EVENTS_JSON_BYTES = 110 * 1024
const MAX_AGENT_EVENTS_BATCH_SIZE = 50
const MAX_AGENT_EVENT_PAYLOAD_BYTES = 2 * 1024
const ADMIN_AGENT_EVENTS_PATH = '/api/admin/agent-events'
const AGENT_LEASE_DURATION_MS = 30_000
const AGENT_LEASE_RENEWAL_PATH = /^\/api\/agent\/v1\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/lease$/i
const AGENT_EVENT_REPORT_PATH = /^\/api\/agent\/v1\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/events$/i
const AGENT_ARTIFACT_DOWNLOAD_PATH = /^\/api\/agent\/v1\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/artifact$/i
const OPERATION_RESUME_PATH = /^\/api\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/resume$/i
const MTLS_LEASE_RENEWAL_PATH = /^\/api\/agent\/v1\/mtls\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/lease$/i
const MTLS_EVENT_REPORT_PATH = /^\/api\/agent\/v1\/mtls\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/events$/i
const MTLS_ARTIFACT_DOWNLOAD_PATH = /^\/api\/agent\/v1\/mtls\/operations\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/artifact$/i
const ENROLLMENT_INVITATION_PATH = /^\/api\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/enrollment-invitations$/i
const ENROLLMENT_REVOCATION_PATH = /^\/api\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/enrollment-revocations$/i
const ADMIN_DEVICE_PATH = /^\/api\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i
const DEVICE_REPORT_PATH = /^\/api\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/report$/i
const DEVICE_ARCHIVE_PATH = /^\/api\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/archive$/i
const DEVICE_RESTORE_PATH = /^\/api\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/restore$/i
const ADMIN_DEVICE_REBOOT_PUSH_PATH = /^\/api\/admin\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/reboot-push$/i
const ADMIN_DEVICE_CONFIG_PULL_PATH = /^\/api\/admin\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/config-pull$/i
const ADMIN_DAILY_VARIABLES_REFRESH_PATH = /^\/api\/admin\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/daily-variables\/refresh$/i
const ADMIN_DAILY_VARIABLES_REFRESH_STATUS_PATH = /^\/api\/admin\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/daily-variables\/refresh\/status$/i
const ADMIN_REALTIME_VARIABLES_PATH = /^\/api\/admin\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/realtime-variables$/i
const REBOOT_CHANNEL_TOKEN = /^[a-f0-9]{64}$/
const REBOOT_CHANNEL_BASE_URL = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/
const ENROLLMENT_INVITATION_TTL_MILLISECONDS = 15 * 60 * 1_000
const ADMIN_PAGE_LIMIT_DEFAULT = 25
const ADMIN_PAGE_LIMIT_MAXIMUM = 100

function sendJson(response, statusCode, value, headers = {}) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  })
  response.end(JSON.stringify(value))
}

function sendEmpty(response, statusCode, headers = {}) {
  response.writeHead(statusCode, { 'Cache-Control': 'no-store', ...headers })
  response.end()
}

function sessionCookie(token, ttlSeconds) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ttlSeconds}`
}

function expiredSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
}

function readCookie(request, name) {
  const value = request.headers.cookie
  if (typeof value !== 'string') return null
  for (const part of value.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 1) continue
    if (part.slice(0, separator).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(separator + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

async function readJson(request, { allowEmpty = false, maximumBytes = MAX_JSON_BYTES } = {}) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maximumBytes) throw new Error('body_too_large')
    chunks.push(chunk)
  }
  const serialized = Buffer.concat(chunks).toString('utf8')
  if (allowEmpty && serialized.length === 0) return {}
  try {
    const value = JSON.parse(serialized)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_json')
    return value
  } catch (error) {
    if (error.message === 'body_too_large') throw error
    throw new Error('invalid_json')
  }
}

function readBearerToken(request) {
  const authorization = request.headers.authorization
  if (typeof authorization !== 'string') return null
  const match = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(authorization)
  return match ? match[1] : null
}

async function authenticateAgentRequest(request, deviceIdentityRepository) {
  if (!deviceIdentityRepository) return { configured: false, device: null }
  const devicePublicId = request.headers['x-mlc-device-id']
  const token = readBearerToken(request)
  if (typeof devicePublicId !== 'string' || !token) return { configured: true, device: null }
  try {
    return { configured: true, device: await deviceIdentityRepository.authenticate({ devicePublicId, token }) }
  } catch {
    return { configured: true, device: null }
  }
}

function taskFromClaimedOperation(operation) {
  const expiresAt = operation.leaseExpiresAt instanceof Date
    ? operation.leaseExpiresAt.toISOString()
    : operation.leaseExpiresAt
  return {
    operationId: operation.id,
    lease: { expiresAt },
    adapter: operation.adapterKind,
    action: operation.action,
  }
}

function taskFromDailyRefresh(refresh) {
  return {
    operationId: refresh.requestId,
    lease: { expiresAt: refresh.expiresAt },
    adapter: 'companion-runtime',
    action: 'refresh-daily-variables',
    refresh: { requestId: refresh.requestId, deviceId: refresh.deviceId, expiresAt: refresh.expiresAt },
  }
}

function leaseOwnerForDevice(device) {
  return `device:${device.id}`
}

async function claimAgentOperation(operationRepository, device) {
  return operationRepository.claim({
    deviceId: device.id,
    leaseOwner: leaseOwnerForDevice(device),
    leaseDurationMilliseconds: AGENT_LEASE_DURATION_MS,
  })
}

async function renewAgentOperationLease(operationRepository, device, operationId) {
  return operationRepository.renewLease({
    operationId,
    deviceId: device.id,
    leaseOwner: leaseOwnerForDevice(device),
    leaseDurationMilliseconds: AGENT_LEASE_DURATION_MS,
  })
}

async function recordAgentOperationEvent(operationRepository, device, operationId, event) {
  return operationRepository.recordAgentEvent({
    operationId,
    deviceId: device.id,
    leaseOwner: leaseOwnerForDevice(device),
    ...event,
  })
}

function validAgentEvent(body) {
  const keys = Object.keys(body).sort()
  if (keys.join(',') !== 'code,message,observedVersion,percent,phase') return false
  return typeof body.phase === 'string'
    && /^[a-z][a-z0-9-]{0,63}$/.test(body.phase)
    && Number.isInteger(body.percent)
    && body.percent >= 0
    && body.percent <= 100
    && typeof body.code === 'string'
    && /^[a-z][a-z0-9.-]{0,95}$/.test(body.code)
    && typeof body.message === 'string'
    && body.message.length >= 1
    && body.message.length <= 512
    && typeof body.observedVersion === 'string'
    && body.observedVersion.length >= 1
    && body.observedVersion.length <= 160
}

function plainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function validDeviceReportJson(value, depth, state) {
  state.nodes += 1
  if (state.nodes > 1_000 || depth > 6) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 4_096
  if (Array.isArray(value)) return value.length <= 128 && value.every((item) => validDeviceReportJson(item, depth + 1, state))
  if (!plainRecord(value)) return false
  const entries = Object.entries(value)
  return entries.length <= 128 && entries.every(([key, item]) => key.length <= 128 && validDeviceReportJson(item, depth + 1, state))
}

function validIsoUtcTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false
  const milliseconds = Date.parse(value)
  return !Number.isNaN(milliseconds) && new Date(milliseconds).toISOString() === value
}

const AGENT_EVENT_TYPES = new Set([
  'main_started', 'main_stopped', 'main_failed', 'started', 'stopped',
  'enrollment_succeeded', 'enrollment_failed', 'loop_failed', 'telemetry_failed', 'reboot_executed', 'realtime_variables',
])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Secrets have common credential synonyms; this flat bounded alternation avoids backtracking hazards.
const REDACTED_PAYLOAD_KEY = /(token|code|key|path|secret|password|credential|authorization|auth|cookie|certificate)/i
const REALTIME_VARIABLES_VERSION = /^[\x20-\x7e]{1,128}$/
const TOOL_VARIABLE_KEY = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/
const TOOL_VARIABLE_SENSITIVE_KEY = /(token|code|key|secret|password|credential|authorization|auth|cookie|certificate)/i

function validToolVariable(value) {
  if (!plainRecord(value) || typeof value.key !== 'string' || !TOOL_VARIABLE_KEY.test(value.key) || TOOL_VARIABLE_SENSITIVE_KEY.test(value.key)
    || !['boolean', 'number', 'string'].includes(value.type) || !['available', 'pending', 'error'].includes(value.state)
    || !validIsoUtcTimestamp(value.readAt)
    || (value.label !== undefined && (typeof value.label !== 'string' || value.label.length > 128))
    || (value.unit !== undefined && (typeof value.unit !== 'string' || value.unit.length < 1 || value.unit.length > 32))) return false
  const metadata = []
  if (value.label !== undefined) metadata.push('label')
  if (value.unit !== undefined) metadata.push('unit')
  const keys = Object.keys(value).sort().join(',')
  if (value.state === 'available') return keys === ['key', 'readAt', 'state', 'type', 'value', ...metadata].sort().join(',') && typeof value.value === value.type
    && (value.type !== 'number' || Number.isFinite(value.value)) && (value.type !== 'string' || value.value.length <= 1024)
  if (value.state === 'pending') return keys === ['key', 'readAt', 'state', 'type', ...metadata].sort().join(',')
  return keys === ['error', 'key', 'readAt', 'state', 'type', ...metadata].sort().join(',') && typeof value.error === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value.error)
}

function validRealtimeVariablesPayload(value) {
  if (!plainRecord(value) || !validIsoUtcTimestamp(value.collectedAt) || !plainRecord(value.variables)
    || !validIsoUtcTimestamp(value.variables.systemBootedAt)) return false
  if (value.formatVersion === 1) {
    if (Object.keys(value).sort().join(',') !== 'collectedAt,formatVersion,variables') return false
    const variableKeys = Object.keys(value.variables).sort()
    if (variableKeys.join(',') !== 'companion.version,systemBootedAt' && variableKeys.join(',') !== 'systemBootedAt') return false
    return !Object.hasOwn(value.variables, 'companion.version') || (typeof value.variables['companion.version'] === 'string' && REALTIME_VARIABLES_VERSION.test(value.variables['companion.version']))
  }
  const collection = value.collection
  const validCollection = collection === undefined || (plainRecord(collection)
    && Object.keys(collection).sort().join(',') === 'completedAt,deviceId,kind,requestId'
    && collection.kind === 'daily-refresh' && typeof collection.requestId === 'string' && UUID.test(collection.requestId)
    && typeof collection.deviceId === 'string' && UUID.test(collection.deviceId)
    && validIsoUtcTimestamp(collection.completedAt))
  return value.formatVersion === 2 && ['collectedAt,formatVersion,toolVariables,variables', 'collectedAt,collection,formatVersion,toolVariables,variables'].includes(Object.keys(value).sort().join(','))
    && Object.keys(value.variables).join(',') === 'systemBootedAt'
    && validCollection
    && Array.isArray(value.toolVariables) && value.toolVariables.length <= 64 && value.toolVariables.every(validToolVariable)
    && new Set(value.toolVariables.map((item) => item.key)).size === value.toolVariables.length
}

function validAgentEventPayload(value, depth = 0) {
  if (depth > 6 || value === null || typeof value === 'boolean') return depth <= 6
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 1024
  if (Array.isArray(value)) return value.length <= 64 && value.every((item) => validAgentEventPayload(item, depth + 1))
  if (!plainRecord(value)) return false
  const entries = Object.entries(value)
  return entries.length <= 64 && entries.every(([key, item]) => key.length <= 128 && !REDACTED_PAYLOAD_KEY.test(key) && validAgentEventPayload(item, depth + 1))
}

function validAgentEventsRequest(body) {
  if (!plainRecord(body) || Object.keys(body).join(',') !== 'events' || !Array.isArray(body.events) || body.events.length < 1 || body.events.length > MAX_AGENT_EVENTS_BATCH_SIZE) return false
  return body.events.every((event) => {
    if (!plainRecord(event) || Object.keys(event).sort().join(',') !== 'eventId,occurredAt,payload,type') return false
    if (typeof event.eventId !== 'string' || !UUID.test(event.eventId) || typeof event.type !== 'string' || !AGENT_EVENT_TYPES.has(event.type) || !validIsoUtcTimestamp(event.occurredAt) || !plainRecord(event.payload) || (event.type === 'realtime_variables' ? !validRealtimeVariablesPayload(event.payload) : !validAgentEventPayload(event.payload))) return false
    try { return Buffer.byteLength(JSON.stringify(event.payload), 'utf8') <= MAX_AGENT_EVENT_PAYLOAD_BYTES } catch { return false }
  })
}

function readAgentEventsQuery(body, now) {
  if (!plainRecord(body)) return null
  const allowed = new Set(['deviceId', 'type', 'from', 'to', 'limit', 'offset'])
  if (Object.keys(body).some((name) => !allowed.has(name)) || typeof body.deviceId !== 'string' || !UUID.test(body.deviceId)) return null
  if (body.type !== undefined && (typeof body.type !== 'string' || !AGENT_EVENT_TYPES.has(body.type))) return null
  if (body.from !== undefined && !validIsoUtcTimestamp(body.from)) return null
  if (body.to !== undefined && !validIsoUtcTimestamp(body.to)) return null
  if (body.from && body.to && body.from >= body.to) return null
  const limit = body.limit === undefined ? 20 : body.limit
  const offset = body.offset === undefined ? 0 : body.offset
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) return null
  const current = now()
  const from = body.from ?? new Date(current.getTime() - 90 * 24 * 60 * 60 * 1_000).toISOString()
  return Object.freeze({ deviceId: body.deviceId, type: body.type, from, to: body.to, limit, offset })
}

function safeAgentEvent(event) {
  if (!event || typeof event !== 'object') return null
  if (typeof event.deviceId !== 'string' || typeof event.type !== 'string' || !AGENT_EVENT_TYPES.has(event.type)
    || !validIsoUtcTimestamp(event.occurredAt) || !validIsoUtcTimestamp(event.receivedAt)) return null
  const result = { deviceId: event.deviceId, type: event.type, occurredAt: event.occurredAt, receivedAt: event.receivedAt }
  if (event.type === 'realtime_variables' && Array.isArray(event.toolVariables)
    && event.toolVariables.length <= 64 && event.toolVariables.every(validToolVariable)
    && new Set(event.toolVariables.map((item) => item.key)).size === event.toolVariables.length) {
    result.toolVariables = event.toolVariables.map((item) => ({ ...item }))
  }
  return Object.freeze(result)
}

function validDeviceReport(body) {
  if (!plainRecord(body) || Object.keys(body).sort().join(',') !== 'collectedAt,errors,formatVersion,health,host,services,variables'
    || body.formatVersion !== 1 || !validIsoUtcTimestamp(body.collectedAt)
    || typeof body.host !== 'string' || !/^[\x21-\x7e]{1,253}$/.test(body.host)
    || !plainRecord(body.services) || !plainRecord(body.health) || !plainRecord(body.variables) || !Array.isArray(body.errors)) return false
  const state = { nodes: 0 }
  return validDeviceReportJson(body.services, 0, state)
    && validDeviceReportJson(body.health, 0, state)
    && validDeviceReportJson(body.variables, 0, state)
    && validDeviceReportJson(body.errors, 0, state)
}

function validResumeRequest(body) {
  if (Object.keys(body).sort().join(',') !== 'decision,evidence' || body.decision !== 'confirmed-safe-to-retry') return false
  const evidence = body.evidence
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false
  if (Object.keys(evidence).sort().join(',') !== 'observedAt,source,summary') return false
  return typeof evidence.source === 'string'
    && /^[a-z][a-z0-9-]{0,63}$/.test(evidence.source)
    && typeof evidence.observedAt === 'string'
    && evidence.observedAt.length >= 1
    && evidence.observedAt.length <= 64
    && !Number.isNaN(Date.parse(evidence.observedAt))
    && typeof evidence.summary === 'string'
    && evidence.summary.length >= 1
    && evidence.summary.length <= 512
}

function validEnrollmentReboot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (Object.keys(value).sort().join(',') !== 'baseUrl,token') return false
  if (typeof value.token !== 'string' || !REBOOT_CHANNEL_TOKEN.test(value.token)) return false
  if (typeof value.baseUrl !== 'string') return false
  const match = REBOOT_CHANNEL_BASE_URL.exec(value.baseUrl)
  if (!match) return false
  for (const part of match.slice(1, 5)) {
    const octet = Number(part)
    if (octet < 0 || octet > 255 || String(octet) !== part) return false
  }
  const port = Number(match[5])
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function validEnrollmentRequest(body) {
  const keys = Object.keys(body).sort().join(',')
  if (keys !== 'csrPem,token' && keys !== 'csrPem,reboot,token') return false
  if (typeof body.token !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(body.token)) return false
  if (typeof body.csrPem !== 'string' || body.csrPem.length < 1 || body.csrPem.length > 32 * 1024) return false
  if (keys === 'csrPem,reboot,token' && !validEnrollmentReboot(body.reboot)) return false
  return true
}

function validCertificateRenewalRequest(body) {
  return Object.keys(body).join(',') === 'csrPem'
    && typeof body.csrPem === 'string'
    && body.csrPem.length >= 1
    && body.csrPem.length <= 32 * 1024
}

function validEnrollmentRevocationRequest(body) {
  return Object.keys(body).join(',') === 'reason'
    && typeof body.reason === 'string'
    && /^[a-z][a-z0-9-]{0,63}$/.test(body.reason)
}

function validIdempotencyKey(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(value)
}

function validDeviceCreationRequest(body) {
  const keys = Object.keys(body).sort()
  if (keys.join(',') !== 'devicePublicId,displayName' && keys.join(',') !== 'displayName') return false
  if (typeof body.displayName !== 'string' || body.displayName.length < 1 || body.displayName.length > 160) return false
  return body.devicePublicId === undefined || (typeof body.devicePublicId === 'string' && body.devicePublicId.length >= 1 && body.devicePublicId.length <= 128)
}

function generatedDevicePublicId(id) {
  return `mlc-${id}`
}

function requestSession(request, sessionStore) {
  if (!sessionStore) return null
  const token = readCookie(request, SESSION_COOKIE)
  if (!token) return null
  const session = sessionStore.validate(token)
  return session.valid ? { token, ...session } : null
}

function auditActorId(login) {
  return typeof login === 'string' && /^[^\u0000-\u001f\u007f]{1,64}$/.test(login) ? login : 'unknown'
}

function requireAdministratorSession(request, response, sessionStore) {
  const session = requestSession(request, sessionStore)
  if (!session) {
    sendJson(response, 401, { error: 'session_invalide' })
    return null
  }
  if (session.role !== 'administrator') {
    sendJson(response, 403, { error: 'acces_refuse' })
    return null
  }
  return session
}

function readAdministrativePage(request) {
  const url = new URL(request.url, 'http://localhost')
  const limitText = url.searchParams.get('limit')
  const offsetText = url.searchParams.get('offset')
  const limit = limitText === null ? ADMIN_PAGE_LIMIT_DEFAULT : Number(limitText)
  const offset = offsetText === null ? 0 : Number(offsetText)
  if (!Number.isInteger(limit) || limit < 1 || limit > ADMIN_PAGE_LIMIT_MAXIMUM || !Number.isInteger(offset) || offset < 0) return null
  return { limit, offset }
}

function readAdministrativeOperationsFilter(request, page) {
  const url = new URL(request.url, 'http://localhost')
  const deviceId = url.searchParams.get('deviceId')
  const state = url.searchParams.get('state')
  if (deviceId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) return null
  if (state !== null && !/^[a-z][a-z-]{0,63}$/.test(state)) return null
  return { ...(deviceId === null ? {} : { deviceId }), ...(state === null ? {} : { state }), ...page }
}

function safeFiniteNumber(value) {
  return Number.isFinite(value) ? value : null
}

function safeState(value, allowed) {
  return typeof value === 'string' && allowed.has(value) ? value : null
}

function safeDate(value) {
  if (typeof value === 'string') return Number.isNaN(Date.parse(value)) ? null : value
  if (Object.prototype.toString.call(value) !== '[object Date]' || Number.isNaN(value.getTime())) return null
  return value.toISOString()
}

function safeIsoUtcDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null
  const milliseconds = Date.parse(value)
  return Number.isNaN(milliseconds) || new Date(milliseconds).toISOString() !== value ? null : value
}

function safeDeviceReport(report) {
  if (!plainRecord(report)) return null
  const services = {}
  if (plainRecord(report.services)) {
    for (const [name, service] of Object.entries(report.services)) {
      if (/^[A-Za-z0-9._-]{1,128}$/.test(name)) {
        const state = safeState(service?.state, new Set(['active', 'inactive', 'unknown']))
        if (state !== null) services[name] = state
      }
    }
  }
  const health = plainRecord(report.health) ? report.health : {}
  const variables = plainRecord(report.variables) ? report.variables : {}
  return {
    collectedAt: safeDate(report.collectedAt),
    receivedAt: safeDate(report.receivedAt),
    host: typeof report.host === 'string' && /^[\x21-\x7e]{1,253}$/.test(report.host) ? report.host : null,
    services,
    variables: {
      systemBootedAt: safeIsoUtcDate(variables.systemBootedAt),
    },
    health: {
      cpuPercent: safeFiniteNumber(health.cpuPercent),
      memoryPercent: safeFiniteNumber(health.memoryPercent),
      temperatureC: safeFiniteNumber(health.temperatureC),
      diskPercent: safeFiniteNumber(health.diskPercent),
      temperatureState: safeState(health.temperatureState, new Set(['ok', 'warning', 'critical', 'unavailable'])),
      overallState: safeState(health.overallState, new Set(['ok', 'warning', 'critical', 'unavailable'])),
    },
  }
}

async function audit(auditLog, createId, entry) {
  if (!auditLog) return
  await auditLog.append({ id: createId(), correlationId: null, ...entry })
}

export function createHealthServer({
  database,
  credentialStore,
  sessionStore,
  auditLog,
  operationRepository,
  deviceRepository,
  deviceIdentityRepository,
  deviceReportRepository,
  agentEventRepository,
  influxEventsRelay = null,
  influxEventsReader = null,
  artifactStore,
  enrollmentRepository,
  enrollmentCertificateService,
  certificateRenewalService,
  mtlsAuthenticator,
  tls,
  publicBaseUrl = null,
  requestRestart = null,
  requestStop = null,
  requestReconfigure = null,
  systemSettings = null,
  systemInfo = null,
  fetchFn = globalThis.fetch,
  configPullClient = null,
  dailyRefreshRepository = null,
  rebootPushTimeoutMs = 5_000,
  verifyCsrf = () => false,
  agentPollWaiter = createAgentPollWaiter(),
  sessionTtlSeconds = 3_600,
  createId = randomUUID,
  now = () => new Date(),
}) {
  const handler = async (request, response) => {
    const realtimeVariablesMatch = request.method === 'GET' ? ADMIN_REALTIME_VARIABLES_PATH.exec(request.url) : null
    if (realtimeVariablesMatch) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      if (!agentEventRepository || typeof agentEventRepository.latestRealtimeVariables !== 'function') {
        sendJson(response, 503, { error: 'variables_temps_reel_indisponibles' })
        return
      }
      try {
        const latest = await agentEventRepository.latestRealtimeVariables({ deviceId: realtimeVariablesMatch[1] })
        if (!latest) {
          sendJson(response, 200, { deviceId: realtimeVariablesMatch[1], receivedAt: null, toolVariables: [] })
          return
        }
        const payload = latest.payload
        if (!validRealtimeVariablesPayload(payload)) throw new Error('invalid realtime variables')
        sendJson(response, 200, { deviceId: realtimeVariablesMatch[1], receivedAt: latest.receivedAt, toolVariables: payload.toolVariables ?? [] })
      } catch {
        sendJson(response, 503, { error: 'variables_temps_reel_indisponibles' })
      }
      return
    }
    const dailyRefreshStatusMatch = request.method === 'GET' ? ADMIN_DAILY_VARIABLES_REFRESH_STATUS_PATH.exec(request.url) : null
    if (dailyRefreshStatusMatch) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      if (!dailyRefreshRepository || typeof dailyRefreshRepository.latest !== 'function') {
        sendJson(response, 503, { error: 'actualisation_quotidienne_indisponible' })
        return
      }
      try {
        if (typeof dailyRefreshRepository.expire === 'function') await dailyRefreshRepository.expire()
        sendJson(response, 200, await dailyRefreshRepository.latest({ deviceId: dailyRefreshStatusMatch[1] }))
      } catch {
        sendJson(response, 503, { error: 'actualisation_quotidienne_indisponible' })
      }
      return
    }
    const dailyRefreshMatch = request.method === 'POST' ? ADMIN_DAILY_VARIABLES_REFRESH_PATH.exec(request.url) : null
    if (dailyRefreshMatch) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      const csrf = request.headers['x-mlc-csrf']
      if (typeof csrf !== 'string' || !verifyCsrf({ request, session, token: csrf })) {
        sendJson(response, 403, { error: 'csrf_invalide' })
        return
      }
      if (!dailyRefreshRepository || typeof dailyRefreshRepository.request !== 'function') {
        sendJson(response, 503, { error: 'actualisation_quotidienne_indisponible' })
        return
      }
      try {
        const refresh = await dailyRefreshRepository.request({ requestId: createId(), deviceId: dailyRefreshMatch[1], requestedBy: session.login })
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'daily_variables.refresh_requested',
          objectType: 'device', objectId: dailyRefreshMatch[1], result: 'requested', metadataRedacted: {},
        })
        sendJson(response, 202, refresh)
      } catch {
        sendJson(response, 503, { error: 'actualisation_quotidienne_indisponible' })
      }
      return
    }
    const configPullMatch = request.method === 'POST' ? ADMIN_DEVICE_CONFIG_PULL_PATH.exec(request.url) : null
    if (configPullMatch) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      const csrf = request.headers['x-mlc-csrf']
      if (typeof csrf !== 'string' || !verifyCsrf({ request, session, token: csrf })) {
        sendJson(response, 403, { error: 'csrf_invalide' })
        return
      }
      if (!enrollmentRepository || typeof enrollmentRepository.getRebootChannel !== 'function') {
        sendJson(response, 503, { error: 'config_canal_indisponible' })
        return
      }
      let channel
      try { channel = await enrollmentRepository.getRebootChannel({ deviceId: configPullMatch[1] }) } catch {
        sendJson(response, 503, { error: 'config_canal_indisponible' })
        return
      }
      if (!channel) {
        sendJson(response, 409, { error: 'config_canal_absent' })
        return
      }
      try {
        await audit(auditLog, createId, { actorType: 'operator', actorId: session.login, action: 'config.pull_requested', objectType: 'device', objectId: configPullMatch[1], result: 'requested', metadataRedacted: {} })
        const client = configPullClient ?? createConfigPullClient({ fetch: fetchFn })
        const result = await client.pull(channel)
        await audit(auditLog, createId, { actorType: 'operator', actorId: session.login, action: result.ok ? 'config.pull_succeeded' : 'config.pull_failed', objectType: 'device', objectId: configPullMatch[1], result: result.ok ? 'success' : 'failure', metadataRedacted: result.ok ? { revision: result.projection.revision } : { reason: result.reason } })
        sendJson(response, result.ok ? 200 : 502, result.ok ? result : { ok: false, reason: result.reason })
      } catch {
        sendJson(response, 503, { error: 'config_pull_indisponible' })
      }
      return
    }
    // Reboot distant simple : la route admin pousse vers ServerCOM avec le
    // jeton stocké à l'enrôlement, puis renvoie le résultat brut. Pas de
    // brouillon, pas de confirmation à deux temps : un seul POST.
    const rebootPushMatch = request.method === 'POST' ? ADMIN_DEVICE_REBOOT_PUSH_PATH.exec(request.url) : null
    if (rebootPushMatch) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      const csrf = request.headers['x-mlc-csrf']
      if (typeof csrf !== 'string' || !verifyCsrf({ request, session, token: csrf })) {
        sendJson(response, 403, { error: 'csrf_invalide' })
        return
      }
      if (!enrollmentRepository || typeof enrollmentRepository.getRebootChannel !== 'function'
        || typeof fetchFn !== 'function') {
        sendJson(response, 503, { error: 'reboot_canal_indisponible' })
        return
      }
      let channel
      try {
        channel = await enrollmentRepository.getRebootChannel({ deviceId: rebootPushMatch[1] })
      } catch {
        sendJson(response, 503, { error: 'reboot_canal_indisponible' })
        return
      }
      if (!channel || typeof channel.baseUrl !== 'string' || typeof channel.token !== 'string') {
        sendJson(response, 409, { ok: false, accepted: false, error: 'reboot_canal_absent' })
        return
      }
      let servercomResponse
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), rebootPushTimeoutMs)
        try {
          servercomResponse = await fetchFn(`${channel.baseUrl}/api/reboot`, {
            method: 'POST',
            redirect: 'error',
            headers: { authorization: `Bearer ${channel.token}` },
            signal: controller.signal,
          })
        } finally {
          clearTimeout(timer)
        }
      } catch {
        sendJson(response, 502, { ok: false, accepted: false, servercomStatus: null, reason: 'reseau_indisponible' })
        return
      }
      let parsed = null
      try { parsed = await servercomResponse.json() } catch { parsed = null }
      if (servercomResponse.status === 202 && parsed?.accepted === true) {
        sendJson(response, 200, { ok: true, accepted: true, servercomStatus: 202 })
        return
      }
      sendJson(response, 502, {
        ok: false,
        accepted: false,
        servercomStatus: Number.isInteger(servercomResponse.status) ? servercomResponse.status : null,
        reason: 'refuse_par_servercom',
        servercom: parsed,
      })
      return
    }
    // Jeton CSRF auto-délivré à l'opérateur authentifié : la page admin le
    // récupère ici puis le renvoie dans x-mlc-csrf. Le jeton est lié au cookie
    // de session ; un autre porteur ne peut donc pas l'obtenir.
    if (request.method === 'GET' && request.url === '/api/admin/csrf') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      const csrfToken = typeof sessionStore?.csrf === 'function' ? sessionStore.csrf(session.token) : null
      if (typeof csrfToken !== 'string' || csrfToken.length === 0) {
        sendJson(response, 503, { error: 'csrf_indisponible' })
        return
      }
      sendJson(response, 200, { csrfToken })
      return
    }
    if (request.method === 'POST' && request.url === ADMIN_AGENT_EVENTS_PATH) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      const csrf = request.headers['x-mlc-csrf']
      if (typeof csrf !== 'string' || !verifyCsrf({ request, session, token: csrf })) {
        sendJson(response, 403, { error: 'csrf_invalide' })
        return
      }
      let body
      try { body = await readJson(request) } catch {
        sendJson(response, 400, { error: 'filtre_invalide' })
        return
      }
      const filters = readAgentEventsQuery(body, now)
      if (!filters) {
        sendJson(response, 400, { error: 'filtre_invalide' })
        return
      }
      if (!influxEventsReader || influxEventsReader.enabled !== true || typeof influxEventsReader.list !== 'function') {
        sendJson(response, 200, { source: 'disabled', items: [], page: { limit: filters.limit, offset: filters.offset, hasMore: false } })
        return
      }
      try {
        const result = await influxEventsReader.list(filters)
        const items = Array.isArray(result?.items) ? result.items.map(safeAgentEvent).filter(Boolean) : []
        sendJson(response, 200, { source: 'influx', items, page: { limit: filters.limit, offset: filters.offset, hasMore: result?.hasMore === true } })
      } catch {
        sendJson(response, 503, { error: 'influx_indisponible' })
      }
      return
    }
    if (request.method === 'GET' && serveAdminAsset(request, response)) return

    if (request.method === 'GET' && request.url === '/healthz') {
      try {
        const ready = await database.ping()
        if (!ready) {
          sendJson(response, 503, { status: 'degraded', database: 'unavailable' })
          return
        }
        sendJson(response, 200, { status: 'ok', database: 'ready' })
      } catch {
        sendJson(response, 503, { status: 'degraded', database: 'unavailable' })
      }
      return
    }

    const readInvitationMatch = request.method === 'GET' ? ENROLLMENT_INVITATION_PATH.exec(request.url) : null
    if (readInvitationMatch) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      if (!enrollmentRepository || typeof enrollmentRepository.listInvitations !== 'function') {
        sendJson(response, 503, { error: 'enrolement_non_configure' })
        return
      }
      try {
        sendJson(response, 200, { items: await enrollmentRepository.listInvitations(readInvitationMatch[1]) })
      } catch {
        sendJson(response, 503, { error: 'enrolement_indisponible' })
      }
      return
    }

    const archiveMatch = request.method === 'POST' ? DEVICE_ARCHIVE_PATH.exec(new URL(request.url, 'http://localhost').pathname) : null
    if (archiveMatch) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      const deviceId = archiveMatch[1]
      if (!deviceRepository || typeof deviceRepository.findById !== 'function'
        || !enrollmentRepository || typeof enrollmentRepository.revokeDeviceEnrollment !== 'function'
        || !operationRepository || typeof operationRepository.countActiveForDevice !== 'function'
        || typeof operationRepository.archiveDeviceWithOperationCancellation !== 'function') {
        sendJson(response, 503, { error: 'appareils_non_configures' })
        return
      }
      const archiveConfirm = new URL(request.url, 'http://localhost').searchParams.get('confirm')
      const confirmed = archiveConfirm === '1' || archiveConfirm === 'true'
      try {
        const device = await deviceRepository.findById(deviceId)
        if (!device) {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        // Confirmation préalable : sans elle, on n'arrête rien et on ne
        // journalise rien ; on rend seulement le compte à arrêter. Ce comptage
        // ne sert QU'À la décision de confirmation : il ne conditionne jamais
        // l'arrêt (une opération peut apparaître juste après).
        const active = await operationRepository.countActiveForDevice({ deviceId })
        if (active.total > 0 && !confirmed) {
          sendJson(response, 409, {
            error: 'confirmation_requise',
            operations: active.total,
            pending: active.pending,
            inProgress: active.inProgress,
          })
          return
        }
        // Révocation d'abord : un appareil archivé ne doit plus pouvoir
        // s'enrôler ni renouveler par un certificat déjà émis.
        const known = await enrollmentRepository.revokeDeviceEnrollment({
          deviceId, actorId: session.login, reason: 'device-archived',
        })
        if (!known) {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        // Arrêt de TOUTES les opérations actives ET archivage dans UNE seule
        // transaction verrouillant la ligne device : le comptage ci-dessus ne
        // conditionne jamais l'arrêt. Une opération créée après ce comptage est
        // recomptée et annulée dans la transaction, donc aucune opération
        // active déjà enregistrée ne subsiste au moment de l'archivage.
        const result = await operationRepository.archiveDeviceWithOperationCancellation({
          deviceId, reason: 'device-archived',
        })
        if (!result.found) {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        for (const operation of result.cancelled) {
          await audit(auditLog, createId, {
            actorType: 'operator', actorId: session.login,
            action: 'device.operation.cancelled', objectType: 'operation', objectId: operation.id,
            result: 'success',
            metadataRedacted: { reason: 'device-archived', previousState: operation.previousState, deviceId },
          })
        }
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'device.archive', objectType: 'device', objectId: deviceId,
          result: 'success', metadataRedacted: { operationsCancelled: result.cancelled.length },
        })
        sendJson(response, 200, result.archivedDevice ?? { id: deviceId, archived: true })
      } catch {
        sendJson(response, 503, { error: 'appareils_indisponibles' })
      }
      return
    }

    const restoreMatch = request.method === 'POST' ? DEVICE_RESTORE_PATH.exec(request.url) : null
    if (restoreMatch) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (!deviceRepository || typeof deviceRepository.restore !== 'function') {
        sendJson(response, 503, { error: 'appareils_non_configures' })
        return
      }
      try {
        const device = await deviceRepository.restore(restoreMatch[1])
        if (!device) {
          sendJson(response, 404, { error: 'appareil_non_archive' })
          return
        }
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'device.restore', objectType: 'device', objectId: restoreMatch[1],
          result: 'success', metadataRedacted: {},
        })
        sendJson(response, 200, device)
      } catch {
        sendJson(response, 503, { error: 'appareils_indisponibles' })
      }
      return
    }

    const deleteMatch = request.method === 'DELETE' ? ADMIN_DEVICE_PATH.exec(new URL(request.url, 'http://localhost').pathname) : null
    if (deleteMatch) {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (!deviceRepository || typeof deviceRepository.remove !== 'function'
        || typeof deviceRepository.countReferences !== 'function'
        || !operationRepository || typeof operationRepository.countActiveForDevice !== 'function'
        || typeof operationRepository.stopAllForDevice !== 'function') {
        sendJson(response, 503, { error: 'appareils_non_configures' })
        return
      }
      const deviceId = deleteMatch[1]
      const deleteConfirm = new URL(request.url, 'http://localhost').searchParams.get('confirm')
      const confirmed = deleteConfirm === '1' || deleteConfirm === 'true'
      try {
        const references = await deviceRepository.countReferences(deviceId)
        if (!references.found) {
          // Appareil disparu entre le refus et la confirmation : erreur propre.
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        if (references.campaignTargets > 0) {
          // Les cibles de campagne ne sont pas traitées ici : refus stable.
          sendJson(response, 409, {
            error: 'appareil_avec_historique',
            operations: references.operations,
            campaignTargets: references.campaignTargets,
          })
          return
        }
        const active = references.operations > 0
          ? await operationRepository.countActiveForDevice({ deviceId })
          : { pending: 0, inProgress: 0, total: 0 }
        if (active.total > 0 && !confirmed) {
          sendJson(response, 409, {
            error: 'confirmation_requise',
            operations: active.total,
            pending: active.pending,
            inProgress: active.inProgress,
          })
          return
        }
        // Arrêt de TOUTES les opérations liées (recomptées dans la transaction
        // pour couvrir une opération qui a démarré pendant la confirmation),
        // détail journalisé (audit) par opération annulée avec motif stable,
        // puis suppression de l'historique d'opérations pour satisfaire la
        // contrainte de clé étrangère avant la suppression de l'appareil.
        let cancelled = []
        if (references.operations > 0) {
          const stopped = await operationRepository.stopAllForDevice({
            deviceId, reason: 'device-deleted', deleteOperations: true,
          })
          cancelled = stopped.cancelled
          for (const operation of cancelled) {
            await audit(auditLog, createId, {
              actorType: 'operator', actorId: session.login,
              action: 'device.operation.cancelled', objectType: 'operation', objectId: operation.id,
              result: 'success',
              metadataRedacted: { reason: 'device-deleted', previousState: operation.previousState, deviceId },
            })
          }
        }
        const result = await deviceRepository.remove(deviceId)
        if (result.reason === 'not_found') {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        if (!result.removed) {
          sendJson(response, 409, {
            error: 'appareil_avec_historique',
            operations: result.blocking.operations,
            campaignTargets: result.blocking.campaignTargets,
          })
          return
        }
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'device.delete', objectType: 'device', objectId: deviceId,
          result: 'success', metadataRedacted: { operationsCancelled: cancelled.length },
        })
        sendJson(response, 204, null)
      } catch {
        sendJson(response, 503, { error: 'appareils_indisponibles' })
      }
      return
    }

    const readDeviceMatch = request.method === 'GET' ? ADMIN_DEVICE_PATH.exec(request.url) : null
    if (readDeviceMatch) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      if (!deviceRepository || typeof deviceRepository.findById !== 'function') {
        sendJson(response, 503, { error: 'appareils_non_configures' })
        return
      }
      try {
        const device = await deviceRepository.findById(readDeviceMatch[1])
        if (!device) {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        sendJson(response, 200, device)
      } catch {
        sendJson(response, 503, { error: 'appareils_indisponibles' })
      }
      return
    }

    const readDeviceReportMatch = request.method === 'GET' ? DEVICE_REPORT_PATH.exec(request.url) : null
    if (readDeviceReportMatch) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      if (!deviceRepository || typeof deviceRepository.findById !== 'function'
        || !deviceReportRepository || typeof deviceReportRepository.findLatestByDeviceId !== 'function') {
        sendJson(response, 503, { error: 'rapports_non_configures' })
        return
      }
      try {
        const deviceId = readDeviceReportMatch[1]
        if (!await deviceRepository.findById(deviceId)) {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        sendJson(response, 200, { report: safeDeviceReport(await deviceReportRepository.findLatestByDeviceId(deviceId)) })
      } catch {
        sendJson(response, 503, { error: 'rapports_indisponibles' })
      }
      return
    }

    if (request.method === 'GET' && request.url.startsWith('/api/devices')) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      const page = readAdministrativePage(request)
      if (!page) {
        sendJson(response, 400, { error: 'pagination_invalide' })
        return
      }
      if (!deviceRepository || typeof deviceRepository.list !== 'function') {
        sendJson(response, 503, { error: 'appareils_non_configures' })
        return
      }
      try {
        sendJson(response, 200, await deviceRepository.list({
          ...page,
          includeArchived: new URL(request.url, 'http://localhost').searchParams.get('includeArchived') === '1',
        }))
      } catch {
        sendJson(response, 503, { error: 'appareils_indisponibles' })
      }
      return
    }

    if (request.method === 'GET' && request.url.startsWith('/api/operations')) {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      const page = readAdministrativePage(request)
      const filter = page ? readAdministrativeOperationsFilter(request, page) : null
      if (!filter) {
        sendJson(response, 400, { error: 'filtre_invalide' })
        return
      }
      if (!operationRepository || typeof operationRepository.list !== 'function') {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      try {
        sendJson(response, 200, await operationRepository.list(filter))
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
      }
      return
    }

    // Adresse publique à communiquer au Pi : c'est MLC_PUBLIC_BASE_URL, jamais
    // l'origine du navigateur (qui est souvent 127.0.0.1 et en HTTP).
    if (request.method === 'GET' && request.url === '/api/enrollment-context') {
      if (!requireAdministratorSession(request, response, sessionStore)) return
      sendJson(response, 200, { publicBaseUrl: publicBaseUrl ?? null })
      return
    }

    if (request.url === '/api/devices' && request.method === 'POST') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (!deviceRepository || typeof deviceRepository.create !== 'function') {
        sendJson(response, 503, { error: 'appareils_non_configures' })
        return
      }
      const idempotencyKey = request.headers['idempotency-key']
      if (!validIdempotencyKey(idempotencyKey)) {
        sendJson(response, 400, { error: 'cle_idempotence_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validDeviceCreationRequest(body)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      const id = createId()
      let device
      try {
        device = await deviceRepository.create({
          id,
          devicePublicId: body.devicePublicId ?? generatedDevicePublicId(id),
          displayName: body.displayName,
          enrollmentState: 'pending',
          groupId: null,
          reportedVersions: {},
          idempotencyKey,
          requestedBy: session.login,
        })
      } catch (error) {
        if (error?.code === '23505' || /existe déjà|conflit/i.test(error?.message ?? '')) {
          sendJson(response, 409, { error: 'appareil_existant' })
          return
        }
        sendJson(response, 503, { error: 'appareils_indisponibles' })
        return
      }
      if (device.wasCreated !== false) {
        try {
          await audit(auditLog, createId, {
            actorType: 'operator', actorId: session.login, action: 'device.create', objectType: 'device', objectId: device.id,
            result: 'success', metadataRedacted: { devicePublicId: device.devicePublicId, enrollmentState: device.enrollmentState },
          })
        } catch {
          sendJson(response, 503, { error: 'audit_indisponible' })
          return
        }
      }
      const { wasCreated, ...publicDevice } = device
      sendJson(response, wasCreated === false ? 200 : 201, publicDevice)
      return
    }

    const enrollmentInvitationMatch = request.method === 'POST' ? ENROLLMENT_INVITATION_PATH.exec(request.url) : null
    if (enrollmentInvitationMatch) {
      const session = requestSession(request, sessionStore)
      if (!session) {
        sendJson(response, 401, { error: 'session_invalide' })
        return
      }
      if (session.role !== 'administrator') {
        sendJson(response, 403, { error: 'acces_refuse' })
        return
      }
      if (!enrollmentRepository || typeof enrollmentRepository.createInvitation !== 'function') {
        sendJson(response, 503, { error: 'enrolement_non_configure' })
        return
      }
      const idempotencyKey = request.headers['idempotency-key']
      if (!validIdempotencyKey(idempotencyKey)) {
        sendJson(response, 400, { error: 'cle_idempotence_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (Object.keys(body).length !== 0) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      const issuedAt = now()
      if (!(issuedAt instanceof Date) || Number.isNaN(issuedAt.getTime())) {
        sendJson(response, 503, { error: 'enrolement_indisponible' })
        return
      }
      let invitation
      try {
        invitation = await enrollmentRepository.createInvitation({
          id: createId(), deviceId: enrollmentInvitationMatch[1], createdBy: session.login,
          expiresAt: new Date(issuedAt.getTime() + ENROLLMENT_INVITATION_TTL_MILLISECONDS).toISOString(), idempotencyKey,
        })
      } catch {
        sendJson(response, 409, { error: 'invitation_impossible' })
        return
      }
      if (typeof invitation?.token !== 'string') {
        sendJson(response, 409, { error: 'bootstrap_deja_emis' })
        return
      }
      const caPem = typeof enrollmentCertificateService?.enrollmentCaCertificatePem === 'function'
        ? await enrollmentCertificateService.enrollmentCaCertificatePem()
        : null
      let enrollmentCode = null
      if (publicBaseUrl && typeof caPem === 'string') {
        try {
          enrollmentCode = encodeEnrollmentCode({
            centralBaseUrl: publicBaseUrl,
            token: invitation.token,
            caCertificatePem: caPem,
            allowInsecureHttp: publicBaseUrl.startsWith('http:'),
          })
        } catch {
          enrollmentCode = null
        }
      }
      sendJson(response, 201, {
        invitationId: invitation.id, deviceId: invitation.deviceId, expiresAt: invitation.expiresAt,
        bootstrapToken: invitation.token,
        enrollmentCode,
      })
      return
    }

    const enrollmentRevocationMatch = request.method === 'POST' ? ENROLLMENT_REVOCATION_PATH.exec(request.url) : null
    if (enrollmentRevocationMatch) {
      const session = requestSession(request, sessionStore)
      if (!session) {
        sendJson(response, 401, { error: 'session_invalide' })
        return
      }
      if (session.role !== 'administrator') {
        sendJson(response, 403, { error: 'acces_refuse' })
        return
      }
      if (!enrollmentRepository || typeof enrollmentRepository.revokeDeviceEnrollment !== 'function') {
        sendJson(response, 503, { error: 'enrolement_non_configure' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validEnrollmentRevocationRequest(body)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      let revoked
      try {
        revoked = await enrollmentRepository.revokeDeviceEnrollment({
          deviceId: enrollmentRevocationMatch[1], actorId: session.login, reason: body.reason,
        })
      } catch {
        sendJson(response, 503, { error: 'enrolement_indisponible' })
        return
      }
      if (!revoked) {
        sendJson(response, 404, { error: 'appareil_introuvable' })
        return
      }
      sendEmpty(response, 204)
      return
    }

    if (request.url === '/api/agent/v1/mtls/identity' && request.method === 'GET') {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      sendJson(response, 200, {
        deviceId: authenticated.device.id,
        devicePublicId: authenticated.device.devicePublicId,
      })
      return
    }

    if (request.url === '/api/agent/v1/mtls/events' && request.method === 'POST') {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      let body
      try {
        body = await readJson(request, { maximumBytes: MAX_AGENT_EVENTS_JSON_BYTES })
      } catch {
        sendJson(response, 400, { error: 'evenements_invalides' })
        return
      }
      if (!validAgentEventsRequest(body)) {
        sendJson(response, 400, { error: 'evenements_invalides' })
        return
      }
      for (const event of body.events) {
        const collection = event.type === 'realtime_variables' ? event.payload.collection : null
        if (collection && collection.deviceId !== authenticated.device.id) {
          sendJson(response, 400, { error: 'evenements_invalides' })
          return
        }
      }
      if (!agentEventRepository || typeof agentEventRepository.recordBatch !== 'function') {
        sendJson(response, 503, { error: 'evenements_indisponibles' })
        return
      }
      let result
      try {
        result = await agentEventRepository.recordBatch({ deviceId: authenticated.device.id, events: body.events })
        if (dailyRefreshRepository && typeof dailyRefreshRepository.acceptProof === 'function') {
          for (const event of body.events) {
            const collection = event.type === 'realtime_variables' ? event.payload.collection : null
            if (!collection) continue
            await dailyRefreshRepository.acceptProof({
              requestId: collection.requestId, deviceId: authenticated.device.id, completedAt: collection.completedAt,
            })
          }
        }
        const counts = new Map()
        for (const event of body.events) counts.set(event.type, (counts.get(event.type) ?? 0) + 1)
        for (const [type, count] of counts) {
          await audit(auditLog, createId, {
            actorType: 'device', actorId: authenticated.device.devicePublicId, action: 'agent.event.received',
            objectType: 'agent-event', objectId: authenticated.device.id, result: 'success',
            metadataRedacted: { deviceId: authenticated.device.id, type, count },
          })
        }
      } catch (error) {
        if (error?.code === 'AGENT_EVENT_DEVICE_UNKNOWN') {
          sendJson(response, 404, { error: 'appareil_introuvable' })
          return
        }
        sendJson(response, 503, { error: 'evenements_indisponibles' })
        return
      }
      sendJson(response, 202, { accepted: result.inserted })
      if (influxEventsRelay && typeof influxEventsRelay.relay === 'function' && Array.isArray(result.events)) {
        for (const event of result.events) {
          void Promise.resolve().then(() => influxEventsRelay.relay({ ...event, deviceId: authenticated.device.id })).catch(() => {
            void audit(auditLog, createId, {
              actorType: 'system', actorId: 'mlc-centrale', action: 'agent.event.influx_relay',
              objectType: 'agent-event', objectId: authenticated.device.id, result: 'failure',
              metadataRedacted: { category: 'influx_events_write_failed' },
            }).catch(() => {})
          })
        }
      }
      return
    }

    if (request.url === '/api/agent/v1/mtls/reboot-destination' && request.method === 'POST') {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' }); return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' }); return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) { sendJson(response, 503, { error: 'mtls_indisponible' }); return }
      if (!authenticated.device) { sendJson(response, 401, { error: 'mtls_requis' }); return }
      let body
      try { body = await readJson(request, { maximumBytes: 1024 }) } catch {
        sendJson(response, 400, { error: 'destination_invalide' }); return
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).join(',') !== 'host' || !isValidRebootHost(body.host)) {
        sendJson(response, 400, { error: 'destination_invalide' }); return
      }
      // Ne pas laisser un agent authentifié rediriger le jeton reboot vers
      // un tiers. La source est celle du socket TLS, jamais un en-tête proxy.
      const peer = request.socket?.remoteAddress?.replace(/^::ffff:/i, '')
      if (peer !== body.host) { sendJson(response, 403, { error: 'adresse_source_incoherente' }); return }
      if (!enrollmentRepository || typeof enrollmentRepository.updateRebootHost !== 'function') {
        sendJson(response, 503, { error: 'canal_indisponible' }); return
      }
      try {
        const updated = await enrollmentRepository.updateRebootHost({ deviceId: authenticated.device.id, host: body.host, identity: authenticated.identity })
        if (updated !== true) { sendJson(response, 409, { error: 'reboot_canal_absent' }); return }
      } catch { sendJson(response, 503, { error: 'canal_indisponible' }); return }
      sendEmpty(response, 204)
      return
    }

    if (request.url === '/api/agent/v1/mtls/status' && request.method === 'POST') {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      let report
      try {
        report = await readJson(request, { maximumBytes: MAX_DEVICE_REPORT_JSON_BYTES })
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: error.message === 'body_too_large' ? 'rapport_trop_volumineux' : 'rapport_invalide' })
        return
      }
      if (!validDeviceReport(report)) {
        sendJson(response, 400, { error: 'rapport_invalide' })
        return
      }
      if (!deviceReportRepository || typeof deviceReportRepository.record !== 'function') {
        sendJson(response, 503, { error: 'rapports_non_configures' })
        return
      }
      const reportId = createId()
      try {
        await deviceReportRepository.record({ id: reportId, deviceId: authenticated.device.id, report })
        await audit(auditLog, createId, {
          actorType: 'device', actorId: authenticated.device.devicePublicId, action: 'device.report.received',
          objectType: 'device-report', objectId: reportId, result: 'success',
          metadataRedacted: { formatVersion: report.formatVersion, services: Object.keys(report.services).length, variables: Object.keys(report.variables).length, errors: report.errors.length },
        })
      } catch {
        sendJson(response, 503, { error: 'rapports_indisponibles' })
        return
      }
      sendJson(response, 202, { reportId })
      return
    }

    if (request.url === '/api/agent/v1/certificates/renew' && request.method === 'POST') {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validCertificateRenewalRequest(body)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!certificateRenewalService || typeof certificateRenewalService.renew !== 'function') {
        sendJson(response, 503, { error: 'renouvellement_non_configure' })
        return
      }
      const renewedCertificate = await certificateRenewalService.renew({
        deviceId: authenticated.device.id,
        csrPem: body.csrPem,
      })
      sendJson(response, 201, renewedCertificate)
      return
    }

    if (request.url === '/api/agent/v1/enroll' && request.method === 'POST') {
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validEnrollmentRequest(body)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!enrollmentRepository || typeof enrollmentRepository.consumeInvitation !== 'function' || !enrollmentCertificateService?.issueClientCertificate) {
        sendJson(response, 503, { error: 'enrolement_non_configure' })
        return
      }
      let issuedMaterial
      let certificate
      try {
        certificate = await enrollmentRepository.consumeInvitation({
          token: body.token,
          actorId: 'enrollment-service',
          issueCertificate: async ({ deviceId }) => {
            issuedMaterial = await enrollmentCertificateService.issueClientCertificate({ deviceId, csrPem: body.csrPem })
            return { id: createId(), ...issuedMaterial }
          },
        })
      } catch {
        sendJson(response, 409, { error: 'enrolement_refuse' })
        return
      }
      if (!certificate || !issuedMaterial) {
        sendJson(response, 409, { error: 'enrolement_refuse' })
        return
      }
      // Le jeton reboot (facultatif) est enregistré par appareil. Best-effort :
      // un échec de ce canal auxiliaire ne défait pas un enrôlement réussi ni
      // ne renvoie de secret dans la réponse.
      if (body.reboot) {
        try {
          if (typeof enrollmentRepository.recordRebootChannel === 'function') {
            await enrollmentRepository.recordRebootChannel({
              deviceId: certificate.deviceId,
              token: body.reboot.token,
              baseUrl: body.reboot.baseUrl,
            })
          }
        } catch {
          // Canal reboot indisponible : l'admin verra « canal absent » au push.
        }
      }
      sendJson(response, 201, {
        certificateId: certificate.id,
        certificatePem: issuedMaterial.certificatePem,
        caCertificatePem: issuedMaterial.caCertificatePem,
        serialHex: certificate.serialHex,
        subjectAltName: certificate.subjectAltName,
        notBefore: certificate.notBefore,
        notAfter: certificate.notAfter,
      })
      return
    }

    if (request.url === '/api/agent/v1/identity' && request.method === 'GET') {
      const authenticated = await authenticateAgentRequest(request, deviceIdentityRepository)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'identite_agent_non_configuree' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'identite_agent_invalide' })
        return
      }
      sendJson(response, 200, { devicePublicId: authenticated.device.devicePublicId })
      return
    }

    const artifactDownloadMatch = request.method === 'GET' ? AGENT_ARTIFACT_DOWNLOAD_PATH.exec(request.url) : null
    if (artifactDownloadMatch) {
      const authenticated = await authenticateAgentRequest(request, deviceIdentityRepository)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'identite_agent_non_configuree' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'identite_agent_invalide' })
        return
      }
      if (!operationRepository || typeof operationRepository.authorizeArtifactDownload !== 'function' || !artifactStore?.openVerifiedReadStream) {
        sendJson(response, 503, { error: 'distribution_artefact_non_configuree' })
        return
      }
      let authorization
      try {
        authorization = await operationRepository.authorizeArtifactDownload({
          operationId: artifactDownloadMatch[1], deviceId: authenticated.device.id,
          leaseOwner: leaseOwnerForDevice(authenticated.device),
        })
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (!authorization) {
        sendJson(response, 409, { error: 'artefact_indisponible_ou_lease_invalide' })
        return
      }
      let opened
      try {
        opened = await artifactStore.openVerifiedReadStream({
          storageKey: authorization.artifact.storageKey,
          sha256: authorization.artifact.sha256,
          byteSize: authorization.artifact.byteSize,
        })
      } catch {
        sendJson(response, 503, { error: 'artefact_indisponible' })
        return
      }
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(opened.byteSize),
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="artifact-${authorization.artifact.id}"`,
        'ETag': `"${authorization.artifact.sha256}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-MLC-Artifact-SHA256': authorization.artifact.sha256,
        'X-MLC-Artifact-Version': authorization.artifact.version,
      })
      opened.stream.once('error', () => response.destroy())
      opened.stream.pipe(response)
      return
    }

    const agentEventReportMatch = request.method === 'POST' ? AGENT_EVENT_REPORT_PATH.exec(request.url) : null
    if (agentEventReportMatch) {
      const authenticated = await authenticateAgentRequest(request, deviceIdentityRepository)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'identite_agent_non_configuree' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'identite_agent_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validAgentEvent(body)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!operationRepository || typeof operationRepository.recordAgentEvent !== 'function') {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      let recorded
      try {
        recorded = await recordAgentOperationEvent(operationRepository, authenticated.device, agentEventReportMatch[1], body)
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (!recorded) {
        sendJson(response, 409, { error: 'lease_invalide_ou_expiree' })
        return
      }
      sendJson(response, 202, recorded)
      return
    }

    const leaseRenewalMatch = request.method === 'POST' ? AGENT_LEASE_RENEWAL_PATH.exec(request.url) : null
    if (leaseRenewalMatch) {
      const authenticated = await authenticateAgentRequest(request, deviceIdentityRepository)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'identite_agent_non_configuree' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'identite_agent_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request, { allowEmpty: true })
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (Object.keys(body).length !== 0) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!operationRepository || typeof operationRepository.renewLease !== 'function') {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      let renewed
      try {
        renewed = await renewAgentOperationLease(operationRepository, authenticated.device, leaseRenewalMatch[1])
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (!renewed) {
        sendJson(response, 409, { error: 'lease_invalide_ou_expiree' })
        return
      }
      const expiresAt = renewed.leaseExpiresAt instanceof Date
        ? renewed.leaseExpiresAt.toISOString()
        : renewed.leaseExpiresAt
      sendJson(response, 200, { operationId: renewed.id, lease: { expiresAt } })
      return
    }

    const mtlsArtifactDownloadMatch = request.method === 'GET' ? MTLS_ARTIFACT_DOWNLOAD_PATH.exec(request.url) : null
    if (mtlsArtifactDownloadMatch) {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!operationRepository || typeof operationRepository.authorizeArtifactDownload !== 'function' || !artifactStore?.openVerifiedReadStream) {
        sendJson(response, 503, { error: 'distribution_artefact_non_configuree' })
        return
      }
      let mtlsAuthorization
      try {
        mtlsAuthorization = await operationRepository.authorizeArtifactDownload({
          operationId: mtlsArtifactDownloadMatch[1],
          deviceId: authenticated.device.id,
          leaseOwner: leaseOwnerForDevice(authenticated.device),
        })
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (!mtlsAuthorization) {
        sendJson(response, 409, { error: 'artefact_indisponible_ou_lease_invalide' })
        return
      }
      let mtlsOpened
      try {
        mtlsOpened = await artifactStore.openVerifiedReadStream({
          storageKey: mtlsAuthorization.artifact.storageKey,
          sha256: mtlsAuthorization.artifact.sha256,
          byteSize: mtlsAuthorization.artifact.byteSize,
        })
      } catch {
        sendJson(response, 503, { error: 'artefact_indisponible' })
        return
      }
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(mtlsOpened.byteSize),
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="artifact-${mtlsAuthorization.artifact.id}"`,
        'ETag': `"${mtlsAuthorization.artifact.sha256}"`,
        'X-Content-Type-Options': 'nosniff',
        'X-MLC-Artifact-SHA256': mtlsAuthorization.artifact.sha256,
        'X-MLC-Artifact-Version': mtlsAuthorization.artifact.version,
      })
      mtlsOpened.stream.once('error', () => response.destroy())
      mtlsOpened.stream.pipe(response)
      return
    }

    const mtlsLeaseRenewalMatch = request.method === 'POST' ? MTLS_LEASE_RENEWAL_PATH.exec(request.url) : null
    if (mtlsLeaseRenewalMatch || (request.method === 'POST' && MTLS_EVENT_REPORT_PATH.test(request.url))) {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (mtlsLeaseRenewalMatch) {
        let leaseBody
        try {
          leaseBody = await readJson(request, { allowEmpty: true })
        } catch (error) {
          sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
          return
        }
        if (Object.keys(leaseBody).length !== 0) {
          sendJson(response, 400, { error: 'requete_invalide' })
          return
        }
        if (!operationRepository || typeof operationRepository.renewLease !== 'function') {
          sendJson(response, 503, { error: 'operations_non_configurees' })
          return
        }
        let renewedLease
        try {
          renewedLease = await renewAgentOperationLease(operationRepository, authenticated.device, mtlsLeaseRenewalMatch[1])
        } catch {
          sendJson(response, 503, { error: 'operations_indisponibles' })
          return
        }
        if (!renewedLease) {
          sendJson(response, 409, { error: 'lease_invalide_ou_expiree' })
          return
        }
        const leaseExpiresAt = renewedLease.leaseExpiresAt instanceof Date
          ? renewedLease.leaseExpiresAt.toISOString()
          : renewedLease.leaseExpiresAt
        sendJson(response, 200, { operationId: renewedLease.id, lease: { expiresAt: leaseExpiresAt } })
        return
      }

      const mtlsEventMatch = MTLS_EVENT_REPORT_PATH.exec(request.url)
      let eventBody
      try {
        eventBody = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validAgentEvent(eventBody)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!operationRepository || typeof operationRepository.recordAgentEvent !== 'function') {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      let recordedEvent
      try {
        recordedEvent = await recordAgentOperationEvent(operationRepository, authenticated.device, mtlsEventMatch[1], eventBody)
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (!recordedEvent) {
        sendJson(response, 409, { error: 'lease_invalide_ou_expiree' })
        return
      }
      sendJson(response, 202, recordedEvent)
      return
    }

    if (request.url === '/api/agent/v1/mtls/poll' && request.method === 'POST') {
      if (typeof request.headers.authorization === 'string') {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      if (!mtlsAuthenticator || typeof mtlsAuthenticator.authenticate !== 'function') {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      const authenticated = await mtlsAuthenticator.authenticate(request)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'mtls_indisponible' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'mtls_requis' })
        return
      }
      let pollBody
      try {
        pollBody = await readJson(request, { allowEmpty: true })
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (Object.keys(pollBody).length !== 0) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!operationRepository) {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      if (dailyRefreshRepository && typeof dailyRefreshRepository.claim === 'function') {
        let dailyRefresh
        try {
          if (typeof dailyRefreshRepository.expire === 'function') await dailyRefreshRepository.expire()
          dailyRefresh = await dailyRefreshRepository.claim({ deviceId: authenticated.device.id })
        } catch {
          sendJson(response, 503, { error: 'actualisation_quotidienne_indisponible' })
          return
        }
        if (dailyRefresh) {
          sendJson(response, 200, taskFromDailyRefresh(dailyRefresh))
          return
        }
      }
      if (typeof operationRepository.expireLeases === 'function') {
        try {
          await operationRepository.expireLeases()
        } catch {
          sendJson(response, 503, { error: 'operations_indisponibles' })
          return
        }
      }
      let claimedOperation
      try {
        claimedOperation = await claimAgentOperation(operationRepository, authenticated.device)
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (claimedOperation) {
        sendJson(response, 200, taskFromClaimedOperation(claimedOperation))
        return
      }
      sendEmpty(response, 204)
      return
    }

    if (request.url === '/api/agent/v1/poll' && request.method === 'POST') {
      const authenticated = await authenticateAgentRequest(request, deviceIdentityRepository)
      if (!authenticated.configured) {
        sendJson(response, 503, { error: 'identite_agent_non_configuree' })
        return
      }
      if (!authenticated.device) {
        sendJson(response, 401, { error: 'identite_agent_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request, { allowEmpty: true })
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      const maximumWaitMs = Number.isInteger(agentPollWaiter.maximumWaitMs)
        ? agentPollWaiter.maximumWaitMs
        : MAX_AGENT_POLL_WAIT_MS
      if (body.waitMs !== undefined && (!Number.isInteger(body.waitMs) || body.waitMs < 0 || body.waitMs > maximumWaitMs)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      if (!operationRepository) {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      if (typeof operationRepository.expireLeases === 'function') {
        try {
          await operationRepository.expireLeases()
        } catch {
          sendJson(response, 503, { error: 'operations_indisponibles' })
          return
        }
      }
      const waitMs = body.waitMs ?? maximumWaitMs
      const controller = new AbortController()
      const abort = () => controller.abort()
      request.once('aborted', abort)
      response.once('close', abort)
      const detachPollAbort = () => {
        request.off('aborted', abort)
        response.off('close', abort)
      }
      let waitPromise = null
      try {
        if (waitMs > 0) {
          waitPromise = agentPollWaiter.wait({ deviceId: authenticated.device.id, waitMs, signal: controller.signal })
        }
      } catch {
        detachPollAbort()
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      let operation
      try {
        operation = await claimAgentOperation(operationRepository, authenticated.device)
      } catch {
        controller.abort()
        await waitPromise?.catch(() => undefined)
        detachPollAbort()
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (operation) {
        controller.abort()
        await waitPromise?.catch(() => undefined)
        detachPollAbort()
        sendJson(response, 200, taskFromClaimedOperation(operation))
        return
      }
      if (!waitPromise) {
        detachPollAbort()
        sendEmpty(response, 204)
        return
      }
      let waited
      try {
        waited = await waitPromise
      } catch {
        detachPollAbort()
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      detachPollAbort()
      if (waited.aborted || response.destroyed) return
      try {
        operation = await claimAgentOperation(operationRepository, authenticated.device)
      } catch {
        sendJson(response, 503, { error: 'operations_indisponibles' })
        return
      }
      if (operation) {
        sendJson(response, 200, taskFromClaimedOperation(operation))
        return
      }
      sendEmpty(response, 204)
      return
    }

    const operationResumeMatch = request.method === 'POST' ? OPERATION_RESUME_PATH.exec(request.url) : null
    if (operationResumeMatch) {
      const session = requestSession(request, sessionStore)
      if (!session) {
        sendJson(response, 401, { error: 'session_invalide' })
        return
      }
      if (session.role !== 'administrator') {
        sendJson(response, 403, { error: 'acces_refuse' })
        return
      }
      if (!operationRepository || typeof operationRepository.resumeExpired !== 'function') {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      const idempotencyKey = request.headers['idempotency-key']
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0 || idempotencyKey.length > 160) {
        sendJson(response, 400, { error: 'cle_idempotence_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      if (!validResumeRequest(body)) {
        sendJson(response, 400, { error: 'requete_invalide' })
        return
      }
      let operation
      try {
        operation = await operationRepository.resumeExpired({
          id: createId(), sourceOperationId: operationResumeMatch[1], idempotencyKey,
          requestedBy: session.login, decision: body.decision, evidence: body.evidence,
        })
      } catch (error) {
        if (/opération active existe/.test(error.message)) {
          sendJson(response, 409, { error: 'operation_active_existante' })
          return
        }
        sendJson(response, 400, { error: 'reprise_invalide' })
        return
      }
      if (!operation) {
        sendJson(response, 409, { error: 'reprise_impossible' })
        return
      }
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'operation.resume',
          objectType: 'operation', objectId: operationResumeMatch[1], result: 'success',
          metadataRedacted: {
            resumedOperationId: operation.id, decision: body.decision, evidenceSource: body.evidence.source,
          },
        })
      } catch {
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      if (operation.wasCreated === true && typeof agentPollWaiter.wake === 'function') {
        try {
          agentPollWaiter.wake(operation.deviceId)
        } catch {
          // Le réveil est une optimisation locale ; la reprise reste persistée et le prochain poll la réclamera.
        }
      }
      const { wasCreated, ...publicOperation } = operation
      sendJson(response, 201, publicOperation)
      return
    }

    if (request.url === '/api/operations' && request.method === 'POST') {
      const session = requestSession(request, sessionStore)
      if (!session) {
        sendJson(response, 401, { error: 'session_invalide' })
        return
      }
      if (session.role !== 'administrator') {
        sendJson(response, 403, { error: 'acces_refuse' })
        return
      }
      if (!operationRepository) {
        sendJson(response, 503, { error: 'operations_non_configurees' })
        return
      }
      const idempotencyKey = request.headers['idempotency-key']
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0 || idempotencyKey.length > 160) {
        sendJson(response, 400, { error: 'cle_idempotence_invalide' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      let operation
      try {
        operation = await operationRepository.create({
          id: createId(),
          deviceId: body.deviceId,
          adapterKind: body.adapterKind,
          action: body.action,
          artifactId: body.artifactId ?? null,
          idempotencyKey,
          requestedBy: session.login,
        })
      } catch (error) {
        if (/opération active existe/.test(error.message)) {
          sendJson(response, 409, { error: 'operation_active_existante' })
          return
        }
        sendJson(response, 400, { error: 'operation_invalide' })
        return
      }
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'operation.create',
          objectType: 'operation', objectId: operation.id, result: 'success',
          metadataRedacted: { deviceId: operation.deviceId, adapterKind: operation.adapterKind, action: operation.action },
        })
      } catch {
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      if (operation.wasCreated === true && typeof agentPollWaiter.wake === 'function') {
        try {
          agentPollWaiter.wake(operation.deviceId)
        } catch {
          // Le réveil est une optimisation locale ; l'opération reste persistée et le prochain poll la réclamera.
        }
      }
      const { wasCreated, ...publicOperation } = operation
      sendJson(response, 201, publicOperation)
      return
    }

    if (request.url === '/api/system' && request.method === 'GET') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      sendJson(response, 200, {
        port: systemInfo?.port ?? null,
        host: systemInfo?.host ?? null,
        restartSchedule: systemInfo?.restartSchedule ?? 'off',
        restartTime: systemInfo?.restartTime ?? '03:00',
        restartSupported: typeof requestRestart === 'function',
        stopSupported: typeof requestStop === 'function',
        settingsSupported: systemSettings !== null,
      })
      return
    }

    if (request.url === '/api/system/stop' && request.method === 'POST') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (typeof requestStop !== 'function') {
        sendJson(response, 501, { error: 'arret_non_supporte' })
        return
      }
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'system.stop',
          objectType: 'system', objectId: 'central', result: 'success', metadataRedacted: {},
        })
      } catch {
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      sendJson(response, 202, { stopping: true })
      requestStop()
      return
    }

    if (request.url === '/api/system/settings' && request.method === 'POST') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (!systemSettings || typeof systemSettings.write !== 'function') {
        sendJson(response, 501, { error: 'reglages_non_supportes' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      const updates = {}
      const changed = []

      if (body?.port !== undefined) {
        const port = Number(body.port)
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          sendJson(response, 400, { error: 'port_invalide', minimum: 1024, maximum: 65535 })
          return
        }
        if (port !== systemInfo?.port) {
          updates.MLC_HTTP_PORT = String(port)
          // L'origine publique porte le port : sans mise à jour, les codes
          // d'enrôlement continueraient de désigner l'ancien.
          if (systemInfo?.publicBaseUrl) {
            const origin = new URL(systemInfo.publicBaseUrl)
            origin.port = String(port)
            updates.MLC_PUBLIC_BASE_URL = origin.origin
          }
          changed.push('port')
        }
      }

      if (body?.restartSchedule !== undefined) {
        if (!['off', 'weekly', 'monthly'].includes(body.restartSchedule)) {
          sendJson(response, 400, { error: 'planification_invalide' })
          return
        }
        if (body.restartSchedule !== (systemInfo?.restartSchedule ?? 'off')) {
          updates.MLC_RESTART_SCHEDULE = body.restartSchedule
          changed.push('restartSchedule')
        }
      }

      if (body?.restartTime !== undefined) {
        if (typeof body.restartTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.restartTime)) {
          sendJson(response, 400, { error: 'heure_invalide' })
          return
        }
        if (body.restartTime !== (systemInfo?.restartTime ?? '03:00')) {
          updates.MLC_RESTART_TIME = body.restartTime
          changed.push('restartTime')
        }
      }

      if (changed.length === 0) {
        sendJson(response, 200, { changed: [], restartRequired: false })
        return
      }

      try {
        await systemSettings.write(updates)
      } catch {
        sendJson(response, 503, { error: 'reglages_indisponibles' })
        return
      }
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'system.settings.updated',
          objectType: 'system', objectId: 'central', result: 'success',
          metadataRedacted: { changed },
        })
      } catch {
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      // Le lanceur ne relit dev.env qu'au démarrage : on demande une
      // reconfiguration pour que le nouveau port soit réellement appliqué.
      sendJson(response, 200, { changed, restartRequired: true })
      if (typeof requestReconfigure === 'function') requestReconfigure()
      return
    }

    if (request.url === '/api/system/restart' && request.method === 'POST') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (typeof requestRestart !== 'function') {
        sendJson(response, 501, { error: 'redemarrage_non_supporte' })
        return
      }
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'system.restart',
          objectType: 'system', objectId: 'central', result: 'success', metadataRedacted: {},
        })
      } catch {
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      // Répondre avant de sortir : sinon le navigateur voit une connexion coupée.
      sendJson(response, 202, { restarting: true })
      requestRestart()
      return
    }

    if (request.url === '/api/operator/credentials' && request.method === 'POST') {
      const session = requireAdministratorSession(request, response, sessionStore)
      if (!session) return
      if (!credentialStore || typeof credentialStore.setCredentials !== 'function') {
        sendJson(response, 503, { error: 'identifiants_non_configurees' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      const currentPassword = body?.currentPassword
      const nextLogin = body?.login === undefined ? undefined : String(body.login).trim()
      const nextPassword = typeof body?.password === 'string' ? body.password : undefined
      if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
        sendJson(response, 400, { error: 'mot_de_passe_actuel_requis' })
        return
      }
      if (nextLogin === undefined && nextPassword === undefined) {
        sendJson(response, 400, { error: 'aucun_changement' })
        return
      }
      if (nextLogin !== undefined && !/^[A-Za-z0-9._-]{1,64}$/.test(nextLogin)) {
        sendJson(response, 400, { error: 'identifiant_invalide' })
        return
      }
      if (nextPassword !== undefined && (nextPassword.length < 12 || nextPassword.length > 200)) {
        sendJson(response, 400, { error: 'mot_de_passe_invalide', minimum: 12 })
        return
      }
      try {
        if (!await credentialStore.verifyPassword(currentPassword)) {
          await audit(auditLog, createId, {
            actorType: 'operator', actorId: session.login, action: 'operator.credentials.updated',
            objectType: 'operator', objectId: session.login, result: 'denied', metadataRedacted: {},
          }).catch(() => {})
          sendJson(response, 401, { error: 'mot_de_passe_actuel_invalide' })
          return
        }
        await credentialStore.setCredentials({
          login: nextLogin ?? session.login,
          password: nextPassword ?? currentPassword,
        })
      } catch {
        sendJson(response, 503, { error: 'identifiants_indisponibles' })
        return
      }
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: session.login, action: 'operator.credentials.updated',
          objectType: 'operator', objectId: nextLogin ?? session.login, result: 'success',
          metadataRedacted: { loginChanged: nextLogin !== undefined, passwordChanged: nextPassword !== undefined },
        })
      } catch {
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      sendJson(response, 200, { login: nextLogin ?? session.login, passwordChanged: nextPassword !== undefined })
      return
    }

    if (request.url === '/api/operator/session' && request.method === 'POST') {
      if (!credentialStore || !sessionStore) {
        sendJson(response, 503, { error: 'authentification_non_configuree' })
        return
      }
      let body
      try {
        body = await readJson(request)
      } catch (error) {
        sendJson(response, error.message === 'body_too_large' ? 413 : 400, { error: 'requete_invalide' })
        return
      }
      const login = typeof body.login === 'string' ? body.login : ''
      const password = typeof body.password === 'string' ? body.password : ''
      const actorId = auditActorId(login)
      const accepted = await credentialStore.authenticate({ login, password })
      if (!accepted) {
        try {
          await audit(auditLog, createId, {
            actorType: 'operator', actorId, action: 'operator.login.failed',
            objectType: 'operator-session', objectId: actorId, result: 'denied', metadataRedacted: {},
          })
        } catch {
          sendJson(response, 503, { error: 'audit_indisponible' })
          return
        }
        sendJson(response, 401, { error: 'identifiants_invalides' })
        return
      }

      const role = 'administrator'
      const token = sessionStore.create({ login, role })
      try {
        await audit(auditLog, createId, {
          actorType: 'operator', actorId: login, action: 'operator.login.succeeded',
          objectType: 'operator-session', objectId: login, result: 'success', metadataRedacted: { role },
        })
      } catch {
        sessionStore.revoke(token)
        sendJson(response, 503, { error: 'audit_indisponible' })
        return
      }
      sendJson(response, 201, { login, role }, { 'Set-Cookie': sessionCookie(token, sessionTtlSeconds) })
      return
    }

    if (request.url === '/api/operator/session' && request.method === 'GET') {
      const session = requestSession(request, sessionStore)
      if (!session) {
        sendJson(response, 401, { error: 'session_invalide' })
        return
      }
      sendJson(response, 200, { login: session.login, role: session.role })
      return
    }

    if (request.url === '/api/operator/session' && request.method === 'DELETE') {
      const session = requestSession(request, sessionStore)
      if (session) {
        sessionStore.revoke(session.token)
        try {
          await audit(auditLog, createId, {
            actorType: 'operator', actorId: session.login, action: 'operator.logout',
            objectType: 'operator-session', objectId: session.login, result: 'success', metadataRedacted: { role: session.role },
          })
        } catch {
          sendJson(response, 503, { error: 'audit_indisponible' })
          return
        }
      }
      sendEmpty(response, 204, { 'Set-Cookie': expiredSessionCookie() })
      return
    }

    response.writeHead(404)
    response.end()
  }
  if (!tls) return http.createServer(handler)
  return https.createServer({
    key: tls.key,
    cert: tls.cert,
    ca: tls.ca,
    requestCert: true,
    rejectUnauthorized: false,
    minVersion: 'TLSv1.3',
  }, handler)
}
