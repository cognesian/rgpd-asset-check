// Tests de los contenedores de Google Tag Manager en rgpd-asset-check. Sin red: el contenedor es un archivo
// sintético con la misma forma que los publicados (`var data = {"resource": …}` + código), y las descargas se simulan.
import { describe, expect, it } from 'vitest'
import { analyzeHtml, fullReport, quickScanResult, scanUrl, withTagManager } from '../src/analyze.js'
import { extractResources, gtmIdsInScript } from '../src/extract.js'
import { FetchPageError, type FetchedScript } from '../src/fetch-page.js'
import {
  analyzeContainer,
  analyzeContainers,
  findContainers,
  MAX_CONTAINERS,
  parseContainer,
  type ContainerRef,
} from '../src/gtm.js'

const PAGE = 'https://www.example.eu/'

/** Contenedor sintético con la forma de un gtm.js publicado. */
function containerJs(resource: object, permissions: object = {}): string {
  return (
    '\n// Copyright 2012 Google Inc. All rights reserved.\n \n(function(){\n\nvar data = ' +
    JSON.stringify({ resource, runtime: [[50, '__x', [46, 'a'], [52, '"}{"', 1]]], permissions, security_groups: {} }, null, 1) +
    ';\n\n\nvar l,aa=typeof Object.create=="function"?Object.create:function(a){var data = {};return data};\n})()\n'
  )
}

const RESOURCE = {
  version: '37',
  macros: [
    { function: '__e' },
    { function: '__gas', vtp_trackingId: 'UA-111-1' },
    { function: '__c', vtp_value: 'G-CONST123' },
    { function: '__u', vtp_component: 'URL' },
  ],
  tags: [
    { function: '__googtag', vtp_tagId: 'G-ABC123', tag_id: 1 },
    { function: '__googtag', vtp_tagId: ['macro', 2], tag_id: 2 },
    { function: '__googtag', vtp_tagId: 'AW-999', tag_id: 3 },
    { function: '__googtag', vtp_tagId: 'GT-XYZ', tag_id: 4 },
    { function: '__ua', vtp_gaSettings: ['macro', 1], vtp_trackType: 'TRACK_PAGEVIEW', tag_id: 5 },
    { function: '__awct', vtp_conversionId: '973319464', vtp_conversionLabel: 'x', tag_id: 6 },
    { function: '__sp', vtp_conversionId: '973319464', tag_id: 7 },
    { function: '__gaawe', vtp_measurementIdOverride: 'G-EVT999', vtp_eventName: 'lead', tag_id: 8 },
    { function: '__gclidw', tag_id: 9 },
    { function: '__paused', vtp_originalTagType: 'hjtc', tag_id: 10 },
    { function: '__evl', vtp_uniqueTriggerId: '1_7', vtp_elementSelector: '#a', tag_id: 11 },
    { function: '__lcl', vtp_waitForTags: false, tag_id: 12 },
    {
      function: '__html',
      vtp_html: ['template', '<script src="https://connect.facebook.net/en_US/fbevents.js"></script><img src="/local.gif">', ['macro', 3]],
      tag_id: 13,
    },
    { function: '__img', vtp_url: '//pixel.thirdparty.example.com/p.gif', tag_id: 14 },
    { function: '__cvt_123_45', tag_id: 15 },
    { function: '__baut', vtp_tagId: '1234', tag_id: 16 },
    { function: '__flc', vtp_advertiserId: '555', tag_id: 17 },
    { function: '__ua', vtp_trackingId: ['macro', 3], tag_id: 18 }, // ID no constante: no se deduce
  ],
  predicates: [{ function: '_eq', arg0: ['macro', 0], arg1: 'gtm.js' }],
  rules: [[['if', 0], ['add', 0, 1, 2]]],
}
const PERMISSIONS = {
  __cvt_123_45: { inject_script: { urls: ['list', 'https://*.tracker.example.net/*', 'https://cdn.vendor.example.org/sdk.js'] } },
}
const JS = containerJs(RESOURCE, PERMISSIONS)

const fakeScripts =
  (files: Record<string, string | Error>) =>
  async (url: string): Promise<FetchedScript> => {
    const id = new URL(url).searchParams.get('id') ?? ''
    const f = files[id]
    if (f === undefined) throw new FetchPageError('HTTP_STATUS', 'The server answered HTTP 404; the page was not analyzed.')
    if (f instanceof Error) throw f
    return { requestedUrl: url, finalUrl: url, status: 200, text: f, bytes: f.length, redirects: [] }
  }

