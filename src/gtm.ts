// Contenedores de Google Tag Manager (GTM): qué servicios de terceros configuran, sin ejecutar nada.
//
// Un contenedor publicado (https://www.googletagmanager.com/gtm.js?id=GTM-…) es un archivo JavaScript con un bloque
// `var data = {…}` en JSON (etiquetas, variables, reglas y permisos) seguido del código de Google. Solo leemos ese
// bloque como JSON y lo interpretamos con una tabla fija. Ese formato NO está documentado por Google: si no se
// encuentra o no tiene la forma esperada, el contenedor sale como «unreadable» y no se deduce nada. Qué se puede
// deducir con seguridad y qué no, con fuentes y fecha, en docs/decisiones.md (v0.2).
import { extractResources, gtmContainerUrl, GTM_ID, type Condition, type Loading, type Resource } from './extract.js'
import { FetchPageError, fetchScript, type FetchedScript, type FetchOptions } from './fetch-page.js'
import { normalizeHost } from './net-guard.js'

/** Máximo de contenedores que se descargan por página (los demás se listan sin analizar). */
export const MAX_CONTAINERS = 5
/** Tiempo máximo de cada descarga de contenedor (se descargan a la vez). */
export const CONTAINER_TIMEOUT_MS = 10_000

export type ScriptFetcher = (url: string, opts?: FetchOptions) => Promise<FetchedScript>

/** Un contenedor citado por la página y cómo se carga, según el HTML. */
export interface ContainerRef {
  id: string
  loading: Loading
  condition?: Condition
}

export interface ServiceReport {
  name: string
  /** IDs de cuenta/medición/conversión que se leen tal cual en el contenedor (nunca se adivinan). */
  ids?: string[]
  /** Dominios a los que este servicio envía datos (según la documentación de Google o el propio contenedor). */
  domains: string[]
  /** Etiqueta en pausa: no se dispara. */
  paused?: true
}

export interface ContainerReport {
  id: string
  /** Cómo se carga el contenedor según el HTML. */
  when: Loading
  condition?: Condition
  status: 'analyzed' | 'download_failed' | 'unreadable' | 'not_downloaded'
  /** Versión publicada del contenedor (cambia cuando el sitio publica cambios). */
  version?: string
  services?: ServiceReport[]
  /** Tipos de etiqueta que no reconocemos (nombre interno de GTM): no se deduce qué hacen. */
  unrecognized_tags?: string[]
  note?: string
}

export interface TagManagerAnalysis {
  containers: ContainerReport[]
  /** Recursos externos deducidos de los contenedores. */
  resources: Resource[]
}

export const TAG_MANAGER_HOW_TO_READ =
  'Services configured in each Google Tag Manager container, read from the published container file without ' +
  'running it. A configured tag is requested only when its trigger fires and consent settings allow it; triggers ' +
  'and consent are not evaluated. Paused tags never fire. Unrecognized tag types are listed by their internal name.'

// ---------------------------------------------------------------- contenedores citados en la página

const LOADING_ORDER: Record<Loading, number> = { page_load: 0, conditional: 1, unconfirmed: 2 }

function isGtmHost(host: string): boolean {
  return host === 'googletagmanager.com' || host.endsWith('.googletagmanager.com')
}

/**
 * Contenedores que carga la página: scripts de googletagmanager.com con ruta /gtm.js e `id=GTM-…` (el extractor ya
 * convierte el fragmento oficial en ese mismo script). Si un ID aparece varias veces, gana la carga más segura.
 */
export function findContainers(resources: readonly Resource[]): ContainerRef[] {
  const byId = new Map<string, ContainerRef>()
  for (const r of resources) {
    if (r.kind !== 'script' || !isGtmHost(r.host)) continue
    const u = new URL(r.url)
    const id = u.searchParams.get('id') ?? ''
    if (u.pathname !== '/gtm.js' || !GTM_ID.test(id)) continue
    const prev = byId.get(id)
    if (!prev || LOADING_ORDER[r.loading] < LOADING_ORDER[prev.loading]) {
      const ref: ContainerRef = { id, loading: r.loading }
      if (r.condition) ref.condition = r.condition
      byId.set(id, ref)
    }
  }
  return [...byId.values()].sort((a, b) => LOADING_ORDER[a.loading] - LOADING_ORDER[b.loading] || (a.id < b.id ? -1 : 1))
}

