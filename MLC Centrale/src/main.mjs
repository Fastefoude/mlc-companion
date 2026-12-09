import { createApplication, startApplication, stopApplication } from './application.mjs'

const application = createApplication()
await startApplication({ application })

console.log(`MLC Centrale écoute sur ${application.config.protocol}://${application.config.httpHost}:${application.config.httpPort}`)

let stopping = false
async function stop(signal) {
  if (stopping) return
  stopping = true
  console.log(`Arrêt de MLC Centrale demandé par ${signal}.`)
  try {
    await stopApplication({ application })
  } catch (error) {
    console.error('Arrêt de MLC Centrale en échec.', error)
    process.exitCode = 1
  }
}

process.once('SIGINT', () => { void stop('SIGINT') })
process.once('SIGTERM', () => { void stop('SIGTERM') })
