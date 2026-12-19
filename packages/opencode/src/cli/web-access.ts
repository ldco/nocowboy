import { Process } from "../util/process"
import { ServerAuth } from "../server/auth"

/**
 * Phone handoff helpers for `nocowboy web`.
 *
 * Everything here is pure or injectable: the Tailscale probe takes a runner so
 * tests never need a real `tailscale` binary, and the QR encoder is implemented
 * locally (byte mode, level M, versions 1-10) so we do not add a dependency to
 * render a phone-scannable URL.
 */

export interface TailnetInfo {
  available: boolean
  dnsName?: string
  httpsUrl?: string
}

export type ProbeRunner = (cmd: string[]) => Promise<{ code: number; text: string }>

export interface AccessEntry {
  label: string
  url: string
}

export interface AccessPlanInput {
  hostname: string
  port: number
  lanAddresses: string[]
  tailnet: TailnetInfo
  passwordSet: boolean
}

export interface AccessPlan {
  localUrl: string
  boundUrl?: string
  tailnetUrl?: string
  lanUrls: string[]
  serveCommand: string
  qrUrl: string
  entries: AccessEntry[]
  warnings: string[]
}

export interface OutputLine {
  tone: "label" | "warning" | "plain"
  label?: string
  text: string
}

export interface FormatOptions {
  qr?: boolean
  mdns?: string
}

export interface QrCode {
  version: number
  size: number
  mask: number
  modules: boolean[][]
}

const PROBE_TIMEOUT_MS = 1500

/** Wildcard binds: the machine is reachable on every interface, including loopback. */
function isWildcardHostname(hostname: string) {
  const value = hostname.trim().toLowerCase()
  return value === "0.0.0.0" || value === "::" || value === "[::]" || value === "0:0:0:0:0:0:0:0"
}