// ---------------------------------------------------------------- lectura del bloque `data`

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Obj = { [k: string]: Json }

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Final del objeto JSON que empieza en `start` (respetando cadenas y escapes). -1 si no termina. */
function objectEnd(text: string, start: number): number {
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

export interface ParsedContainer {
  version?: string
  tags: Obj[]
  macros: Json[]
  permissions: Obj
}

/** Lee el bloque `var data = {…}` como JSON. `null` si no está o no tiene la forma esperada (no se adivina). */
export function parseContainer(js: string): ParsedContainer | null {
  const marker = /\bvar\s+data\s*=\s*\{/.exec(js)
  if (!marker) return null
  const start = marker.index + marker[0].length - 1
  const end = objectEnd(js, start)
  if (end === -1) return null
  let data: unknown
  try {
    data = JSON.parse(js.slice(start, end))
  } catch {
    return null
  }
  if (!isObj(data) || !isObj(data.resource) || !Array.isArray(data.resource.tags)) return null
  const r = data.resource
  const out: ParsedContainer = {
    tags: (r.tags as Json[]).filter(isObj),
    macros: Array.isArray(r.macros) ? r.macros : [],
    permissions: isObj(data.permissions) ? data.permissions : {},
  }
  if (typeof r.version === 'string' || typeof r.version === 'number') out.version = String(r.version)
  return out
}

// ---------------------------------------------------------------- interpretación de las etiquetas

/**
 * Dominios por producto, de la guía oficial de Content Security Policy de Google Tag Manager
 * (https://developers.google.com/tag-platform/security/guides/csp, consultada el 2026-12-07). Se listan los
 * dominios propios de cada producto; los compartidos por muchos servicios de Google (www.google.com) se omiten.
 */
const GA4 = { name: 'Google Analytics 4', domains: ['google-analytics.com'] }
const UA = { name: 'Google Universal Analytics', domains: ['google-analytics.com'] }
const GOOGLE_ADS = {
  name: 'Google Ads',
  domains: ['www.googleadservices.com', 'googleads.g.doubleclick.net', 'pagead2.googlesyndication.com'],
}
const FLOODLIGHT = { name: 'Floodlight (Google Campaign Manager 360)', domains: ['ad.doubleclick.net', 'fls.doubleclick.net'] }

/** Escuchas de activadores del diccionario de etiquetas de la API de GTM: no piden nada a terceros. */
const LISTENERS = new Set(['lcl', 'fsl', 'cl', 'tl', 'jel', 'hl'])
/** Permisos de las plantillas personalizadas que dan acceso a la red (documentación de permisos de GTM). */
const NETWORK_PERMISSIONS = ['inject_script', 'send_pixel', 'inject_hidden_iframe']

interface Hit {
  name: string
  id?: string
  domains: string[]
  paused?: true
  /** Recursos sacados del HTML de una etiqueta HTML personalizada. */
  resources?: Resource[]
  /** Dominios permitidos por una plantilla (no se sabe si los usa). */
  permission?: true
}

/** Valor de texto de un parámetro: literal o variable constante del contenedor. Si depende de algo más, nada. */
function text(v: Json | undefined, macros: Json[]): string | undefined {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && v[0] === 'macro' && typeof v[1] === 'number') {
    const m = macros[v[1]]
    if (isObj(m) && m.function === '__c' && typeof m.vtp_value === 'string') return m.vtp_value
  }
  return undefined
}

/** Texto de una plantilla de GTM (`["template", "…", ["macro", 3], "…"]`): las partes variables se omiten. */
function templateText(v: Json | undefined, macros: Json[]): string {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && v[0] === 'template') return v.slice(1).map((p) => text(p, macros) ?? '').join('')
  return text(v, macros) ?? ''
}

/** Host de un patrón de URL de un permiso (`https://*.example.com/*` → example.com). */
function patternHost(p: string): string | undefined {
  const m = /^(?:https?:)?\/\/(?:\*\.)?([A-Za-z0-9.-]+)/.exec(p.trim())
  const host = m?.[1] ? normalizeHost(m[1].toLowerCase()) : ''
  return host.includes('.') ? host : undefined
}

function stringsIn(v: Json | undefined, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) stringsIn(x, out)
  else if (isObj(v)) for (const x of Object.values(v)) stringsIn(x, out)
  return out
}

