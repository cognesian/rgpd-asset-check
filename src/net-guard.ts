// Barrera de red: decide a qué direcciones se puede conectar la descarga. Solo webs públicas por http/https;
// nunca la propia máquina, la red local, redes privadas ni direcciones especiales (p. ej. 169.254.169.254, la de
// metadatos de los proveedores cloud). Fuentes y fecha en docs/decisiones.md (paso 0.6).
import { lookup as dnsLookup, type LookupAddress, type LookupAllOptions } from 'node:dns'
import { BlockList, isIP } from 'node:net'

/** Error de dirección no permitida. El mensaje es apto para devolverlo al agente. */
export class BlockedAddressError extends Error {
  readonly code = 'BLOCKED_ADDRESS'
}

/** Rangos que nunca son una web pública (IANA special-purpose registries, IPv4 e IPv6). */
const BLOCKED = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8], // «esta red»
  ['10.0.0.0', 8], // privada
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // enlace local (incluye metadatos cloud)
  ['172.16.0.0', 12], // privada
  ['192.0.0.0', 24], // asignaciones IETF
  ['192.0.2.0', 24], // documentación
  ['192.88.99.0', 24], // 6to4 relay (obsoleto)
  ['192.168.0.0', 16], // privada
  ['198.18.0.0', 15], // pruebas de rendimiento
  ['198.51.100.0', 24], // documentación
  ['203.0.113.0', 24], // documentación
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reservada (incluye 255.255.255.255)
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv4')
}
for (const [net, prefix] of [
  ['::', 96], // sin especificar, loopback (::1) e «IPv4-compatible» obsoletas
  ['64:ff9b:1::', 48], // NAT64 de uso local
  ['100::', 64], // descarte
  ['2001::', 23], // asignaciones IETF (incluye Teredo)
  ['2001:db8::', 32], // documentación
  ['fc00::', 7], // privadas (ULA)
  ['fe80::', 10], // enlace local
  ['fec0::', 10], // site-local (obsoleta)
  ['ff00::', 8], // multicast
] as const) {
  BLOCKED.addSubnet(net, prefix, 'ipv6')
}

/** Expande una IPv6 a sus 8 grupos de 16 bits. `null` si no es válida. */
export function expandIPv6(ip: string): number[] | null {
  let s = ip.replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  // Cola IPv4 con puntos (p. ej. ::ffff:10.0.0.1) → dos grupos hexadecimales.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (v4?.[1]) {
    const parts = v4[1].split('.').map(Number)
    if (parts.some((p) => p > 255)) return null
    const [a = 0, b = 0, c = 0, d = 0] = parts
    s = `${s.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail]
  if (groups.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null
  return groups.map((g) => Number.parseInt(g, 16))
}

const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`

/** true si la IP no es de una web pública. Lo que no es una IP válida también se bloquea. */
export function isBlockedIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '')
  const family = isIP(clean)
  if (family === 4) return BLOCKED.check(clean, 'ipv4')
  if (family !== 6) return true
  // BlockList compara las IPv4 mapeadas (::ffff:a.b.c.d) con las reglas IPv4.
  if (BLOCKED.check(clean, 'ipv6')) return true
  const g = expandIPv6(clean)
  if (!g) return true
  // Prefijos que llevan una IPv4 dentro: se comprueba la IPv4 incrustada.
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
    return isBlockedIp(v4From(g[6] ?? 0, g[7] ?? 0)) // NAT64 64:ff9b::/96
  }
  if (g[0] === 0x2002) return isBlockedIp(v4From(g[1] ?? 0, g[2] ?? 0)) // 6to4 2002::/16
  return false
}

/** Nombres que siempre son locales o internos, aunque el DNS dijera otra cosa. */
function isLocalName(host: string): boolean {
  if (!host.includes('.')) return true // «localhost», «router», «intranet»…: nunca una web pública
  return /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa)$/.test(host)
}

/** Función de resolución DNS con la firma de `dns.lookup` (opción `all: true`). */
export type Resolver = (
  hostname: string,
  options: LookupAllOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void

/** Política de red. Los tests la sustituyen para poder usar un servidor en 127.0.0.1. */
export interface AddressGuard {
  isBlockedIp: (ip: string) => boolean
  resolve: Resolver
}

export const defaultGuard: AddressGuard = { isBlockedIp, resolve: dnsLookup as Resolver }

/** Nombre de host normalizado: minúsculas, sin corchetes IPv6 ni punto final. */
export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

/**
 * Comprueba una URL antes de pedirla: solo http/https, sin usuario ni contraseña, y ni IP ni nombre locales.
 * Los nombres se comprueban otra vez al resolverlos (ver `guardedLookup`).
 */
export function checkTarget(url: URL, guard: AddressGuard = defaultGuard): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlockedAddressError(`Only http and https URLs are allowed (got ${url.protocol}).`)
  }
  if (url.username || url.password) throw new BlockedAddressError('URLs with a user name or password are not allowed.')
  const host = normalizeHost(url.hostname)
  if (!host) throw new BlockedAddressError('The URL has no host.')
  if (isIP(host) !== 0) {
    if (guard.isBlockedIp(host)) {
      throw new BlockedAddressError(`${host} is a local, private or reserved address; only public websites can be checked.`)
    }
    return
  }
  if (isLocalName(host)) {
    throw new BlockedAddressError(`${host} is a local or internal name; only public websites can be checked.`)
  }
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void

/**
 * `lookup` para `http.request`: resuelve el nombre y rechaza la conexión si ALGUNA de sus direcciones no es
 * pública. La conexión usa exactamente las direcciones comprobadas, así que un DNS que cambie de respuesta entre la
 * comprobación y la conexión (DNS rebinding) no sirve para colarse.
 */
export function guardedLookup(guard: AddressGuard = defaultGuard) {
  return (hostname: string, options: { all?: boolean; family?: number | string; hints?: number }, callback: LookupCallback): void => {
    const opts: LookupAllOptions = { all: true }
    if (options.family === 4 || options.family === 6 || options.family === 0) opts.family = options.family
    if (options.hints !== undefined) opts.hints = options.hints
    guard.resolve(hostname, opts, (err, addresses) => {
      if (err) return callback(err, [])
      if (!addresses?.length) return callback(Object.assign(new Error(`No address for ${hostname}.`), { code: 'ENOTFOUND' }), [])
      const bad = addresses.find((a) => guard.isBlockedIp(a.address))
      if (bad) {
        return callback(
          new BlockedAddressError(
            `${hostname} resolves to ${bad.address}, a local, private or reserved address; only public websites can be checked.`,
          ),
          [],
        )
      }
      if (options.all) return callback(null, addresses)
      const first = addresses[0] as LookupAddress
      return callback(null, first.address, first.family)
    })
  }
}