/** Bracket IPv6 literals so they can be embedded in an http URL. */
function httpUrl(hostname: string, port: number) {
  const host = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname
  return `http://${host}:${port}`
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

export const defaultProbeRunner: ProbeRunner = async (cmd) => {
  try {
    const result = await Process.text(cmd, { nothrow: true, timeout: PROBE_TIMEOUT_MS })
    return { code: result.code, text: result.text }
  } catch {
    return { code: 1, text: "" }
  }
}

/**
 * Detect a running Tailscale. A missing binary, a non-zero exit, a timeout or
 * malformed JSON all mean "not available" — the caller still works without it.
 */
export async function probeTailscale(run: ProbeRunner = defaultProbeRunner): Promise<TailnetInfo> {
  const unavailable: TailnetInfo = { available: false }

  let status: { code: number; text: string }
  try {
    status = await run(["tailscale", "status", "--json"])
  } catch {
    return unavailable
  }
  if (status.code !== 0) return unavailable

  let parsed: unknown
  try {
    parsed = JSON.parse(status.text)
  } catch {
    return unavailable
  }

  if (field(parsed, "BackendState") !== "Running") return unavailable

  const dnsValue = field(field(parsed, "Self"), "DNSName")
  const dnsName = typeof dnsValue === "string" ? dnsValue.replace(/\.$/, "").trim() : ""
  if (!dnsName) return unavailable

  return { available: true, dnsName, httpsUrl: `https://${dnsName}` }
}

export function serveCommand(port: number) {
  return `tailscale serve --bg ${port}`
}

/**
 * Pick the URLs to advertise. Tailscale wins because `tailscale serve` gives
 * HTTPS without opening a port; otherwise LAN addresses are listed with a loud
 * plain-HTTP warning. Unreachable loopback-bound LAN URLs are not advertised.
 */
function planNetworkAccess(
  input: AccessPlanInput, command: string, loopback: boolean, exposed: boolean, entries: AccessEntry[], warnings: string[],
): { tailnetUrl?: string; lanUrls: string[] } {
  const lanUrls: string[] = []
  if (input.tailnet.available && input.tailnet.httpsUrl) {
    entries.push({ label: "Tailnet access", url: input.tailnet.httpsUrl })
    if (!input.passwordSet) {
      warnings.push(
        "Tailnet access relies on your Tailscale ACLs, but the server itself has no password. " +
          "Set NOCOWBOY_SERVER_PASSWORD to require credentials from every device on the tailnet.",
      )
    }
    return { tailnetUrl: input.tailnet.httpsUrl, lanUrls }
  }
  for (const address of input.lanAddresses) {
    const url = `http://${address}:${input.port}`
    lanUrls.push(url)
    entries.push({ label: "Network access", url })
  }
  if (lanUrls.length === 0) warnings.push("No LAN address was detected on this machine.")
  if (loopback) {
    warnings.push(
      `Server is bound to ${input.hostname}, so these LAN addresses are not reachable yet. ` +
        `Restart with --hostname 0.0.0.0 and a password (insecure), or use \`${command}\` with Tailscale.`,
    )
  }
  warnings.push(
    exposed
      ? "Insecure LAN access: the server speaks plain HTTP on the local network. " +
          (input.passwordSet
            ? "A password is required, but the connection is not encrypted."
            : "Set NOCOWBOY_SERVER_PASSWORD before exposing it.")
      : "LAN access is insecure: plain HTTP on the local network, not encrypted. Nothing is exposed while the server stays on loopback.",
  )
  return { tailnetUrl: undefined, lanUrls }
}

export function planAccess(input: AccessPlanInput): AccessPlan {
  const localUrl = `http://localhost:${input.port}`
  const command = serveCommand(input.port)
  const warnings: string[] = []
  const loopback = ServerAuth.isLoopbackHostname(input.hostname)
  const wildcard = isWildcardHostname(input.hostname)
  // A specific non-loopback hostname is bound on one address only: localhost
  // does not reach it, and the bound URL is the only truthful local entry.
  const boundUrl = loopback || wildcard ? undefined : httpUrl(input.hostname, input.port)
  const entries: AccessEntry[] = boundUrl
    ? [{ label: "Bound to", url: boundUrl }]
    : [{ label: "Local access", url: localUrl }]
  const exposed = !loopback
  const { tailnetUrl, lanUrls } = planNetworkAccess(input, command, loopback, exposed, entries, warnings)
  // Prefer the address the listener is actually bound to; a LAN IP only when
  // the server listens on every interface and Tailscale is absent.
  const reachableLan = exposed ? lanUrls[0] : undefined
  const qrUrl = tailnetUrl ?? boundUrl ?? reachableLan ?? localUrl
  return {
    localUrl,
    boundUrl,
    tailnetUrl,
    lanUrls,
    serveCommand: command,
    qrUrl,
    entries,
    warnings,
  }
}

/**
 * Turn a plan into printable lines. The QR block only ever encodes
 * `plan.qrUrl`, which is built from host+path — credentials are never appended.
 */
export function formatAccess(plan: AccessPlan, options: FormatOptions = {}): OutputLine[] {
  const lines: OutputLine[] = []
  for (const entry of plan.entries) lines.push({ tone: "label", label: entry.label, text: entry.url })
  if (plan.tailnetUrl) lines.push({ tone: "label", label: "Serve with", text: plan.serveCommand })
  if (options.mdns) lines.push({ tone: "label", label: "mDNS", text: options.mdns })
  for (const warning of plan.warnings) lines.push({ tone: "warning", text: warning })
  if (options.qr) {
    lines.push({ tone: "plain", text: "" })
    try {
      for (const line of renderQrAnsi(plan.qrUrl)) lines.push({ tone: "plain", text: line })
    } catch {
      lines.push({ tone: "warning", text: "The access URL is too long to render as a QR code." })
    }
  }
  return lines
}

// ---------------------------------------------------------------------------
// QR code (byte mode, error correction level M, versions 1-10)
// ---------------------------------------------------------------------------

interface EcBlocks {
  /** EC codewords per block. */
  ec: number
  /** [block count, data codewords per block] pairs. */
  groups: ReadonlyArray<readonly [number, number]>
}

/** ISO/IEC 18004 error-correction block structure for level M, versions 1-10. */
const EC_M: Record<number, EcBlocks> = {
  1: { ec: 10, groups: [[1, 16]] },
  2: { ec: 16, groups: [[1, 28]] },
  3: { ec: 26, groups: [[1, 44]] },
  4: { ec: 18, groups: [[2, 32]] },
  5: { ec: 24, groups: [[2, 43]] },
  6: { ec: 16, groups: [[4, 27]] },
  7: { ec: 18, groups: [[4, 31]] },
  8: { ec: 22, groups: [[2, 38], [2, 39]] },
  9: { ec: 22, groups: [[3, 36], [2, 37]] },
  10: { ec: 26, groups: [[4, 43], [1, 44]] },
}

const ALIGNMENT: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
}

