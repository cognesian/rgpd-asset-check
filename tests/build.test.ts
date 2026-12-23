// El paquete que genera `ax-deploy build`, comprobado como lo haría cualquier constructor: con el CLI instalado en
// node_modules y arrancando el server.js generado. Sin red: no se llama a las herramientas que descargan webs (eso
// lo hace `npm run smoke`, que ejecuta `ax-deploy test` contra una web real).
import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { beforeAll, describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..')
const OUT = join(ROOT, 'ax-dist')
const read = (f: string) => readFileSync(join(OUT, f), 'utf8')

beforeAll(async () => {
  await promisify(execFile)(join(ROOT, 'node_modules', '.bin', 'ax-deploy'), ['build'], { cwd: ROOT })
}, 120_000)

/** Cliente JSON-RPC mínimo por stdio, sin SDK: saluda y pide la lista de herramientas. */
async function listTools(): Promise<{ name: string; description: string }[]> {
  const { AX_LICENSE_KEY: _omit, ...env } = process.env
  const child = spawn(process.execPath, [join(OUT, 'server.js')], { stdio: ['pipe', 'pipe', 'ignore'], env })
  const pending = new Map<number, (msg: { result?: unknown }) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line) as { id?: number; result?: unknown }
    if (typeof msg.id === 'number') pending.get(msg.id)?.(msg)
  })
  const send = (m: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const request = (id: number, method: string, params: object) =>
    new Promise<{ result?: unknown }>((res) => {
      pending.set(id, res)
      send({ id, method, params })
    })
  try {
    await request(1, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'raw-client', version: '0.0.1' },
    })
    send({ method: 'notifications/initialized' })
    const list = await request(2, 'tools/list', {})
    return (list.result as { tools: { name: string; description: string }[] }).tools
  } finally {
    child.kill()
  }
}

describe('rgpd-asset-check · build', () => {
  it('genera el paquete con sus dos herramientas', () => {
    const pkg = JSON.parse(read('package.json'))
    const sj = JSON.parse(read('server.json'))
    expect(pkg.name).toBe('rgpd-asset-check')
    expect(pkg.version).toBe('0.4.0')
    expect(sj.name).toBe('io.github.cognesian/rgpd-asset-check')
    expect(pkg.mcpName).toBe(sj.name)
    expect(sj.repository).toEqual({ url: 'https://github.com/cognesian/rgpd-asset-check', source: 'github' })
    expect(read('server.js')).toContain('sandbox-api.polar.sh/v1/checkout-links/')
    // `value` de full_report: viaja en el servidor y sale en PAYMENT_REQUIRED.
    expect(read('server.js')).toContain('For each domain in the catalog, it names the provider and an indicative risk')
  })

  it('descripción de una frase, con la marca de demo, que cabe en el registro oficial (máx. 100)', () => {
    const desc = JSON.parse(read('server.json')).description as string
    expect(desc).toBe("GDPR check of which third-party domains get your website visitors' IP (demo, test payments only).")
    expect(desc.length).toBeLessThanOrEqual(100)
    expect(read('README.md')).toMatch(/DEMO WITH TEST PAYMENTS: paid tools use the Polar sandbox/)
  })

  it('el agente ve en tools/list los problemas que resuelve cada herramienta y, en la de pago, el precio', async () => {
    const tools = await listTools()
    expect(tools.map((t) => t.name)).toEqual(['quick_scan', 'full_report'])
    const [quick, full] = tools
    expect(quick?.description).toContain("Problems it solves:\n- Does my website leak its visitors' IP addresses to third parties?")
    expect(quick?.description).toContain('- ¿Mi web filtra la IP de sus visitantes a terceros (RGPD)?')
    expect(full?.description).toContain('Problems it solves:\n- How do I fix or self-host')
    expect(full?.description).toContain('Paid tool: 9 USD, one-time payment, through Polar. Test mode (Polar sandbox)')
    expect(full?.description.indexOf('Problems it solves:')).toBeLessThan(full?.description.indexOf('Paid tool:') ?? 0)
  }, 30_000)

  it('kit de altas sin avisos de repositorio compartido y con la línea de HOL de una frase', () => {
    const hol = read('altas/hol-plugins.md')
    expect(hol).toContain(
      "- [RGPD Asset Check](https://github.com/cognesian/rgpd-asset-check) - MCP server: GDPR check of which " +
        "third-party domains get your website visitors' IP (demo, test payments only).",
    )
    expect(JSON.parse(read('altas/glama.json'))).toEqual(JSON.parse(readFileSync(join(ROOT, 'glama.json'), 'utf8')))
  })
})
