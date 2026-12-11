// Extracción determinista de los recursos que el navegador pide al cargar una página. Solo se lee el HTML: no se
// ejecuta JavaScript ni se descarga ningún CSS. Cada recurso lleva cuándo se carga:
//   page_load   → el navegador lo pide al cargar la página, sin necesitar JavaScript;
//   conditional → solo en ciertas condiciones (carga diferida, una de varias imágenes, sin JavaScript…);
//   unconfirmed → aparece en la página, pero no podemos confirmar que se cargue (p. ej. citado en un script).
// Reglas de HTML (WHATWG/MDN) y fecha en docs/decisiones.md (paso 0.6).
import { normalizeHost } from './net-guard.js'

export type Loading = 'page_load' | 'conditional' | 'unconfirmed'

export type ResourceKind =
  | 'script'
  | 'stylesheet'
  | 'font'
  | 'image'
  | 'media'
  | 'frame'
  | 'object'
  | 'preload'
  | 'prefetch'
  | 'preconnect'
  | 'dns_prefetch'
  | 'icon'
  | 'manifest'
  | 'css_import'
  | 'css_url'
  | 'script_mention'
  | 'gtm_tag'

/** Por qué un recurso no se carga siempre (o no se puede confirmar). */
export type Condition =
  | 'lazy'
  | 'srcset_candidate'
  | 'media_source'
  | 'preload_none'
  | 'track'
  | 'nomodule'
  | 'noscript'
  | 'css_rule'
  | 'prefetch_hint'
  | 'icon_candidate'
  | 'manifest'
  | 'alternate_stylesheet'
  | 'template'
  | 'inline_script'
  | 'inert_script_type'
  | 'loaded_by_script'
  | 'dns_only'
  | 'on_interaction'
  | 'gtm_tag'
  | 'gtm_unconfirmed'
  | 'gtm_permission'

/** Explicación de cada condición, para el agente. */
export const CONDITION_TEXT: Record<Condition, string> = {
  lazy: 'Lazy-loaded: requested only when it gets close to the visible part of the page.',
  srcset_candidate: 'One of several image candidates; the browser requests only the one it picks.',
  media_source: 'One of several media sources; the browser requests only the one it picks.',
  preload_none: 'Media with preload="none": usually requested only when the visitor presses play.',
  track: 'Subtitle/caption track: requested only when that track is used.',
  nomodule: 'Legacy script (nomodule): modern browsers do not request it.',
  noscript: 'Inside <noscript>: requested only when JavaScript is disabled.',
  css_rule: 'Referenced from CSS: requested only if the rule applies (element present, font used…).',
  prefetch_hint: 'Prefetch hint: low-priority request the browser may skip.',
  icon_candidate: 'Icon: the browser requests one of the declared icons, usually at load time.',
  manifest: 'Web app manifest: requested by some browsers only.',
  alternate_stylesheet: 'Alternate or disabled stylesheet: not applied by default.',
  template: 'Inside <template>: inert until a script uses it.',
  inline_script: 'Address written inside inline JavaScript; it may or may not be requested when the script runs.',
  inert_script_type:
    'Script with a non-JavaScript type (often how consent tools block a script until the visitor agrees).',
  loaded_by_script: 'Address in a data-* attribute: only requested if a script loads it (consent or lazy-loading tools).',
  dns_only: 'dns-prefetch: only a DNS lookup, usually through the visitor\'s resolver; no connection to the host.',
  on_interaction:
    'Delayed by WP Rocket ("Delay JavaScript execution"): runs on the visitor\'s first interaction (mouse move, ' +
    'scroll, touch, key press, click…), which almost every real visitor does.',
  gtm_tag:
    'Configured as a tag in the Google Tag Manager container: requested when its trigger fires (often on every ' +
    'page) and consent settings allow it. Triggers and consent are not evaluated here.',
  gtm_unconfirmed:
    'Configured in a Google Tag Manager container whose loading could not be confirmed from the HTML ' +
    '(see "tag_manager").',
  gtm_permission:
    'A custom tag template in the Google Tag Manager container is allowed to contact this host; whether it does ' +
    'depends on the template code and its trigger.',
}