const FORMAT_MASK = 0x5412
const FORMAT_GENERATOR = 0x537

function dataCapacity(version: number) {
  return EC_M[version].groups.reduce((total, [blocks, data]) => total + blocks * data, 0)
}

function bitLength(value: number) {
  let length = 0
  while (value !== 0) {
    length += 1
    value >>>= 1
  }
  return length
}

/** 15-bit format information for level M and a mask pattern (known vector: mask 0 = 0x5412). */
export function qrFormatBits(mask: number) {
  const data = mask
  let remainder = data << 10
  while (bitLength(remainder) >= 11) remainder ^= FORMAT_GENERATOR << (bitLength(remainder) - 11)
  return ((data << 10) | remainder) ^ FORMAT_MASK
}

/** 18-bit version information for versions 7-10. */
export function qrVersionBits(version: number) {
  let remainder = version << 12
  while (bitLength(remainder) >= 13) remainder ^= 0x1f25 << (bitLength(remainder) - 13)
  return (version << 12) | remainder
}

function chooseVersion(byteLength: number) {
  for (let version = 1; version <= 10; version += 1) {
    const lengthBits = version < 10 ? 8 : 16
    const needed = 4 + lengthBits + byteLength * 8
    if (needed <= dataCapacity(version) * 8) return version
  }
  throw new Error(`QR payload is too long for versions 1-10 (${byteLength} bytes)`)
}

function buildDataCodewords(bytes: Uint8Array, version: number, capacity: number) {
  const bits: number[] = []
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1)
  }

  push(0b0100, 4) // byte mode
  push(bytes.length, version < 10 ? 8 : 16)
  for (const byte of bytes) push(byte, 8)

  const capacityBits = capacity * 8
  push(0, Math.min(4, capacityBits - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)

  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j]
    codewords.push(byte)
  }

  const padding = [0xec, 0x11]
  let index = 0
  while (codewords.length < capacity) {
    codewords.push(padding[index % 2])
    index += 1
  }
  return codewords
}

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

for (let i = 0, value = 1; i < 255; i += 1) {
  GF_EXP[i] = value
  GF_LOG[value] = i
  value <<= 1
  if (value & 0x100) value ^= 0x11d
}
for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255]

function gfMul(a: number, b: number) {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGenerator(degree: number) {
  let poly = [1]
  for (let i = 0; i < degree; i += 1) {
    const next = Array.from({ length: poly.length + 1 }, () => 0)
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i])
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: number[], ecLength: number) {
  const generator = rsGenerator(ecLength)
  const work = [...data, ...Array.from({ length: ecLength }, () => 0)]
  for (let i = 0; i < data.length; i += 1) {
    const factor = work[i]
    if (factor === 0) continue
    for (let j = 0; j < generator.length; j += 1) work[i + j] ^= gfMul(generator[j], factor)
  }
  return work.slice(data.length)
}

function interleave(data: number[], spec: EcBlocks) {
  const groups: number[][] = []
  for (const [blocks, length] of spec.groups) {
    for (let i = 0; i < blocks; i += 1) groups.push(data.splice(0, length))
  }
  const ecBlocks = groups.map((block) => rsRemainder(block, spec.ec))
  const out: number[] = []
  const maxData = Math.max(...groups.map((block) => block.length))
  for (let i = 0; i < maxData; i += 1) {
    for (const block of groups) if (i < block.length) out.push(block[i])
  }
  for (let i = 0; i < spec.ec; i += 1) {
    for (const block of ecBlocks) out.push(block[i])
  }
  return out
}

function maskAt(mask: number, row: number, col: number) {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      throw new Error(`Invalid QR mask ${mask}`)
  }
}