/** Qué servicio configura una etiqueta. `'ignore'` = no contacta con terceros; `null` = tipo no reconocido. */
function interpretTag(tag: Obj, c: ParsedContainer, pageUrl: string): Hit | 'ignore' | null {
  const fn = typeof tag.function === 'string' ? tag.function.replace(/^__/, '') : ''
  const macros = c.macros
  // Las escuchas de activadores (clics, visibilidad, scroll…) también van en «tags», con su ID de activador.
  if (LISTENERS.has(fn) || 'vtp_uniqueTriggerId' in tag) return 'ignore'
  const withId = (base: { name: string; domains: string[] }, id: string | undefined): Hit =>
    id ? { ...base, id } : { ...base }
  switch (fn) {
    case 'googtag': {
      const id = text(tag.vtp_tagId, macros)
      if (id?.startsWith('G-')) return withId(GA4, id)
      if (id?.startsWith('AW-')) return withId(GOOGLE_ADS, id)
      // GT-… u otro: una etiqueta de Google cuyo destino no se ve en el contenedor.
      return withId({ name: 'Google tag (destination not visible in the container)', domains: [] }, id)
    }
    case 'gaawc':
    case 'gaawe':
      return withId(GA4, text(tag.vtp_measurementIdOverride, macros) ?? text(tag.vtp_measurementId, macros))
    case 'ua':
    case 'ga': {
      let id = text(tag.vtp_trackingId, macros)
      const settings = tag.vtp_gaSettings
      if (!id && Array.isArray(settings) && settings[0] === 'macro' && typeof settings[1] === 'number') {
        const m = macros[settings[1]]
        if (isObj(m) && m.function === '__gas') id = text(m.vtp_trackingId, macros)
      }
      return withId(UA, id)
    }
    case 'awct':
    case 'sp': {
      const id = text(tag.vtp_conversionId, macros)
      return withId(GOOGLE_ADS, id && /^\d+$/.test(id) ? `AW-${id}` : id)
    }
    case 'flc':
    case 'fls':
      return withId(FLOODLIGHT, text(tag.vtp_advertiserId, macros))
    case 'gclidw':
      // Vinculación de conversiones: guarda el clic del anuncio en cookies propias (ayuda de Google), sin terceros.
      return 'ignore'
    case 'paused':
      return { name: `Tag of type ${text(tag.vtp_originalTagType, macros) ?? 'unknown'}`, domains: [], paused: true }
    case 'html': {
      const resources = extractResources(templateText(tag.vtp_html, macros), pageUrl).resources
      return { name: 'Custom HTML tag', domains: [...new Set(resources.map((r) => r.host))], resources }
    }
    case 'img': {
      const raw = templateText(tag.vtp_url, macros).trim()
      try {
        const u = new URL(raw.startsWith('//') ? `https:${raw}` : raw)
        const host = normalizeHost(u.hostname)
        return { name: 'Custom image tag', domains: host ? [host] : [] }
      } catch {
        return { name: 'Custom image tag (address not visible in the container)', domains: [] }
      }
    }
  }
  if (fn.startsWith('cvt_')) {
    // Plantilla personalizada: sus permisos dicen a qué hosts puede llamar (no que lo haga).
    const perms = c.permissions[`__${fn}`]
    const hosts = new Set<string>()
    if (isObj(perms)) {
      for (const p of NETWORK_PERMISSIONS) for (const s of stringsIn(perms[p])) {
        const h = patternHost(s)
        if (h) hosts.add(h)
      }
    }
    return { name: 'Custom tag template', domains: [...hosts], permission: true }
  }
  return null
}

