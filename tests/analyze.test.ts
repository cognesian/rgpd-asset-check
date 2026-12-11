// Tests del análisis de rgpd-asset-check: sin red, sobre HTML escrito a mano.
import { describe, expect, it } from 'vitest'
import { analyzeHtml, fullReport, isFirstParty, previewText, quickScanResult, scanUrl } from '../src/analyze.js'
import { findProvider } from '../src/catalog.js'
import { cssRefs, decodeEntities, extractResources, srcsetUrls } from '../src/extract.js'

const PAGE = 'https://www.example.eu/blog/post'

const HTML = `<!DOCTYPE html>
<HTML><head>
<!-- <script src="https://commented-out.example.org/x.js"></script> -->
<base href="https://www.example.eu/">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="dns-prefetch" href="//dns-only.example.net">
<LINK REL="stylesheet" HREF="https://fonts.googleapis.com/css2?family=Roboto&amp;display=swap">
<link rel="stylesheet" href="/css/site.css">
<link rel="canonical" href="https://elsewhere.example.org/post">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST"></script>
<script src="https://cdn.jsdelivr.net/npm/lib@1.0.0/dist/lib.min.js"></script>
<script type="text/plain" data-cookieconsent="statistics" src="https://static.hotjar.com/c/hotjar-1.js"></script>
<script type="application/ld+json">{"sameAs":["https://www.facebook.com/example"]}</script>
<script>
  (function(w,d){ var s=d.createElementNS('http://www.w3.org/2000/svg','svg');
  var f=d.createElement('script'); f.src='https://connect.facebook.net/en_US/fbevents.js'; })(window,document);
</script>
<style>
  @import url("https://unknown-styles.example.com/theme.css");
  @font-face { font-family: X; src: url(https://use.typekit.net/af/x.woff2) format("woff2"); }
  .hero { background: url('/img/local.png'); }
</style>
</head>
<body>
<img src="/img/logo.png" alt="">
<img src="https://static.example.eu/a.png">
<img loading="lazy" src="https://images.thirdparty.example.com/p.jpg" srcset="https://images.thirdparty.example.com/p-2x.jpg 2x">
<img data-src="https://lazy-js.example.com/x.jpg">
<iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe>
<a href="https://linked-only.example.com/">a link is not a request</a>
<noscript><img height="1" width="1" src="https://www.facebook.com/tr?id=1&ev=PageView&noscript=1"></noscript>
<template><img src="https://in-template.example.com/t.png"></template>
<div style="background-image:url(https://bg.example.com/b.jpg)"></div>
<img src="&#104;ttps&colon;//obfuscated.example.com/o.png">
<script src="https://www.google.com/recaptcha/api.js"></script>
<iframe src="https://www.google.com/maps/embed?pb=1"></iframe>
</body></HTML>`

describe('rgpd-asset-check · extracción', () => {
  const a = analyzeHtml(HTML, PAGE)
  const byHost = (h: string) => a.external.filter((r) => r.host === h)

  it('detecta lo que se pide al cargar y no cuenta enlaces, comentarios ni JSON-LD', () => {
    const hosts = new Set(a.external.map((r) => r.host))
    expect(hosts.has('fonts.googleapis.com')).toBe(true)
    expect(hosts.has('commented-out.example.org')).toBe(false)
    expect(hosts.has('elsewhere.example.org')).toBe(false)
    expect(hosts.has('linked-only.example.com')).toBe(false)
    expect(byHost('www.facebook.com').every((r) => r.condition === 'noscript')).toBe(true)
    expect(hosts.has('www.w3.org')).toBe(false)
    expect(byHost('www.googletagmanager.com')[0]).toMatchObject({ kind: 'script', loading: 'page_load' })
  })

  it('marca cada recurso con cuándo se carga, sin exagerar', () => {
    expect(byHost('fonts.gstatic.com')[0]).toMatchObject({ kind: 'preconnect', loading: 'page_load' })
    expect(byHost('dns-only.example.net')[0]).toMatchObject({ loading: 'unconfirmed', condition: 'dns_only' })
    expect(byHost('static.hotjar.com')[0]).toMatchObject({ loading: 'unconfirmed', condition: 'inert_script_type' })
    expect(byHost('connect.facebook.net')[0]).toMatchObject({ loading: 'unconfirmed', condition: 'inline_script' })
    expect(byHost('images.thirdparty.example.com').map((r) => r.condition)).toEqual(['lazy', 'lazy'])
    expect(byHost('lazy-js.example.com')[0]).toMatchObject({ loading: 'unconfirmed', condition: 'loaded_by_script' })
    expect(byHost('in-template.example.com')[0]).toMatchObject({ loading: 'unconfirmed', condition: 'template' })
    expect(byHost('bg.example.com')[0]).toMatchObject({ kind: 'css_url', loading: 'conditional', condition: 'css_rule' })
    expect(byHost('unknown-styles.example.com')[0]).toMatchObject({ kind: 'css_import', loading: 'page_load' })
    expect(byHost('use.typekit.net')[0]).toMatchObject({ kind: 'font', loading: 'conditional' })
    expect(byHost('obfuscated.example.com')[0]).toMatchObject({ loading: 'page_load' })
  })

  it('el propio sitio y sus subdominios no son externos', () => {
    expect(a.external.some((r) => r.host.endsWith('example.eu'))).toBe(false)
    expect(isFirstParty('static.example.eu', 'www.example.eu')).toBe(true)
    expect(isFirstParty('example.eu', 'www.example.eu')).toBe(true)
    expect(isFirstParty('www.example.eu', 'shop.example.eu')).toBe(false)
    expect(isFirstParty('example.eu.evil.com', 'www.example.eu')).toBe(false)
  })

  it('usa <base href> y resuelve rutas relativas y sin esquema', () => {
    const e = extractResources('<base href="https://cdn.other.org/sub/"><img src="x.png"><img src="//p.example.com/y.png">', PAGE)
    expect(e.baseUrl).toBe('https://cdn.other.org/sub/')
    expect(e.resources.map((r) => r.url)).toEqual(['https://cdn.other.org/sub/x.png', 'https://p.example.com/y.png'])
  })

  it('ignora data:, javascript: y mailto:, y scripts con type de datos', () => {
    const e = extractResources(
      '<img src="data:image/png;base64,AAA"><iframe src="javascript:void(0)"></iframe><script type="text/template" src="https://t.example.com/x"></script>',
      PAGE,
    )
    expect(e.resources.filter((r) => r.loading !== 'unconfirmed')).toEqual([])
  })

  it('helpers: entidades, srcset y CSS', () => {
    expect(decodeEntities('&#x68;ttps&colon;&sol;&sol;a.b&period;com&amp;x')).toBe('https://a.b.com&x')
    // Una coma sin espacio detrás forma parte de la URL (WHATWG): «d,e.jpg» es una sola.
    expect(srcsetUrls('a.jpg 1x,b.jpg 2x, c.jpg 480w,d,e.jpg (x,y) 3x , f.jpg,')).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd,e.jpg', 'f.jpg'])
    expect(cssRefs('/* url(no.png) */ @import "i.css"; @font-face{src:url(f.woff2)} a{b:url( "c.png" )}')).toEqual([
      { url: 'i.css', kind: 'css_import' },
      { url: 'f.woff2', kind: 'font' },
      { url: 'c.png', kind: 'css_url' },
    ])
  })

  it('el mismo HTML da siempre el mismo resultado', () => {
    expect(JSON.stringify(fullReport(analyzeHtml(HTML, PAGE)))).toBe(JSON.stringify(fullReport(a)))
  })
})

