// Catálogo fijo de proveedores conocidos. Es la única fuente de la clasificación: un host que no está aquí se
// devuelve como «sin clasificar» (riesgo `unknown`), nunca se adivina. Cambiar este archivo = subir
// `rulesetVersion` en ax.config.json (va en cada audit_receipt).

export type Category =
  | 'fonts'
  | 'cdn'
  | 'analytics'
  | 'tag_manager'
  | 'advertising'
  | 'session_recording'
  | 'social'
  | 'video'
  | 'maps'
  | 'captcha'
  | 'consent'
  | 'payments'
  | 'chat'
  | 'shared_hosting'
  | 'unclassified'

/**
 * Riesgo orientativo (escala propia, documentada en `RISK_SCALE`): no es una valoración jurídica.
 * `unknown` = el host no está en el catálogo.
 */
export type Risk = 'high' | 'medium' | 'low' | 'unknown'

export interface Provider {
  id: string
  name: string
  /** Hosts del proveedor. Casa el host exacto o cualquier subdominio suyo. */
  hosts: readonly string[]
  /** Si se indica, además la ruta debe empezar por uno de estos prefijos. */
  paths?: readonly string[]
  category: Exclude<Category, 'unclassified'>
  risk: Exclude<Risk, 'unknown'>
  /** Por qué ese riesgo, en una frase. */
  why: string
}

const TRACKING_WHY = 'Third-party tracking service: receives the IP and browsing data on every page view.'

