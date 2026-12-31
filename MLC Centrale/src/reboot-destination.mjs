// Validation autonome : Centrale ne dépend pas du produit ServerCOM.
export function isValidRebootHost(host) {
  return isValidRebootDestination(`http://${host}:1`)
}
export function isValidRebootDestination(baseUrl) {
  const match = typeof baseUrl === 'string' && /^http:\/\/((?:\d{1,3}\.){3}\d{1,3}):(\d{1,5})$/.exec(baseUrl)
  if (!match) return false
  const labels = match[1].split('.')
  const parts = labels.map(Number)
  const port = Number(match[2])
  return !parts.some((n, i) => n > 255 || String(n) !== labels[i])
    && parts[0] !== 0 && parts[0] !== 127 && parts[0] < 224
    && !(parts[0] === 169 && parts[1] === 254)
    && port >= 1 && port <= 65535 && String(port) === match[2]
}