export interface Resource {
  /** URL absoluta (http/https). */
  url: string
  /** Host normalizado (minúsculas, sin punto final ni corchetes). */
  host: string
  kind: ResourceKind
  loading: Loading
  condition?: Condition
  /** Etiqueta HTML donde apareció (o «gtm» si viene de un contenedor de Google Tag Manager). */
  tag: string
  /** De dónde sale, si no es del HTML (p. ej. «GTM-ABC123: Google Analytics 4 G-XYZ»). */
  via?: string
}

export interface Extraction {
  /** URL base usada para resolver rutas relativas (la de la página o la de su `<base href>`). */
  baseUrl: string
  resources: Resource[]
  /** true si se alcanzó el máximo de recursos y se dejaron de contar. */
  truncated: boolean
}

/** Máximo de recursos que se registran: evita respuestas y memoria desproporcionadas. */
export const MAX_RESOURCES = 5000

// ---------------------------------------------------------------- tokenizador

interface Context {
  noscript: boolean
  template: boolean
}

interface TagEvent {
  name: string
  attrs: Map<string, string>
  ctx: Context
  /** Contenido de los elementos de texto crudo (script, style). */
  text?: string
}

/** Elementos cuyo contenido es texto, no HTML (con scripting activado, también noscript, iframe, noembed…). */
const RAW_TEXT = new Set(['script', 'style', 'noscript', 'iframe', 'noembed', 'noframes', 'xmp', 'textarea', 'title', 'plaintext'])

const TAG_NAME = /[A-Za-z][^\t\n\f\r />]*/y
const SPACE_OR_SLASH = /[\t\n\f\r /]*/y
const SPACE = /[\t\n\f\r ]*/y
const ATTR_NAME = /[^\t\n\f\r />][^\t\n\f\r />=]*/y
const UNQUOTED = /[^\t\n\f\r >]*/y

function skip(re: RegExp, s: string, at: number): number {
  re.lastIndex = at
  re.exec(s)
  return re.lastIndex
}

/** Referencias de carácter con nombre que pueden ocultar una URL (lista corta; el resto se deja tal cual). */
const NAMED: Record<string, string> = {
  amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', quot: '"', QUOT: '"', apos: "'",
  sol: '/', colon: ':', period: '.', Tab: '\t', NewLine: '\n', nbsp: ' ', commat: '@', num: '#',
  quest: '?', equals: '=', percnt: '%', plus: '+', lowbar: '_', excl: '!', lpar: '(', rpar: ')',
}

/** Decodifica las referencias de carácter de un valor de atributo (numéricas y las con nombre de arriba). */
export function decodeEntities(v: string): string {
  if (!v.includes('&')) return v
  return v.replace(/&(?:#[xX]([0-9a-fA-F]{1,8});?|#([0-9]{1,10});?|([A-Za-z][A-Za-z0-9]{1,31});)/g, (m, hex, dec, name) => {
    if (name !== undefined) return NAMED[name] ?? m
    const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10)
    if (cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '�'
    return String.fromCodePoint(cp)
  })
}

const closers = new Map<string, RegExp>()
function closerFor(name: string): RegExp {
  let re = closers.get(name)
  if (!re) {
    re = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')
    closers.set(name, re)
  }
  return re
}