/** Analiza un contenedor ya leído. */
export function analyzeContainer(
  ref: ContainerRef,
  c: ParsedContainer,
  pageUrl: string,
): { report: ContainerReport; resources: Resource[] } {
  const services = new Map<string, { ids: Set<string>; domains: Set<string>; paused: boolean }>()
  const unrecognized = new Set<string>()
  const resources: Resource[] = []
  const confirmed = ref.loading !== 'unconfirmed'
  for (const tag of c.tags) {
    const hit = interpretTag(tag, c, pageUrl)
    if (hit === 'ignore') continue
    if (hit === null) {
      unrecognized.add(typeof tag.function === 'string' ? tag.function.replace(/^__/, '') : '?')
      continue
    }
    const s = services.get(hit.name) ?? { ids: new Set(), domains: new Set(), paused: false }
    if (hit.id) s.ids.add(hit.id)
    for (const d of hit.domains) s.domains.add(d)
    if (hit.paused) s.paused = true
    services.set(hit.name, s)
    if (hit.paused) continue
    const via = `${ref.id}: ${hit.name}${hit.id ? ` ${hit.id}` : ''}`
    if (hit.resources) {
      // HTML personalizado: lo que no se confirma en ese HTML sigue sin confirmarse.
      for (const r of hit.resources) {
        if (r.loading === 'unconfirmed') resources.push({ ...r, tag: 'gtm', via })
        else resources.push({ ...r, tag: 'gtm', via, ...derived(confirmed) })
      }
      continue
    }
    for (const host of hit.domains) {
      const base = { url: `https://${host}/`, host, kind: 'gtm_tag' as const, tag: 'gtm', via }
      if (hit.permission) resources.push({ ...base, loading: 'unconfirmed', condition: 'gtm_permission' })
      else resources.push({ ...base, ...derived(confirmed) })
    }
  }
  const report: ContainerReport = { id: ref.id, when: ref.loading, status: 'analyzed' }
  if (ref.condition) report.condition = ref.condition
  if (c.version) report.version = c.version
  report.services = [...services.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, s]) => {
      const out: ServiceReport = { name, domains: [...s.domains].sort() }
      if (s.ids.size > 0) out.ids = [...s.ids].sort()
      if (s.paused) out.paused = true
      return out
    })
  if (unrecognized.size > 0) report.unrecognized_tags = [...unrecognized].sort()
  const note = noteFor(ref)
  if (note) report.note = note
  return { report, resources }
}

function derived(containerConfirmed: boolean): { loading: Loading; condition: Condition } {
  return containerConfirmed ? { loading: 'conditional', condition: 'gtm_tag' } : { loading: 'unconfirmed', condition: 'gtm_unconfirmed' }
}

function noteFor(ref: ContainerRef): string | undefined {
  if (ref.condition === 'inline_script') {
    return 'ID written in an inline script, outside the standard snippet: which container loads is decided by JavaScript.'
  }
  if (ref.condition === 'inert_script_type') {
    return 'The Tag Manager snippet is in a script that is not run as is (often blocked until the visitor consents).'
  }
  return undefined
}

// ---------------------------------------------------------------- descarga + análisis

/**
 * Descarga (con las mismas protecciones de red que la página) y analiza los contenedores citados. La URL siempre
 * se construye a partir del ID en el dominio oficial de Google, nunca se toma de la página. Determinista para los
 * mismos contenedores publicados (la versión va en el informe).
 */
export async function analyzeContainers(
  refs: readonly ContainerRef[],
  pageUrl: string,
  fetcher: ScriptFetcher = fetchScript,
): Promise<TagManagerAnalysis> {
  const picked = refs.slice(0, MAX_CONTAINERS)
  const results = await Promise.all(
    picked.map(async (ref) => {
      const base: ContainerReport = { id: ref.id, when: ref.loading, status: 'analyzed' }
      if (ref.condition) base.condition = ref.condition
      let js: string
      try {
        js = (await fetcher(gtmContainerUrl(ref.id), { timeoutMs: CONTAINER_TIMEOUT_MS })).text
      } catch (e) {
        const msg = e instanceof FetchPageError ? e.message : 'Could not download the container.'
        return { report: { ...base, status: 'download_failed' as const, note: msg }, resources: [] }
      }
      const parsed = parseContainer(js)
      if (!parsed) {
        const note = 'The container file does not have the expected format; nothing was deduced from it.'
        return { report: { ...base, status: 'unreadable' as const, note }, resources: [] }
      }
      return analyzeContainer(ref, parsed, pageUrl)
    }),
  )
  const containers = results.map((r) => r.report)
  for (const ref of refs.slice(MAX_CONTAINERS)) {
    const extra: ContainerReport = { id: ref.id, when: ref.loading, status: 'not_downloaded' }
    if (ref.condition) extra.condition = ref.condition
    extra.note = `Only the first ${MAX_CONTAINERS} containers are analyzed.`
    containers.push(extra)
  }
  return { containers, resources: results.flatMap((r) => r.resources) }
}
