// Descarga segura del HTML de una página (y de scripts como texto, p. ej. contenedores de GTM). Solo http/https,
// con tiempo máximo y tamaño máximo, siguiendo redirecciones a mano (cada salto se vuelve a comprobar) y sin
// ejecutar nada: solo se lee el texto.
// Se usa `node:http`/`node:https` (y no `fetch`) para poder comprobar la IP real antes de conectar (`lookup`).
import http from 'node:http'
import https from 'node:https'
import type { Readable } from 'node:stream'
import zlib from 'node:zlib'
import { BlockedAddressError, checkTarget, defaultGuard, guardedLookup, type AddressGuard } from './net-guard.js'

export const DEFAULTS = {
  /** Tiempo máximo de toda la descarga, redirecciones incluidas. */
  timeoutMs: 15_000,
  /** Tamaño máximo del HTML (ya descomprimido). */
  maxBytes: 5 * 1024 * 1024,
  maxRedirects: 5,
  userAgent: 'rgpd-asset-check/0.3 (GDPR external-resource check; +https://github.com/cognesian/rgpd-asset-check)',
} as const

export interface FetchOptions {
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
  /** Para tests: política de direcciones. */
  guard?: AddressGuard
}

export interface FetchedPage {
  requestedUrl: string
  /** URL final tras las redirecciones: es la base para resolver las rutas relativas. */
  finalUrl: string
  status: number
  html: string
  bytes: number
  redirects: string[]
}

export type FetchErrorCode =
  | 'INVALID_URL'
  | 'BLOCKED_ADDRESS'
  | 'TIMEOUT'
  | 'TOO_LARGE'
  | 'TOO_MANY_REDIRECTS'
  | 'HTTP_STATUS'
  | 'NOT_HTML'
  | 'NOT_JAVASCRIPT'
  | 'NETWORK'

/** Error de descarga con un código estable y un mensaje apto para el agente. */
export class FetchPageError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    message: string,
  ) {
    super(message)
  }
}

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml'])

/** Tipos MIME de JavaScript (WHATWG «JavaScript MIME type essence match»), para descargar scripts como texto. */
const JS_TYPES = new Set([
  'application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
  'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
  'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript',
  'text/x-ecmascript', 'text/x-javascript',
])

/** Qué se espera descargar: cabecera Accept, tipos admitidos y error si llega otra cosa. */
interface Expected {
  accept: string
  types: ReadonlySet<string>
  wrongType: FetchErrorCode
  wrongTypeMessage: (mime: string) => string
}

const EXPECT_HTML: Expected = {
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
  types: HTML_TYPES,
  wrongType: 'NOT_HTML',
  wrongTypeMessage: (mime) => `The URL is not an HTML page (content type ${mime}).`,
}

const EXPECT_JS: Expected = {
  accept: 'application/javascript,text/javascript;q=0.9,*/*;q=0.1',
  types: JS_TYPES,
  wrongType: 'NOT_JAVASCRIPT',
  wrongTypeMessage: (mime) => `The URL is not a JavaScript file (content type ${mime}).`,
}

/** Hace una petición GET y devuelve la respuesta sin leer el cuerpo. Nunca sigue redirecciones por sí sola. */
function requestOnce(url: URL, guard: AddressGuard, signal: AbortSignal, accept: string): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.request(
      url,
      {
        method: 'GET',
        headers: {
          'user-agent': DEFAULTS.userAgent,
          accept,
          'accept-encoding': 'gzip, deflate, br',
        },
        // Resolución DNS vigilada: la conexión solo va a direcciones públicas comprobadas.
        lookup: guardedLookup(guard) as never,
        // Agente propio por petición: ninguna conexión reutilizada se salta la comprobación.
        agent: false,
        signal,
      },
      resolve,
    )
    req.on('error', reject)
    req.end()
  })
}

/** Lee el cuerpo descomprimido, cortando en cuanto pase del máximo (también protege de «bombas» gzip). */
async function readBody(res: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const encoding = String(res.headers['content-encoding'] ?? 'identity').trim().toLowerCase()
  let stream: Readable = res
  if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip())
  else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate())
  else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress())
  else if (encoding !== 'identity' && encoding !== '') {
    res.destroy()
    throw new FetchPageError('NETWORK', `The server used an unsupported content encoding (${encoding}).`)
  }
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of stream) {
      const buf = chunk as Buffer
      total += buf.length
      if (total > maxBytes) {
        throw new FetchPageError('TOO_LARGE', `The page is larger than the ${maxBytes} byte limit; it was not analyzed.`)
      }
      chunks.push(buf)
    }
  } finally {
    if (stream !== res) stream.destroy()
    res.destroy()
  }
  return Buffer.concat(chunks)
}