function drawFinder(mark: (row: number, col: number, dark: boolean) => void, top: number, left: number) {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
      const dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
      mark(top + dr, left + dc, dark)
    }
  }
}
function drawAlignment(version: number, mark: (row: number, col: number, dark: boolean) => void) {
  const positions = ALIGNMENT[version]
  const last = positions[positions.length - 1]
  for (const row of positions) {
    for (const col of positions) {
      if ((row === 6 && col === 6) || (row === 6 && col === last) || (row === last && col === 6)) continue
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          mark(row + dr, col + dc, Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0))
        }
      }
    }
  }
}

function reserveFormatAreas(size: number, mark: (row: number, col: number, dark: boolean) => void) {
  // Reserve both format-information copies; the chosen mask writes the values.
  for (let i = 0; i < 15; i += 1) {
    if (i < 6) mark(i, 8, false)
    else if (i < 8) mark(i + 1, 8, false)
    else mark(size - 15 + i, 8, false)
    if (i < 8) mark(8, size - 1 - i, false)
    else if (i === 8) mark(8, 7, false)
    else mark(8, 14 - i, false)
  }
  mark(size - 8, 8, true) // dark module
}
function drawVersionInfo(version: number, size: number, mark: (row: number, col: number, dark: boolean) => void) {
  if (version < 7) return
  const bits = qrVersionBits(version)
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) === 1
    mark(Math.floor(i / 3), (i % 3) + size - 11, dark)
    mark((i % 3) + size - 11, Math.floor(i / 3), dark)
  }
}

function buildBase(version: number) {
  const size = 17 + version * 4
  const modules = Array.from({ length: size }, () => Array.from({ length: size }, () => false))
  const isFunction = Array.from({ length: size }, () => Array.from({ length: size }, () => false))
  const mark = (row: number, col: number, dark: boolean) => {
    if (row < 0 || row >= size || col < 0 || col >= size) return
    modules[row][col] = dark
    isFunction[row][col] = true
  }
  drawFinder(mark, 0, 0)
  drawFinder(mark, 0, size - 7)
  drawFinder(mark, size - 7, 0)
  for (let i = 8; i < size - 8; i += 1) {
    mark(6, i, i % 2 === 0)
    mark(i, 6, i % 2 === 0)
  }
  drawAlignment(version, mark)
  reserveFormatAreas(size, mark)
  drawVersionInfo(version, size, mark)
  return { modules, isFunction }
}

function placeFormat(modules: boolean[][], mask: number) {
  const size = modules.length
  const bits = qrFormatBits(mask)
  for (let i = 0; i < 15; i += 1) {
    const dark = ((bits >>> i) & 1) === 1
    if (i < 6) modules[i][8] = dark
    else if (i < 8) modules[i + 1][8] = dark
    else modules[size - 15 + i][8] = dark

    if (i < 8) modules[8][size - 1 - i] = dark
    else if (i === 8) modules[8][7] = dark
    else modules[8][14 - i] = dark
  }
  modules[size - 8][8] = true
}

function placeData(modules: boolean[][], isFunction: boolean[][], codewords: number[]) {
  const size = modules.length
  const totalBits = codewords.length * 8
  let bit = 0
  let increment = -1
  let row = size - 1

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1
    while (true) {
      for (let offset = 0; offset < 2; offset += 1) {
        const current = col - offset
        if (isFunction[row][current]) continue
        let dark = false
        if (bit < totalBits) {
          const byte = codewords[bit >> 3]
          const shift = 7 - (bit & 7)
          dark = ((byte >>> shift) & 1) === 1
        }
        modules[row][current] = dark
        bit += 1
      }
      row += increment
      if (row < 0 || row >= size) {
        row -= increment
        increment = -increment
        break
      }
    }
  }
}

function runPenalty(size: number, cell: (row: number, col: number) => boolean) {
  let score = 0
  for (let a = 0; a < size; a += 1) {
    let run = 1
    for (let b = 1; b < size; b += 1) {
      if (cell(a, b) === cell(a, b - 1)) run += 1
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }
  return score
}

function blockPenalty(modules: boolean[][]) {
  const size = modules.length
  let score = 0
  for (let row = 0; row < size - 1; row += 1) {
    for (let col = 0; col < size - 1; col += 1) {
      const value = modules[row][col]
      if (modules[row][col + 1] === value && modules[row + 1][col] === value && modules[row + 1][col + 1] === value) {
        score += 3
      }
    }
  }
  return score
}

function patternPenalty(modules: boolean[][]) {
  const size = modules.length
  const pattern = [true, false, true, true, true, false, true, false, false, false, false]
  const reversed = [...pattern].reverse()
  const matches = (value: boolean[], start: number) =>
    pattern.every((expected, index) => value[start + index] === expected) || reversed.every((expected, index) => value[start + index] === expected)
  let score = 0
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col + 11 <= size; col += 1) {
      if (matches(modules[row].slice(col, col + 11), 0)) score += 40
    }
  }
  for (let col = 0; col < size; col += 1) {
    const column = modules.map((row) => row[col])
    for (let row = 0; row + 11 <= size; row += 1) {
      if (matches(column.slice(row, row + 11), 0)) score += 40
    }
  }
  return score
}