describe('rgpd-asset-check · GTM en el HTML', () => {
  it('fragmento oficial con el ID escrito: el contenedor se carga con la página', () => {
    const html = `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});
      var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;
      j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
      })(window,document,'script','dataLayer','GTM-ABCD123');</script>`
    expect(findContainers(extractResources(html, PAGE).resources)).toEqual([{ id: 'GTM-ABCD123', loading: 'page_load' }])
  })

  it('script nuevo de Google (src con el ID) y WP Rocket (data-rocket-src) se reconocen', () => {
    const html =
      '<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-NEW1234"></script>' +
      '<script type="text/rocketlazyloadscript" data-rocket-src="https://www.googletagmanager.com/gtm.js?id=GTM-ROCKET1"></script>' +
      '<script type="text/rocketlazyloadscript" data-rocket-src="https://www.google.com/recaptcha/api.js"></script>'
    const rs = extractResources(html, PAGE).resources
    expect(findContainers(rs)).toEqual([
      { id: 'GTM-NEW1234', loading: 'page_load' },
      { id: 'GTM-ROCKET1', loading: 'conditional', condition: 'on_interaction' },
    ])
    expect(rs.find((r) => r.host === 'www.google.com')).toMatchObject({ loading: 'conditional', condition: 'on_interaction' })
  })

  it('varios IDs elegidos con JavaScript: no se confirma cuál carga (caso real, retrasado por WP Rocket)', () => {
    const html = `<script type="text/rocketlazyloadscript">
      var gtmAll = { 'com': 'GTM-WXK4764', 'es': 'GTM-W9N4FBK' };
      var gtm = gtmAll[window.location.origin.split('.').pop()];
      (function (w, d, s, l, i) { var j = d.createElement(s); j.src = 'https://www.googletagmanager.com/gtm.js?id=' + i;
      })(window, document, 'script', 'dataLayer', gtm);</script>`
    expect(findContainers(extractResources(html, PAGE).resources)).toEqual([
      { id: 'GTM-W9N4FBK', loading: 'unconfirmed', condition: 'inline_script' },
      { id: 'GTM-WXK4764', loading: 'unconfirmed', condition: 'inline_script' },
    ])
  })

  it('fragmento bloqueado por la herramienta de cookies: sin confirmar', () => {
    const html = `<script type="text/plain" data-cookieconsent="statistics">(function(w,d,s,l,i){
      j.src='https://www.googletagmanager.com/gtm.js?id='+i;})(window,document,'script','dataLayer','GTM-BLOCK12');</script>`
    expect(findContainers(extractResources(html, PAGE).resources)).toEqual([
      { id: 'GTM-BLOCK12', loading: 'unconfirmed', condition: 'inert_script_type' },
    ])
  })

  it('sin el cargador de GTM, un «GTM-…» suelto no es un contenedor', () => {
    expect(gtmIdsInScript("var x = 'GTM-ABCD123';")).toEqual({ snippet: [], mentioned: [] })
    expect(findContainers(extractResources('<script src="https://evil.example.com/gtm.js?id=GTM-ABCD123"></script>', PAGE).resources)).toEqual([])
  })
})

describe('rgpd-asset-check · lectura del contenedor', () => {
  it('lee el bloque data aunque haya llaves dentro de cadenas y otro «var data» después', () => {
    const c = parseContainer(JS)
    expect(c?.version).toBe('37')
    expect(c?.tags).toHaveLength(RESOURCE.tags.length)
  })

  it('formato inesperado → null (no se adivina nada)', () => {
    expect(parseContainer('console.log(1)')).toBeNull()
    expect(parseContainer('var data = {"resource": {"tags": 3}};')).toBeNull()
    expect(parseContainer('var data = {"resource": {"tags": [}')).toBeNull()
    expect(parseContainer('var data = {resource: {tags: []}};')).toBeNull() // no es JSON
  })

  it('reconoce servicios, IDs y dominios; ignora escuchas y el vinculador; no inventa lo desconocido', () => {
    const ref: ContainerRef = { id: 'GTM-TEST123', loading: 'page_load' }
    const { report, resources } = analyzeContainer(ref, parseContainer(JS)!, PAGE)
    expect(report.status).toBe('analyzed')
    expect(report.services).toEqual([
      { name: 'Custom HTML tag', domains: ['connect.facebook.net', 'www.example.eu'] },
      { name: 'Custom image tag', domains: ['pixel.thirdparty.example.com'] },
      { name: 'Custom tag template', domains: ['cdn.vendor.example.org', 'tracker.example.net'] },
      { name: 'Floodlight (Google Campaign Manager 360)', domains: ['ad.doubleclick.net', 'fls.doubleclick.net'], ids: ['555'] },
      {
        name: 'Google Ads',
        domains: ['googleads.g.doubleclick.net', 'pagead2.googlesyndication.com', 'www.googleadservices.com'],
        ids: ['AW-973319464', 'AW-999'],
      },
      { name: 'Google Analytics 4', domains: ['google-analytics.com'], ids: ['G-ABC123', 'G-CONST123', 'G-EVT999'] },
      { name: 'Google Universal Analytics', domains: ['google-analytics.com'], ids: ['UA-111-1'] },
      { name: 'Google tag (destination not visible in the container)', domains: [], ids: ['GT-XYZ'] },
      { name: 'Tag of type hjtc', domains: [], paused: true },
    ])
    expect(report.unrecognized_tags).toEqual(['baut'])
    // Contenedor confirmado: sus etiquetas son condicionales (dependen del activador y del consentimiento).
    const ga = resources.find((r) => r.host === 'google-analytics.com')
    expect(ga).toMatchObject({ loading: 'conditional', condition: 'gtm_tag', kind: 'gtm_tag' })
    // El HTML personalizado se analiza como HTML; los permisos de plantilla nunca se dan por confirmados.
    expect(resources.find((r) => r.host === 'connect.facebook.net')).toMatchObject({ kind: 'script', condition: 'gtm_tag' })
    expect(resources.find((r) => r.host === 'tracker.example.net')).toMatchObject({ loading: 'unconfirmed', condition: 'gtm_permission' })
    // Lo que está en pausa o no se reconoce no aporta dominios.
    expect(resources.some((r) => /hotjar|bing/.test(r.host))).toBe(false)
  })

  it('contenedor sin confirmar → todo lo que configura sale sin confirmar', () => {
    const ref: ContainerRef = { id: 'GTM-TEST123', loading: 'unconfirmed', condition: 'inline_script' }
    const { report, resources } = analyzeContainer(ref, parseContainer(JS)!, PAGE)
    expect(resources.every((r) => r.loading === 'unconfirmed')).toBe(true)
    expect(report.note).toContain('decided by JavaScript')
  })

  it('descarga fallida, formato ilegible y límite de contenedores', async () => {
    const refs: ContainerRef[] = Array.from({ length: MAX_CONTAINERS + 1 }, (_, i) => ({ id: `GTM-LIMIT${i}0`, loading: 'page_load' }))
    const files = { 'GTM-LIMIT00': JS, 'GTM-LIMIT10': 'not a container', 'GTM-LIMIT20': new FetchPageError('TIMEOUT', 'Too slow.') }
    const tm = await analyzeContainers(refs, PAGE, fakeScripts(files))
    expect(tm.containers.map((c) => c.status)).toEqual([
      'analyzed', 'unreadable', 'download_failed', 'download_failed', 'download_failed', 'not_downloaded',
    ])
    expect(tm.containers[2]?.note).toBe('Too slow.')
    expect(tm.containers.slice(1).every((c) => c.services === undefined)).toBe(true)
  })
})

