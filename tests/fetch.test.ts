// Tests de la descarga segura de rgpd-asset-check. Usan un servidor local en 127.0.0.1 con una política de red
// de prueba que permite SOLO esa dirección exacta; todo lo demás local o privado sigue bloqueado. Sin Internet.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fetchPage, fetchScript, type FetchPageError } from '../src/fetch-page.js'
import {
  checkTarget,
  defaultGuard,
  expandIPv6,
  isBlockedIp,
  type AddressGuard,
  type Resolver,
} from '../src/net-guard.js'

describe('rgpd-asset-check · direcciones bloqueadas', () => {
  it('bloquea loopback, privadas, enlace local, CGNAT, reservadas y sus formas IPv6', () => {
    for (const ip of [
      '127.0.0.1', '127.8.9.10', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
      '::1', '::', 'fe80::1', 'fd00::1', 'fc12::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:a00:1', '[::ffff:192.168.0.1]',
      '64:ff9b::a00:1', '2002:c0a8:101::1', '2001:db8::1', 'no-es-una-ip',
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true)
    }
  })

  it('deja pasar direcciones públicas', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.215.14', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808']) {
      expect(isBlockedIp(ip), ip).toBe(false)
    }
  })

  it('expande IPv6', () => {
    expect(expandIPv6('::1')).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
    expect(expandIPv6('::ffff:10.0.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0a00, 0x0001])
    expect(expandIPv6('1:2:3:4:5:6:7:8:9')).toBeNull()
  })

  it('rechaza esquemas, credenciales, nombres locales e IP disfrazadas antes de conectar', () => {
    for (const u of [
      'ftp://example.com/', 'file:///etc/passwd', 'http://user:pw@example.com/', 'http://localhost/', 'http://LOCALHOST./',
      'http://intranet/', 'http://printer.local/', 'http://api.internal/', 'http://2130706433/', 'http://0x7f.1/',
      'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://10.1.2.3:8080/',
    ]) {
      expect(() => checkTarget(new URL(u)), u).toThrow()
    }
    expect(() => checkTarget(new URL('https://www.example.com/'))).not.toThrow()
  })
})

