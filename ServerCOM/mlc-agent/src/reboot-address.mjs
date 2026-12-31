import { isIpv4Literal } from './source-address.mjs'

export function isUsableRebootAddress(value) {
  if (!isIpv4Literal(value)) return false
  const [first, second] = value.split('.').map(Number)
  return first !== 0 && first !== 127 && first < 224 && !(first === 169 && second === 254)
}