export const PROVIDERS: readonly Provider[] = [
  // Fuentes
  {
    id: 'google-fonts',
    name: 'Google Fonts',
    hosts: ['fonts.googleapis.com', 'fonts.gstatic.com'],
    category: 'fonts',
    risk: 'high',
    why:
      "Fonts loaded from Google's servers. A German court (LG München I, 20 Jan 2022, 3 O 17493/20) ruled that " +
      "doing so without consent unlawfully disclosed the visitor's IP to Google.",
  },
  {
    id: 'adobe-fonts',
    name: 'Adobe Fonts (Typekit)',
    hosts: ['typekit.net', 'use.typekit.com'],
    category: 'fonts',
    risk: 'medium',
    why: 'Fonts served by Adobe: the IP reaches a third party on every page view.',
  },
  {
    id: 'font-awesome',
    name: 'Font Awesome CDN',
    hosts: ['fontawesome.com'],
    category: 'fonts',
    risk: 'medium',
    why: 'Icon font served by a third-party CDN: the IP reaches it on every page view.',
  },
  {
    id: 'bunny-fonts',
    name: 'Bunny Fonts',
    hosts: ['fonts.bunny.net'],
    category: 'fonts',
    risk: 'medium',
    why: 'Fonts served by a third-party CDN: the IP reaches it on every page view.',
  },
  // CDN de librerías
  {
    id: 'google-hosted-libraries',
    name: 'Google Hosted Libraries',
    hosts: ['ajax.googleapis.com'],
    category: 'cdn',
    risk: 'medium',
    why: 'Library served from Google: the IP reaches a third party on every page view.',
  },
  {
    id: 'google-static',
    name: 'Google static content (gstatic)',
    hosts: ['www.gstatic.com', 'ssl.gstatic.com'],
    category: 'cdn',
    risk: 'medium',
    why: 'File served from Google: the IP reaches a third party on every page view.',
  },
  { id: 'jsdelivr', name: 'jsDelivr', hosts: ['cdn.jsdelivr.net', 'fastly.jsdelivr.net'], category: 'cdn', risk: 'medium', why: 'Public CDN: the IP reaches a third party on every page view.' },
  { id: 'cdnjs', name: 'cdnjs (Cloudflare)', hosts: ['cdnjs.cloudflare.com'], category: 'cdn', risk: 'medium', why: 'Public CDN: the IP reaches a third party on every page view.' },
  { id: 'unpkg', name: 'unpkg', hosts: ['unpkg.com'], category: 'cdn', risk: 'medium', why: 'Public CDN: the IP reaches a third party on every page view.' },
  { id: 'jquery-cdn', name: 'jQuery CDN', hosts: ['code.jquery.com'], category: 'cdn', risk: 'medium', why: 'Public CDN: the IP reaches a third party on every page view.' },
  { id: 'bootstrapcdn', name: 'BootstrapCDN', hosts: ['bootstrapcdn.com'], category: 'cdn', risk: 'medium', why: 'Public CDN: the IP reaches a third party on every page view.' },
  { id: 'wordpress-cdn', name: 'WordPress.com / Jetpack CDN', hosts: ['s.w.org', 'wp.com'], category: 'cdn', risk: 'medium', why: 'Files served by WordPress.com (Automattic): the IP reaches a third party.' },
  { id: 'gravatar', name: 'Gravatar', hosts: ['gravatar.com'], category: 'cdn', risk: 'medium', why: 'Avatar images from Automattic; the image URL usually carries a hash of the commenter\'s e-mail.' },
  // Analítica, etiquetas, publicidad, grabación de sesiones
  { id: 'google-tag-manager', name: 'Google Tag Manager / gtag.js', hosts: ['googletagmanager.com'], category: 'tag_manager', risk: 'high', why: 'Loads Google tags (analytics, ads) that track visitors.' },
  { id: 'google-analytics', name: 'Google Analytics', hosts: ['google-analytics.com', 'analytics.google.com'], category: 'analytics', risk: 'high', why: TRACKING_WHY },
  { id: 'google-ads', name: 'Google Ads / DoubleClick', hosts: ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com'], category: 'advertising', risk: 'high', why: 'Advertising and conversion tracking.' },
  { id: 'wordpress-stats', name: 'Jetpack Stats', hosts: ['stats.wp.com', 'pixel.wp.com'], category: 'analytics', risk: 'high', why: TRACKING_WHY },
  { id: 'meta', name: 'Meta (Facebook) Pixel / widgets', hosts: ['connect.facebook.net', 'facebook.com', 'facebook.net'], category: 'advertising', risk: 'high', why: 'Meta tracking for advertising and social plugins.' },
  { id: 'instagram', name: 'Instagram embeds', hosts: ['instagram.com', 'cdninstagram.com'], category: 'social', risk: 'high', why: 'Social embed from Meta: tracks visitors.' },
  { id: 'twitter', name: 'X (Twitter) widgets', hosts: ['platform.twitter.com', 'syndication.twitter.com', 'twimg.com'], category: 'social', risk: 'high', why: 'Social widget: tracks visitors.' },
  { id: 'linkedin', name: 'LinkedIn Insight Tag', hosts: ['snap.licdn.com', 'px.ads.linkedin.com'], category: 'advertising', risk: 'high', why: 'Advertising and conversion tracking.' },
  { id: 'tiktok', name: 'TikTok Pixel', hosts: ['analytics.tiktok.com'], category: 'advertising', risk: 'high', why: 'Advertising and conversion tracking.' },
  { id: 'bing-uet', name: 'Microsoft Advertising (UET)', hosts: ['bat.bing.com'], category: 'advertising', risk: 'high', why: 'Advertising and conversion tracking.' },
  { id: 'pinterest', name: 'Pinterest tag', hosts: ['ct.pinterest.com', 'assets.pinterest.com', 's.pinimg.com'], category: 'advertising', risk: 'high', why: 'Advertising and social tracking.' },
  { id: 'comscore', name: 'Comscore (Scorecard Research)', hosts: ['scorecardresearch.com'], category: 'analytics', risk: 'high', why: 'Audience measurement by a third party.' },
  { id: 'carbon-ads', name: 'Carbon Ads', hosts: ['carbonads.com', 'carbonads.net'], category: 'advertising', risk: 'high', why: 'Third-party advertising network.' },
  { id: 'clarity', name: 'Microsoft Clarity', hosts: ['clarity.ms'], category: 'session_recording', risk: 'high', why: 'Records how visitors use the page (clicks, scrolls).' },
  { id: 'hotjar', name: 'Hotjar', hosts: ['hotjar.com', 'hotjar.io'], category: 'session_recording', risk: 'high', why: 'Records how visitors use the page (clicks, scrolls).' },
  { id: 'hubspot', name: 'HubSpot', hosts: ['hs-scripts.com', 'hs-analytics.net', 'hsforms.net', 'hs-banner.com', 'hscollectedforms.net'], category: 'analytics', risk: 'high', why: 'Marketing tracking and forms.' },
  { id: 'disqus', name: 'Disqus', hosts: ['disqus.com', 'disquscdn.com'], category: 'social', risk: 'high', why: 'Comment widget with advertising tracking.' },
  { id: 'cloudflare-insights', name: 'Cloudflare Web Analytics', hosts: ['static.cloudflareinsights.com', 'cloudflareinsights.com'], category: 'analytics', risk: 'medium', why: 'Cookieless analytics, but the IP still reaches a third party on every page view.' },
  { id: 'plausible', name: 'Plausible Analytics', hosts: ['plausible.io'], category: 'analytics', risk: 'medium', why: 'Cookieless analytics, but the IP still reaches a third party on every page view.' },
  { id: 'fathom', name: 'Fathom Analytics', hosts: ['usefathom.com'], category: 'analytics', risk: 'medium', why: 'Cookieless analytics, but the IP still reaches a third party on every page view.' },
  { id: 'matomo-cloud', name: 'Matomo Cloud', hosts: ['matomo.cloud'], category: 'analytics', risk: 'medium', why: 'Hosted analytics: the IP reaches a third party on every page view.' },
  // Vídeo y mapas
  { id: 'youtube', name: 'YouTube', hosts: ['youtube.com', 'youtube-nocookie.com', 'ytimg.com', 'youtu.be'], category: 'video', risk: 'high', why: 'Google video player: loads Google tracking as soon as it is embedded (also in "nocookie" mode).' },
  { id: 'vimeo', name: 'Vimeo', hosts: ['player.vimeo.com', 'vimeo.com', 'vimeocdn.com'], category: 'video', risk: 'high', why: 'Third-party video player loaded with the page.' },
  { id: 'google-maps', name: 'Google Maps', hosts: ['maps.googleapis.com', 'maps.gstatic.com', 'maps.google.com'], category: 'maps', risk: 'high', why: 'Google map embed: the IP and usage reach Google.' },
  { id: 'google-maps-embed', name: 'Google Maps', hosts: ['www.google.com', 'google.com'], paths: ['/maps'], category: 'maps', risk: 'high', why: 'Google map embed: the IP and usage reach Google.' },
  { id: 'openstreetmap', name: 'OpenStreetMap tiles', hosts: ['tile.openstreetmap.org'], category: 'maps', risk: 'medium', why: 'Map tiles from a third-party server: the IP reaches it.' },
  // Captcha, consentimiento, pagos, chat
  { id: 'recaptcha', name: 'Google reCAPTCHA', hosts: ['www.google.com', 'google.com', 'www.gstatic.com'], paths: ['/recaptcha'], category: 'captcha', risk: 'high', why: 'Google bot detection: collects device and behaviour data.' },
  { id: 'recaptcha-net', name: 'Google reCAPTCHA', hosts: ['recaptcha.net'], category: 'captcha', risk: 'high', why: 'Google bot detection: collects device and behaviour data.' },
  { id: 'hcaptcha', name: 'hCaptcha', hosts: ['hcaptcha.com'], category: 'captcha', risk: 'medium', why: 'Third-party bot detection: collects device data.' },
  { id: 'turnstile', name: 'Cloudflare Turnstile', hosts: ['challenges.cloudflare.com'], category: 'captcha', risk: 'medium', why: 'Third-party bot detection: collects device data.' },
  { id: 'cookiebot', name: 'Cookiebot', hosts: ['cookiebot.com', 'cookiebot.eu'], category: 'consent', risk: 'medium', why: 'Consent tool loaded from a third party before any consent is given.' },
  { id: 'onetrust', name: 'OneTrust', hosts: ['cookielaw.org', 'onetrust.com'], category: 'consent', risk: 'medium', why: 'Consent tool loaded from a third party before any consent is given.' },
  { id: 'usercentrics', name: 'Usercentrics', hosts: ['usercentrics.eu'], category: 'consent', risk: 'medium', why: 'Consent tool loaded from a third party before any consent is given.' },
  { id: 'stripe', name: 'Stripe', hosts: ['js.stripe.com', 'm.stripe.network', 'stripe.com'], category: 'payments', risk: 'low', why: 'Payment provider; usually needed to take the payment.' },
  { id: 'paypal', name: 'PayPal', hosts: ['paypal.com', 'paypalobjects.com'], category: 'payments', risk: 'low', why: 'Payment provider; usually needed to take the payment.' },
  { id: 'intercom', name: 'Intercom', hosts: ['intercom.io', 'intercomcdn.com'], category: 'chat', risk: 'medium', why: 'Chat widget loaded from a third party on every page view.' },
  { id: 'tawk', name: 'tawk.to', hosts: ['tawk.to'], category: 'chat', risk: 'medium', why: 'Chat widget loaded from a third party on every page view.' },
  // Alojamiento compartido: sabemos qué servicio es, no quién publica el archivo.
  {
    id: 'shared-hosting',
    name: 'Shared cloud hosting / CDN (operator not identifiable)',
    hosts: ['cloudfront.net', 'amazonaws.com', 'azureedge.net', 'akamaized.net', 'akamaihd.net', 'b-cdn.net', 'netlify.app', 'vercel.app', 'github.io', 'pages.dev', 'web.app', 'firebaseapp.com'],
    category: 'shared_hosting',
    risk: 'medium',
    why: 'Hosting used by many customers: the host does not say who publishes the file. It may be yours or a third party.',
  },
]

/** Escala de riesgo (orientativa, no jurídica). */
export const RISK_SCALE =
  'high = tracking, advertising, embedded third-party players/maps or a court-tested case (Google Fonts); ' +
  'medium = third-party file host or service that receives the IP but is easy to replace or self-host; ' +
  'low = third party usually needed for a function the visitor asks for (e.g. payment); ' +
  'unknown = not in the catalog, not classified.'

/** Cómo corregirlo, por categoría (una vez por informe, para que la respuesta sea corta). */
export const FIX_BY_CATEGORY: Record<Category, string> = {
  fonts:
    'Self-host the fonts: download the font files (WOFF2) and serve them from your own domain with @font-face; ' +
    'remove the <link>/@import to the provider.',
  cdn:
    'Self-host the file: download the exact version (or install it with npm) and serve it from your own domain; ' +
    'keep the same integrity hash if you use one.',
  analytics:
    'Load it only after the visitor consents (block it in your consent tool), or switch to a self-hosted tool. ' +
    'A tracking service cannot be "self-hosted as a file": the service itself receives the data.',
  tag_manager:
    'Load the tag manager and its tags only after the visitor consents, or move tagging to your own server.',
  advertising: 'Load it only after the visitor consents (prior blocking in your consent tool).',
  session_recording: 'Load it only after the visitor consents, or remove it.',
  social:
    'Replace the embed or widget with a plain link, or load it only after a click/consent (two-click solution).',
  video:
    'Show a local preview image with a play button and load the player only after a click/consent ' +
    '(two-click solution); or host the video file yourself.',
  maps: 'Show a static map image or a link, and load the interactive map only after a click/consent; or self-host the tiles.',
  captcha:
    'Load it only on the pages that need it (forms), inform visitors, or use a self-hosted alternative.',
  consent: 'Check that a data processing agreement covers it, or self-host an open-source consent tool.',
  payments: 'Load it only on the checkout pages that need it.',
  chat: 'Load the chat only after a click or consent (e.g. a local "Chat with us" button).',
  shared_hosting:
    'Find out who publishes the file. If it is yours, serve it from your main domain; if it is a third party, ' +
    'self-host the file or load it only after consent.',
  unclassified:
    'Not in the catalog: identify who operates this host. If it is a static file (script, style, font, image), ' +
    'serve it from your own domain; if it is a service, load it only after consent.',
}

/** Busca el proveedor de un host (y ruta). Determinista: gana la coincidencia más específica. */
export function findProvider(host: string, path = '/'): Provider | undefined {
  let best: Provider | undefined
  let bestScore = -1
  for (const p of PROVIDERS) {
    const h = p.hosts.find((x) => host === x || host.endsWith(`.${x}`))
    if (!h) continue
    if (p.paths && !p.paths.some((pre) => path === pre || path.startsWith(pre.endsWith('/') ? pre : `${pre}/`) || path.startsWith(`${pre}?`))) {
      continue
    }
    const score = h.length + (p.paths ? 1000 : 0)
    if (score > bestScore) {
      best = p
      bestScore = score
    }
  }
  return best
}
