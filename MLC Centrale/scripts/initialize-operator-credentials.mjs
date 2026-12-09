import { createOperatorCredentialStore } from '../src/operator-credential-store.mjs'

const [login] = process.argv.slice(2)
const filePath = process.env.MLC_OPERATOR_CREDENTIALS_FILE

if (!filePath || !login) {
  console.error('Usage: MLC_OPERATOR_CREDENTIALS_FILE=<chemin hors dépôt> node scripts/initialize-operator-credentials.mjs <identifiant>')
  console.error('Les deux saisies de mot de passe sont lues sur stdin, une par ligne, et ne doivent jamais être fournies en argument.')
  process.exitCode = 2
} else {
  const passwords = readPasswordConfirmation(await readStdin())
  if (!passwords) {
    console.error('Initialisation refusée : deux saisies de mot de passe sont requises.')
    process.exitCode = 2
  } else if (passwords.password !== passwords.confirmation) {
    console.error('Initialisation refusée : les deux mots de passe ne correspondent pas.')
    process.exitCode = 2
  } else {
    try {
      const store = createOperatorCredentialStore({ filePath })
      await store.setCredentials({ login, password: passwords.password })
      console.log('Identifiants opérateur initialisés dans le fichier externe configuré.')
    } catch (error) {
      console.error(`Initialisation refusée : ${error.message}`)
      process.exitCode = 1
    }
  }
}

function readPasswordConfirmation(value) {
  const entries = value.split(/\r?\n/)
  if (entries.at(-1) === '') entries.pop()
  if (entries.length !== 2) return null
  return { password: entries[0], confirmation: entries[1] }
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}