/** Recorre el HTML y devuelve las etiquetas de apertura con sus atributos, en orden. Ignora comentarios. */
export function tokenize(html: string, ctx: Context = { noscript: false, template: false }): TagEvent[] {
  const out: TagEvent[] = []
  const n = html.length
  let templateDepth = 0
  let i = 0
  while (i < n) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break
    i = lt + 1
    if (html.startsWith('!--', i)) {
      const end = html.indexOf('-->', i + 3)
      i = end === -1 ? n : end + 3
      continue
    }
    const c = html[i]
    if (c === '!' || c === '?') {
      const end = html.indexOf('>', i)
      i = end === -1 ? n : end + 1
      continue
    }
    if (c === '/') {
      TAG_NAME.lastIndex = i + 1
      const m = TAG_NAME.exec(html)
      if (m && m[0].toLowerCase() === 'template' && templateDepth > 0) templateDepth--
      const end = html.indexOf('>', i)
      i = end === -1 ? n : end + 1
      continue
    }
    TAG_NAME.lastIndex = i
    const m = TAG_NAME.exec(html)
    if (!m) continue // un «<» suelto en el texto
    const name = m[0].toLowerCase()
    let j = TAG_NAME.lastIndex
    const attrs = new Map<string, string>()
    while (j < n) {
      j = skip(SPACE_OR_SLASH, html, j)
      if (j >= n) break
      if (html[j] === '>') {
        j++
        break
      }
      ATTR_NAME.lastIndex = j
      const a = ATTR_NAME.exec(html)
      if (!a) {
        j++
        continue
      }
      const attrName = a[0].toLowerCase()
      j = skip(SPACE, html, ATTR_NAME.lastIndex)
      let value = ''
      if (html[j] === '=') {
        j = skip(SPACE, html, j + 1)
        const q = html[j]
        if (q === '"' || q === "'") {
          const close = html.indexOf(q, j + 1)
          value = html.slice(j + 1, close === -1 ? n : close)
          j = close === -1 ? n : close + 1
        } else {
          UNQUOTED.lastIndex = j
          value = UNQUOTED.exec(html)?.[0] ?? ''
          j = UNQUOTED.lastIndex
        }
      }
      if (!attrs.has(attrName)) attrs.set(attrName, decodeEntities(value))
    }
    i = j
    const here: Context = { noscript: ctx.noscript, template: ctx.template || templateDepth > 0 }
    const event: TagEvent = { name, attrs, ctx: here }
    out.push(event)
    if (name === 'template') templateDepth++
    if (RAW_TEXT.has(name)) {
      let content: string
      if (name === 'plaintext') {
        content = html.slice(i)
        i = n
      } else {
        const re = closerFor(name)
        re.lastIndex = i
        const close = re.exec(html)
        content = html.slice(i, close ? close.index : n)
        i = close ? close.index : n
      }
      if (name === 'script' || name === 'style') event.text = content
      // Con JavaScript activado, el contenido de <noscript> es texto; lo analizamos aparte para marcarlo.
      if (name === 'noscript') out.push(...tokenize(content, { noscript: true, template: here.template }))
    }
  }
  return out
}

// ---------------------------------------------------------------- reglas de carga

/** Tipos MIME de JavaScript (WHATWG «JavaScript MIME type essence match»). */
const JS_TYPES = new Set([
  'application/ecmascript', 'application/javascript', 'application/x-ecmascript', 'application/x-javascript',
  'text/ecmascript', 'text/javascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
  'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5', 'text/jscript', 'text/livescript',
  'text/x-ecmascript', 'text/x-javascript',
])

/** Tipo falso con el que WP Rocket retrasa un script hasta la primera interacción del visitante. */
const WP_ROCKET_DELAYED = 'text/rocketlazyloadscript'

/**
 * 'classic' | 'module' | 'delayed' (retrasado por WP Rocket hasta la primera interacción) | otro tipo (bloque de
 * datos, no se ejecuta ni se descarga).
 */
function scriptType(attrs: Map<string, string>): 'classic' | 'module' | 'delayed' | 'data' {
  const raw = attrs.get('type')
  if (raw === undefined || raw.trim() === '') return 'classic'
  const t = raw.trim().toLowerCase()
  if (t === 'module') return 'module'
  if (t === WP_ROCKET_DELAYED) return 'delayed'
  return JS_TYPES.has(t.split(';')[0]?.trim() ?? '') ? 'classic' : 'data'
}