describe('rgpd-asset-check · resultados con GTM', () => {
  const HTML = `<script>(function(w,d,s,l,i){j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;
    })(window,document,'script','dataLayer','GTM-TEST123');</script><img src="https://cdn.other.example.com/a.png">`

  it('quick_scan y full_report incluyen lo que configura el contenedor, marcado como condicional', async () => {
    const page = async () => ({ requestedUrl: PAGE, finalUrl: PAGE, status: 200, html: HTML, bytes: 1, redirects: [] })
    const a = await scanUrl(PAGE, page, fakeScripts({ 'GTM-TEST123': JS }))
    const q = quickScanResult(a)
    expect(q.external_domains.find((d) => d.domain === 'www.googletagmanager.com')?.when).toBe('page_load')
    expect(q.external_domains.find((d) => d.domain === 'google-analytics.com')?.when).toBe('conditional')
    expect(q.unconfirmed_domains.find((d) => d.domain === 'tracker.example.net')?.reasons).toEqual(['gtm_permission'])
    expect(q.tag_manager?.containers[0]?.services).toContain('Google Analytics 4 (G-ABC123, G-CONST123, G-EVT999)')
    expect(q.tag_manager?.containers[0]?.services).toContain('PAUSED: Tag of type hjtc')
    expect(q.conditions.gtm_tag).toBeDefined()
    expect(q.summary).toContain('1 Google Tag Manager container was found (1 read)')
    // El dominio propio (www.example.eu) del HTML personalizado no cuenta como externo.
    expect(q.external_domains.some((d) => d.domain === 'www.example.eu')).toBe(false)

    const r = fullReport(a)
    expect(r.findings.find((f) => f.domain === 'google-analytics.com')).toMatchObject({
      provider: 'Google Analytics',
      risk: 'high',
      when: 'conditional',
      example: expect.stringContaining('via Google Tag Manager (GTM-TEST123: '),
    })
    expect(r.tag_manager?.containers[0]?.services?.[0]?.domains).toEqual(['connect.facebook.net'])
    expect(JSON.stringify(fullReport(await scanUrl(PAGE, page, fakeScripts({ 'GTM-TEST123': JS }))))).toBe(JSON.stringify(r))
  })

  it('si el contenedor no se puede descargar, se dice y no se inventa nada', async () => {
    const a = await withTagManager(analyzeHtml(HTML, PAGE), fakeScripts({}))
    expect(a.tagManager?.[0]).toMatchObject({ id: 'GTM-TEST123', status: 'download_failed' })
    expect(a.external.some((r) => r.kind === 'gtm_tag')).toBe(false)
  })

  it('sin contenedores no se descarga nada', async () => {
    const a = analyzeHtml('<img src="https://x.example.com/a.png">', PAGE)
    const never = async (): Promise<FetchedScript> => {
      throw new Error('no debería descargar')
    }
    expect(await withTagManager(a, never)).toBe(a)
  })
})