function penalty(modules: boolean[][]) {
  const size = modules.length
  let score = runPenalty(size, (row, col) => modules[row][col])
  score += runPenalty(size, (row, col) => modules[col][row])
  score += blockPenalty(modules)
  score += patternPenalty(modules)
  let dark = 0
  for (const row of modules) for (const value of row) if (value) dark += 1
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10
  return score
}

function applyMask(base: boolean[][], isFunction: boolean[][], mask: number) {
  const size = base.length
  const modules = base.map((row) => [...row])
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (!isFunction[row][col] && maskAt(mask, row, col)) modules[row][col] = !modules[row][col]
    }
  }
  placeFormat(modules, mask)
  return { mask, modules, score: penalty(modules) }
}

/**
 * Encode a string as a QR symbol. Byte mode, error correction level M, smallest
 * version that fits. Passing `mask` forces a mask pattern (used to compare
 * against known-good reference symbols).
 */
export function encodeQr(text: string, options: { mask?: number } = {}): QrCode {
  const bytes = new TextEncoder().encode(text)
  const version = chooseVersion(bytes.length)
  const spec = EC_M[version]
  const data = buildDataCodewords(bytes, version, dataCapacity(version))
  const codewords = interleave(data, spec)
  const base = buildBase(version)
  placeData(base.modules, base.isFunction, codewords)

  if (options.mask !== undefined) {
    if (!Number.isInteger(options.mask) || options.mask < 0 || options.mask > 7) {
      throw new Error(`Invalid QR mask ${options.mask}`)
    }
    const forced = applyMask(base.modules, base.isFunction, options.mask)
    return { version, size: base.modules.length, mask: forced.mask, modules: forced.modules }
  }

  let best = applyMask(base.modules, base.isFunction, 0)
  for (let mask = 1; mask < 8; mask += 1) {
    const candidate = applyMask(base.modules, base.isFunction, mask)
    if (candidate.score < best.score) best = candidate
  }
  return { version, size: base.modules.length, mask: best.mask, modules: best.modules }
}

/** Render modules as full-block text with the required 4-module quiet zone. */
export function renderQrModules(modules: boolean[][], quiet = 4): string[] {
  const size = modules.length
  const lines: string[] = []
  for (let row = -quiet; row < size + quiet; row += 1) {
    let line = ""
    for (let col = -quiet; col < size + quiet; col += 1) {
      const dark = row >= 0 && row < size && col >= 0 && col < size && modules[row][col]
      line += dark ? "██" : "  "
    }
    lines.push(line)
  }
  return lines
}

export function renderQr(text: string): string[] {
  return renderQrModules(encodeQr(text).modules)
}

/**
 * Terminal rendering with explicit colors. A plain "██ for dark" matrix is
 * inverted on the usual dark terminal (white foreground = white dark modules),
 * and which way it inverts depends on the user's theme. Fixing the background
 * to black and the foreground to white keeps light modules white and dark
 * modules black for every theme, which is what a phone camera expects.
 */
export function renderQrAnsi(text: string): string[] {
  const modules = encodeQr(text).modules
  const size = modules.length
  const quiet = 4
  const start = "\x1b[40;37;1m"
  const reset = "\x1b[0m"
  const lines: string[] = []
  for (let row = -quiet; row < size + quiet; row += 1) {
    let line = start
    for (let col = -quiet; col < size + quiet; col += 1) {
      const light = row < 0 || row >= size || col < 0 || col >= size || !modules[row][col]
      line += light ? "██" : "  "
    }
    lines.push(line + reset)
  }
  return lines
}