/** Direcciones citadas en JavaScript: con esquema http(s) o «//host» justo tras unas comillas. */
const SCRIPT_URL =
  /(?:https?:(?:\/\/|\\\/\\\/)|(?<=["'`])(?:\/\/|\\\/\\\/))((?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63})(?![A-Za-z0-9-])[^\s"'`<>\\)]*/g

/** Identificador de un contenedor de Google Tag Manager (empieza por «GTM-»). */
export const GTM_ID = /^GTM-[A-Z0-9]{4,12}$/
const GTM_ID_IN_TEXT = /\bGTM-[A-Z0-9]{4,12}\b/g
/** El cargador de GTM escrito dentro de un script («googletagmanager.com/gtm.js», también con «\/»). */
const GTM_LOADER = /googletagmanager\.com(?:\/|\\\/)gtm\.js/
/**
 * Llamada del fragmento oficial de GTM con el ID escrito tal cual:
 * `(window,document,'script','dataLayer','GTM-XXXX')`. Solo así sabemos sin ejecutar nada qué contenedor carga.
 */
const GTM_SNIPPET_CALL =
  /\(\s*window\s*,\s*document\s*,\s*(['"])script\1\s*,\s*(['"])[A-Za-z_$][\w$]*\2\s*,\s*(['"])(GTM-[A-Z0-9]{4,12})\3\s*\)/g

/** Dirección oficial de un contenedor de Google Tag Manager (siempre la construimos nosotros a partir del ID). */
export function gtmContainerUrl(id: string): string {
  return `https://www.googletagmanager.com/gtm.js?id=${id}`
}

/**
 * Contenedores de GTM que carga un script en línea. Con el fragmento oficial y el ID escrito tal cual, el
 * contenedor se carga cuando se ejecuta el script (`snippet`); si el ID solo aparece en el texto (p. ej. elegido
 * con JavaScript entre varios), no se puede confirmar cuál carga (`mentioned`).
 */
export function gtmIdsInScript(text: string): { snippet: string[]; mentioned: string[] } {
  if (!GTM_LOADER.test(text)) return { snippet: [], mentioned: [] }
  const snippet = [...new Set([...text.matchAll(GTM_SNIPPET_CALL)].map((m) => m[4] as string))].sort()
  const mentioned = [...new Set(text.match(GTM_ID_IN_TEXT) ?? [])].filter((id) => !snippet.includes(id)).sort()
  return { snippet, mentioned }
}

/** Hosts que en el código son identificadores (espacios de nombres XML, vocabularios), no recursos. */
const IDENTIFIER_HOSTS = new Set(['www.w3.org', 'w3.org', 'schema.org', 'ns.adobe.com', 'purl.org', 'xmlns.com', 'ogp.me', 'json-schema.org'])

/** Referencias de un CSS: @import, url() dentro de @font-face (fuentes) y el resto de url(). */
export function cssRefs(css: string): { url: string; kind: 'css_import' | 'font' | 'css_url' }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ')
  const out: { url: string; kind: 'css_import' | 'font' | 'css_url' }[] = []
  const taken: [number, number][] = []
  const IMPORT = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')/gi
  for (const m of clean.matchAll(IMPORT)) {
    const u = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]
    if (u) out.push({ url: u, kind: 'css_import' })
    taken.push([m.index, m.index + m[0].length])
  }
  const fontBlocks = [...clean.matchAll(/@font-face\s*\{[^}]*\}/gi)].map((m) => [m.index, m.index + m[0].length] as const)
  const URL_FN = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi
  for (const m of clean.matchAll(URL_FN)) {
    if (taken.some(([a, b]) => m.index >= a && m.index < b)) continue
    const u = m[1] ?? m[2] ?? m[3]
    if (!u) continue
    const inFont = fontBlocks.some(([a, b]) => m.index >= a && m.index < b)
    out.push({ url: u, kind: inFont ? 'font' : 'css_url' })
  }
  return out
}

/** URLs de un atributo srcset («url 1x, url 2x» o «url 480w, …»), según el algoritmo de WHATWG simplificado. */
export function srcsetUrls(v: string): string[] {
  const out: string[] = []
  const n = v.length
  const isSpace = (ch: string | undefined) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r'
  let i = 0
  while (i < n) {
    while (i < n && (isSpace(v[i]) || v[i] === ',')) i++
    if (i >= n) break
    const start = i
    while (i < n && !isSpace(v[i])) i++
    let url = v.slice(start, i)
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '')
    } else {
      // Descriptores («1x», «480w») hasta la siguiente coma que no esté entre paréntesis.
      let depth = 0
      while (i < n) {
        const ch = v[i++]
        if (ch === '(') depth++
        else if (ch === ')') depth = Math.max(0, depth - 1)
        else if (ch === ',' && depth === 0) break
      }
    }
    if (url) out.push(url)
  }
  return out
}

/**
 * Extrae los recursos de un HTML. `pageUrl` es la URL final de la página. Determinista: el mismo HTML y la misma
 * URL dan siempre el mismo resultado, en el orden del documento.
 */