describe('rgpd-asset-check · descarga', () => {
  let server: http.Server
  let port = 0
  const base = () => `http://127.0.0.1:${port}`

  /** Solo 127.0.0.1 exacto queda permitido; el resto, como en producción. */
  const testGuard = (resolve: Resolver = defaultGuard.resolve): AddressGuard => ({
    isBlockedIp: (ip) => ip !== '127.0.0.1' && isBlockedIp(ip),
    resolve,
  })
  /** DNS falso: cada nombre resuelve a la IP indicada. */
  const fakeDns =
    (table: Record<string, string>): Resolver =>
    (hostname, _opts, cb) => {
      const ip = table[hostname]
      if (!ip) return cb(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }), [])
      cb(null, [{ address: ip, family: ip.includes(':') ? 6 : 4 }])
    }

  const fail = (p: Promise<unknown>) => p.then(() => { throw new Error('debería fallar') }, (e: FetchPageError) => e)

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const path = req.url ?? '/'
      if (path === '/page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=X">')
      } else if (path === '/container.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=UTF-8', 'content-encoding': 'gzip' })
        res.end(zlib.gzipSync('var data = {"resource":{"tags":[]}};'))
      } else if (path === '/gzip') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
        res.end(zlib.gzipSync('<p>comprimida</p>'))
      } else if (path === '/bomb') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
        res.end(zlib.gzipSync(Buffer.alloc(2_000_000, 'a')))
      } else if (path === '/big') {
        res.writeHead(200, { 'content-type': 'text/html' }) // sin content-length: se corta al leer
        for (let i = 0; i < 20; i++) res.write(Buffer.alloc(100_000, 'b'))
        res.end()
      } else if (path === '/declared-big') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-length': '999999999' })
        res.end('x')
      } else if (path === '/slow') {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.write('<p>')
        // nunca termina
      } else if (path === '/pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf' })
        res.end('%PDF')
      } else if (path === '/missing') {
        res.writeHead(404, { 'content-type': 'text/html' })
        res.end('no')
      } else if (path.startsWith('/redirect?to=')) {
        res.writeHead(302, { location: decodeURIComponent(path.slice('/redirect?to='.length)) })
        res.end()
      } else if (path.startsWith('/loop')) {
        res.writeHead(301, { location: `/loop${path.length}` })
        res.end()
      } else {
        res.writeHead(500)
        res.end()
      }
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  it('descarga el HTML y sigue redirecciones permitidas', async () => {
    const p = await fetchPage(`${base()}/redirect?to=${encodeURIComponent('/page')}`, { guard: testGuard() })
    expect(p.finalUrl).toBe(`${base()}/page`)
    expect(p.redirects).toEqual([`${base()}/page`])
    expect(p.html).toContain('fonts.googleapis.com')
  })

  it('descarga scripts como texto con las mismas protecciones (y solo JavaScript)', async () => {
    const js = await fetchScript(`${base()}/redirect?to=${encodeURIComponent('/container.js')}`, { guard: testGuard() })
    expect(js.text).toBe('var data = {"resource":{"tags":[]}};')
    expect(js.redirects).toEqual([`${base()}/container.js`])
    expect((await fail(fetchScript(`${base()}/page`, { guard: testGuard() }))).code).toBe('NOT_JAVASCRIPT')
    expect((await fail(fetchScript(`${base()}/container.js`))).code).toBe('BLOCKED_ADDRESS')
    expect((await fail(fetchScript(`${base()}/container.js`, { guard: testGuard(), maxBytes: 10 }))).code).toBe('TOO_LARGE')
  })

  it('descomprime gzip', async () => {
    const p = await fetchPage(`${base()}/gzip`, { guard: testGuard() })
    expect(p.html).toBe('<p>comprimida</p>')
  })

  it('con la política real, ni siquiera 127.0.0.1 está permitido', async () => {
    const e = await fail(fetchPage(`${base()}/page`))
    expect(e.code).toBe('BLOCKED_ADDRESS')
  })

  it('no sigue redirecciones a direcciones locales, privadas o de metadatos', async () => {
    for (const to of [
      `http://127.0.0.2:${port}/page`,
      `http://localhost:${port}/page`,
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'file:///etc/passwd',
    ]) {
      const e = await fail(fetchPage(`${base()}/redirect?to=${encodeURIComponent(to)}`, { guard: testGuard() }))
      expect(e.code, to).toBe('BLOCKED_ADDRESS')
    }
  })

  it('comprueba la IP real tras el DNS (un nombre público que apunta a una IP privada se bloquea)', async () => {
    const dns = fakeDns({ 'intranet-trap.example.com': '192.168.1.10', 'ok.example.com': '127.0.0.1' })
    const trap = await fail(fetchPage(`${base()}/redirect?to=${encodeURIComponent('http://intranet-trap.example.com/')}`, { guard: testGuard(dns) }))
    expect(trap.code).toBe('BLOCKED_ADDRESS')
    expect(trap.message).toContain('192.168.1.10')
    // Y la conexión usa la IP comprobada: ok.example.com llega a nuestro servidor de 127.0.0.1.
    const ok = await fetchPage(`http://ok.example.com:${port}/page`, { guard: testGuard(dns) })
    expect(ok.html).toContain('fonts.googleapis.com')
  })

  it('limita el número de redirecciones', async () => {
    const e = await fail(fetchPage(`${base()}/loop`, { guard: testGuard(), maxRedirects: 3 }))
    expect(e.code).toBe('TOO_MANY_REDIRECTS')
  })

  it('limita el tamaño (declarado, real y descomprimido)', async () => {
    for (const path of ['/declared-big', '/big', '/bomb']) {
      const e = await fail(fetchPage(`${base()}${path}`, { guard: testGuard(), maxBytes: 1_000_000 }))
      expect(e.code, path).toBe('TOO_LARGE')
    }
  })

  it('limita el tiempo', async () => {
    const e = await fail(fetchPage(`${base()}/slow`, { guard: testGuard(), timeoutMs: 300 }))
    expect(e.code).toBe('TIMEOUT')
  })

  it('rechaza lo que no es HTML y las respuestas de error', async () => {
    expect((await fail(fetchPage(`${base()}/pdf`, { guard: testGuard() }))).code).toBe('NOT_HTML')
    expect((await fail(fetchPage(`${base()}/missing`, { guard: testGuard() }))).code).toBe('HTTP_STATUS')
    expect((await fail(fetchPage('no es una url'))).code).toBe('INVALID_URL')
  })
})