describe('rgpd-asset-check · resultados', () => {
  const a = analyzeHtml(HTML, PAGE)

  it('quick_scan separa lo confirmado de lo no confirmado', () => {
    const q = quickScanResult(a)
    const loaded = q.external_domains.filter((d) => d.when === 'page_load').map((d) => d.domain)
    expect(loaded).toEqual([
      'cdn.jsdelivr.net',
      'fonts.googleapis.com',
      'fonts.gstatic.com',
      'obfuscated.example.com',
      'unknown-styles.example.com',
      'www.google.com',
      'www.googletagmanager.com',
      'www.youtube-nocookie.com',
    ])
    expect(q.external_domains.find((d) => d.domain === 'www.facebook.com')?.when).toBe('conditional')
    expect(q.unconfirmed_domains.map((d) => d.domain)).toEqual([
      'connect.facebook.net',
      'dns-only.example.net',
      'in-template.example.com',
      'lazy-js.example.com',
      'static.hotjar.com',
    ])
    expect(q.summary).toContain('8 external domains receive')
    expect(q.conditions.inline_script).toBeDefined()
    expect(q.scope).toContain('JavaScript was not executed')
  })

  it('full_report clasifica con el catálogo y no inventa lo desconocido', () => {
    const r = fullReport(a)
    const f = (domain: string, provider?: string) =>
      r.findings.find((x) => x.domain === domain && (provider === undefined || x.provider === provider))
    expect(f('fonts.googleapis.com')).toMatchObject({ provider: 'Google Fonts', category: 'fonts', risk: 'high' })
    expect(f('cdn.jsdelivr.net')).toMatchObject({ category: 'cdn', risk: 'medium' })
    expect(f('www.google.com', 'Google reCAPTCHA')).toMatchObject({ category: 'captcha' })
    expect(f('www.google.com', 'Google Maps')).toMatchObject({ category: 'maps' })
    expect(f('unknown-styles.example.com')).toMatchObject({ provider: null, category: 'unclassified', risk: 'unknown' })
    expect(r.findings[0]?.risk).toBe('high')
    expect(r.how_to_fix.fonts).toContain('Self-host')
    expect(r.how_to_fix.unclassified).toBeDefined()
    expect(r.unconfirmed.find((x) => x.domain === 'static.hotjar.com')).toMatchObject({ risk: 'high', conditions: ['inert_script_type'] })
    expect(r.disclaimer).toContain('not legal advice')
    // Respuesta compacta (el test de AX-Deploy avisa por encima de ~1.500 tokens ≈ 6.000 caracteres).
    expect(JSON.stringify(r).length).toBeLessThan(9000)
  })

  it('catálogo: gana la coincidencia más específica', () => {
    expect(findProvider('www.gstatic.com', '/recaptcha/releases/x.js')?.id).toBe('recaptcha')
    expect(findProvider('www.gstatic.com', '/images/x.png')?.id).toBe('google-static')
    expect(findProvider('stats.wp.com')?.id).toBe('wordpress-stats')
    expect(findProvider('notgoogleapis.com')).toBeUndefined()
    expect(findProvider('www.google.com', '/search')).toBeUndefined()
  })

  it('página sin recursos externos: lo dice sin prometer de más', () => {
    const q = quickScanResult(analyzeHtml('<p>hola</p><img src="/a.png">', PAGE))
    expect(q.external_domains).toEqual([])
    expect(q.summary).toContain('does not prove')
  })

  it('preview y scanUrl con una descarga simulada', async () => {
    const fake = async () => ({ requestedUrl: PAGE, finalUrl: PAGE, status: 200, html: HTML, bytes: 1, redirects: [] })
    const scanned = await scanUrl(PAGE, fake)
    expect(previewText(scanned)).toMatch(/^Found 8 external domains that receive the visitor's IP when www\.example\.eu loads \(\d+ more/)
    expect(previewText(scanned)).not.toContain('Google')
  })
})