export function extractResources(html: string, pageUrl: string): Extraction {
  const events = tokenize(html)

  // Base de las rutas relativas: el primer <base href> (los demás se ignoran), si es http(s).
  let baseUrl = pageUrl
  const base = events.find((e) => e.name === 'base' && e.attrs.has('href') && !e.ctx.template)
  if (base) {
    try {
      const b = new URL((base.attrs.get('href') ?? '').trim(), pageUrl)
      if (b.protocol === 'http:' || b.protocol === 'https:') baseUrl = b.href
    } catch {
      // <base> no válido: se ignora
    }
  }

  const resources: Resource[] = []
  let truncated = false
  const add = (raw: string | undefined, tag: string, kind: ResourceKind, loading: Loading, condition: Condition | undefined, ctx: Context) => {
    if (raw === undefined) return
    const value = raw.trim()
    if (!value) return
    let u: URL
    try {
      u = new URL(value, baseUrl)
    } catch {
      return
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return // data:, blob:, javascript:, mailto:…
    const host = normalizeHost(u.hostname)
    if (!host) return
    // El contexto manda: dentro de <template> nada se carga; dentro de <noscript>, solo sin JavaScript.
    let l = loading
    let c = condition
    if (ctx.template) {
      l = 'unconfirmed'
      c = 'template'
    } else if (ctx.noscript && l !== 'unconfirmed') {
      l = 'conditional'
      c = 'noscript'
    }
    if (resources.length >= MAX_RESOURCES) {
      truncated = true
      return
    }
    const r: Resource = { url: u.href, host, kind, loading: l, tag }
    if (c) r.condition = c
    resources.push(r)
  }

  for (const { name, attrs, ctx, text } of events) {
    const get = (a: string) => attrs.get(a)
    const lazy = get('loading')?.trim().toLowerCase() === 'lazy'

    switch (name) {
      case 'script': {
        const type = scriptType(attrs)
        // Contenedores de GTM de un script en línea: con el fragmento oficial, cuando se ejecute el script; si no,
        // sin confirmar. En un bloque de datos (p. ej. bloqueado por la herramienta de cookies), sin confirmar.
        const gtmInline = (loading: Loading, condition: Condition | undefined) => {
          if (!text) return
          const { snippet, mentioned } = gtmIdsInScript(text)
          for (const id of snippet) add(gtmContainerUrl(id), name, 'script', loading, condition, ctx)
          for (const id of mentioned) {
            add(gtmContainerUrl(id), name, 'script', 'unconfirmed', type === 'data' ? 'inert_script_type' : 'inline_script', ctx)
          }
        }
        const mentions = () => {
          for (const m of (text ?? '').matchAll(SCRIPT_URL)) {
            const host = (m[1] ?? '').toLowerCase()
            if (IDENTIFIER_HOSTS.has(host)) continue
            const url = m[0].replace(/\\\//g, '/')
            add(url.startsWith('//') ? `https:${url}` : url, name, 'script_mention', 'unconfirmed', 'inline_script', ctx)
          }
        }
        if (type === 'delayed') {
          // WP Rocket guarda el src original en data-rocket-src y ejecuta el script en la primera interacción.
          const src = get('src') ?? get('data-rocket-src')
          if (src !== undefined) add(src, name, 'script', 'conditional', 'on_interaction', ctx)
          else {
            gtmInline('conditional', 'on_interaction')
            mentions()
          }
        } else if (attrs.has('src')) {
          if (type === 'data') add(get('src'), name, 'script', 'unconfirmed', 'inert_script_type', ctx)
          else if (type === 'classic' && attrs.has('nomodule')) add(get('src'), name, 'script', 'conditional', 'nomodule', ctx)
          else add(get('src'), name, 'script', 'page_load', undefined, ctx)
        } else if (type === 'data') {
          gtmInline('unconfirmed', 'inert_script_type')
        } else if (text) {
          gtmInline('page_load', undefined)
          mentions()
        }
        if (attrs.has('data-src')) add(get('data-src'), name, 'script', 'unconfirmed', 'loaded_by_script', ctx)
        break
      }
      case 'link': {
        const rel = new Set((get('rel') ?? '').toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean))
        const href = get('href')
        const as = get('as')?.trim().toLowerCase()
        const preloadKind: ResourceKind =
          as === 'font' ? 'font' : as === 'style' ? 'stylesheet' : as === 'script' ? 'script' : as === 'image' ? 'image' : 'preload'
        if (rel.has('stylesheet')) {
          if (rel.has('alternate') || attrs.has('disabled')) add(href, name, 'stylesheet', 'conditional', 'alternate_stylesheet', ctx)
          else add(href, name, 'stylesheet', 'page_load', undefined, ctx)
        } else if (rel.has('preload')) add(href, name, preloadKind, 'page_load', undefined, ctx)
        else if (rel.has('modulepreload')) add(href, name, 'script', 'page_load', undefined, ctx)
        else if (rel.has('preconnect')) add(href, name, 'preconnect', 'page_load', undefined, ctx)
        else if (rel.has('prefetch') || rel.has('prerender')) add(href, name, 'prefetch', 'conditional', 'prefetch_hint', ctx)
        else if (rel.has('icon')) add(href, name, 'icon', 'conditional', 'icon_candidate', ctx)
        else if (rel.has('apple-touch-icon') || rel.has('apple-touch-icon-precomposed') || rel.has('mask-icon')) {
          add(href, name, 'icon', 'conditional', 'icon_candidate', ctx)
        } else if (rel.has('manifest')) add(href, name, 'manifest', 'conditional', 'manifest', ctx)
        else if (rel.has('dns-prefetch')) add(href, name, 'dns_prefetch', 'unconfirmed', 'dns_only', ctx)
        // canonical, alternate, author, next…: son enlaces, el navegador no los pide.
        break
      }
      case 'img': {
        add(get('src'), name, 'image', lazy ? 'conditional' : 'page_load', lazy ? 'lazy' : undefined, ctx)
        for (const u of srcsetUrls(get('srcset') ?? '')) add(u, name, 'image', 'conditional', lazy ? 'lazy' : 'srcset_candidate', ctx)
        add(get('data-src'), name, 'image', 'unconfirmed', 'loaded_by_script', ctx)
        for (const u of srcsetUrls(get('data-srcset') ?? '')) add(u, name, 'image', 'unconfirmed', 'loaded_by_script', ctx)
        break
      }
      case 'source': {
        add(get('src'), name, 'media', 'conditional', 'media_source', ctx)
        for (const u of srcsetUrls(get('srcset') ?? '')) add(u, name, 'image', 'conditional', 'srcset_candidate', ctx)
        break
      }
      case 'video':
      case 'audio': {
        const noPreload = get('preload')?.trim().toLowerCase() === 'none' && !attrs.has('autoplay')
        add(get('src'), name, 'media', noPreload ? 'conditional' : 'page_load', noPreload ? 'preload_none' : undefined, ctx)
        if (name === 'video') add(get('poster'), name, 'image', 'page_load', undefined, ctx)
        break
      }
      case 'track':
        add(get('src'), name, 'media', 'conditional', 'track', ctx)
        break
      case 'iframe':
      case 'frame':
        add(get('src'), name, 'frame', lazy ? 'conditional' : 'page_load', lazy ? 'lazy' : undefined, ctx)
        add(get('data-src'), name, 'frame', 'unconfirmed', 'loaded_by_script', ctx)
        break
      case 'embed':
        add(get('src'), name, 'object', 'page_load', undefined, ctx)
        break
      case 'object':
        add(get('data'), name, 'object', 'page_load', undefined, ctx)
        break
      case 'input':
        if (get('type')?.trim().toLowerCase() === 'image') add(get('src'), name, 'image', 'page_load', undefined, ctx)
        break
      case 'body':
        add(get('background'), name, 'image', 'page_load', undefined, ctx)
        break
      case 'image': // SVG
        add(get('href') ?? get('xlink:href'), name, 'image', 'page_load', undefined, ctx)
        break
      case 'style':
        for (const r of cssRefs(text ?? '')) {
          if (r.kind === 'css_import') add(r.url, name, 'css_import', 'page_load', undefined, ctx)
          else add(r.url, name, r.kind, 'conditional', 'css_rule', ctx)
        }
        break
    }
    const style = attrs.get('style')
    if (style && style.includes('url(')) {
      for (const r of cssRefs(style)) add(r.url, name, r.kind === 'font' ? 'font' : 'css_url', 'conditional', 'css_rule', ctx)
    }
  }
  return { baseUrl, resources, truncated }
}