/** Texto a partir de los bytes, con el `charset` de la cabecera si Node lo conoce; si no, UTF-8. */
function decode(body: Buffer, contentType: string): string {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1]
  if (charset) {
    try {
      return new TextDecoder(charset).decode(body)
    } catch {
      // Etiqueta desconocida: se usa UTF-8. Las direcciones de los recursos son ASCII y no se ven afectadas.
    }
  }
  return new TextDecoder('utf-8').decode(body)
}

/** Convierte cualquier fallo en un FetchPageError legible. */
function toFetchError(e: unknown, signal: AbortSignal, timeoutMs: number): FetchPageError {
  if (e instanceof FetchPageError) return e
  if (e instanceof BlockedAddressError) return new FetchPageError('BLOCKED_ADDRESS', e.message)
  if (signal.aborted) return new FetchPageError('TIMEOUT', `The page did not finish loading within ${timeoutMs / 1000} s.`)
  const code = (e as { code?: string }).code
  const msg = e instanceof Error ? e.message : String(e)
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new FetchPageError('NETWORK', `The domain could not be resolved (${code}).`)
  return new FetchPageError('NETWORK', `Could not download the page: ${code ?? msg}.`)
}

/**
 * Descarga el HTML de una página pública. Lanza `FetchPageError` si la URL no es http/https, apunta (o redirige) a
 * una dirección local, privada o reservada, tarda demasiado, pesa demasiado, no es HTML o el servidor responde con
 * error.
 */
export async function fetchPage(input: string, opts: FetchOptions = {}): Promise<FetchedPage> {
  const r = await fetchText(input, opts, EXPECT_HTML)
  return { requestedUrl: input, finalUrl: r.finalUrl, status: r.status, html: r.text, bytes: r.bytes, redirects: r.redirects }
}

export interface FetchedScript {
  requestedUrl: string
  finalUrl: string
  status: number
  /** Código fuente como texto. Nunca se ejecuta. */
  text: string
  bytes: number
  redirects: string[]
}

/**
 * Descarga un archivo JavaScript como texto, con las mismas protecciones que `fetchPage` (direcciones, tiempo,
 * tamaño, redirecciones). Solo se lee: nunca se ejecuta.
 */
export async function fetchScript(input: string, opts: FetchOptions = {}): Promise<FetchedScript> {
  const r = await fetchText(input, opts, EXPECT_JS)
  return { requestedUrl: input, ...r }
}

async function fetchText(
  input: string,
  opts: FetchOptions,
  expected: Expected,
): Promise<{ finalUrl: string; status: number; text: string; bytes: number; redirects: string[] }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULTS.timeoutMs
  const maxBytes = opts.maxBytes ?? DEFAULTS.maxBytes
  const maxRedirects = opts.maxRedirects ?? DEFAULTS.maxRedirects
  const guard = opts.guard ?? defaultGuard

  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new FetchPageError('INVALID_URL', 'The URL is not valid.')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const redirects: string[] = []
  try {
    for (;;) {
      checkTarget(url, guard)
      const res = await requestOnce(url, guard, controller.signal, expected.accept)
      const status = res.statusCode ?? 0

      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy()
        if (redirects.length >= maxRedirects) {
          throw new FetchPageError('TOO_MANY_REDIRECTS', `More than ${maxRedirects} redirects; the page was not analyzed.`)
        }
        let next: URL
        try {
          next = new URL(res.headers.location, url)
        } catch {
          throw new FetchPageError('NETWORK', 'The server sent an invalid redirect.')
        }
        redirects.push(next.href)
        url = next // se comprueba al principio de la siguiente vuelta, antes de conectar
        continue
      }
      if (status < 200 || status >= 300) {
        res.destroy()
        throw new FetchPageError('HTTP_STATUS', `The server answered HTTP ${status}; the page was not analyzed.`)
      }
      const contentType = String(res.headers['content-type'] ?? '')
      const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
      if (mime && !expected.types.has(mime)) {
        res.destroy()
        throw new FetchPageError(expected.wrongType, expected.wrongTypeMessage(mime))
      }
      const declared = Number(res.headers['content-length'])
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.destroy()
        throw new FetchPageError('TOO_LARGE', `The page is larger than the ${maxBytes} byte limit; it was not analyzed.`)
      }
      const body = await readBody(res, maxBytes)
      return { finalUrl: url.href, status, text: decode(body, contentType), bytes: body.length, redirects }
    }
  } catch (e) {
    throw toFetchError(e, controller.signal, timeoutMs)
  } finally {
    clearTimeout(timer)
  }
}
