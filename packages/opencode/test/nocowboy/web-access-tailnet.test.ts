import { describe, expect, test } from "bun:test"
import {
  encodeQr,
  formatAccess,
  planAccess,
  probeTailscale,
  qrFormatBits,
  qrVersionBits,
  renderQr,
  type AccessPlanInput,
  type TailnetInfo,
} from "../../src/cli/web-access"

const runningTailnet: TailnetInfo = {
  available: true,
  dnsName: "my-machine.tailnet-abc123.ts.net",
  httpsUrl: "https://my-machine.tailnet-abc123.ts.net",
}

const absentTailnet: TailnetInfo = { available: false }

function input(overrides: Partial<AccessPlanInput> = {}): AccessPlanInput {
  return {
    hostname: "127.0.0.1",
    port: 4096,
    lanAddresses: ["192.168.1.20"],
    tailnet: absentTailnet,
    passwordSet: true,
    ...overrides,
  }
}

function rendered(lines: ReturnType<typeof formatAccess>) {
  return lines.map((line) => (line.label ? `${line.label}: ${line.text}` : line.text))
}

describe("tailscale probe", () => {
  test("a running backend exposes the https MagicDNS URL", async () => {
    const calls: string[][] = []
    const info = await probeTailscale(async (cmd) => {
      calls.push(cmd)
      return {
        code: 0,
        text: JSON.stringify({
          BackendState: "Running",
          Self: {
            DNSName: "my-machine.tailnet-abc123.ts.net.",
            TailscaleIPs: ["100.100.1.2", "fd7a:115c:a1e0::1"],
          },
        }),
      }
    })

    expect(calls).toStrictEqual([["tailscale", "status", "--json"]])
    expect(info.available).toBe(true)
    expect(info.dnsName).toBe("my-machine.tailnet-abc123.ts.net")
    expect(info.httpsUrl).toBe("https://my-machine.tailnet-abc123.ts.net")
  })

  test.each(["Stopped", "NeedsLogin", "NoState"])("treats BackendState %s as absent", async (state) => {
    const info = await probeTailscale(async () => ({
      code: 0,
      text: JSON.stringify({ BackendState: state, Self: { DNSName: "host.tailnet.ts.net." } }),
    }))
    expect(info.available).toBe(false)
    expect(info.httpsUrl).toBeUndefined()
  })

  test("a missing binary, a non-zero exit or a timeout never throws", async () => {
    const missing = await probeTailscale(async () => ({ code: 127, text: "" }))
    const thrown = await probeTailscale(async () => {
      throw new Error("ETIMEDOUT")
    })
    const garbage = await probeTailscale(async () => ({ code: 0, text: "not json" }))

    expect(missing.available).toBe(false)
    expect(thrown.available).toBe(false)
    expect(garbage.available).toBe(false)
  })

})

describe("access plan", () => {
  test("with Tailscale it recommends `tailscale serve` and the https tailnet URL", () => {
    const plan = planAccess(input({ tailnet: runningTailnet }))
    const output = rendered(formatAccess(plan)).join("\n")

    expect(plan.boundUrl).toBeUndefined()
    expect(plan.tailnetUrl).toBe("https://my-machine.tailnet-abc123.ts.net")
    expect(plan.qrUrl).toBe("https://my-machine.tailnet-abc123.ts.net")
    expect(output).toContain("Tailnet access: https://my-machine.tailnet-abc123.ts.net")
    expect(output).toContain("Serve with: tailscale serve --bg 4096")
    expect(output).not.toMatch(/Insecure LAN access/)
  })

  test("without Tailscale it lists LAN URLs with an explicit insecure warning", () => {
    const plan = planAccess(
      input({ hostname: "0.0.0.0", tailnet: absentTailnet, lanAddresses: ["192.168.1.20", "10.0.0.7"] }),
    )
    const output = rendered(formatAccess(plan)).join("\n")

    expect(plan.boundUrl).toBeUndefined()
    expect(plan.lanUrls).toStrictEqual(["http://192.168.1.20:4096", "http://10.0.0.7:4096"])
    expect(plan.qrUrl).toBe("http://192.168.1.20:4096")
    expect(output).toContain("Network access: http://192.168.1.20:4096")
    expect(output).toContain("Network access: http://10.0.0.7:4096")
    expect(output).toMatch(/Insecure LAN access/)
    expect(output).toMatch(/plain HTTP/)
  })

  test("a loopback bind lists LAN addresses but marks them as not reachable and keeps the QR local", () => {
    const plan = planAccess(input({ hostname: "127.0.0.1", tailnet: absentTailnet }))
    const output = rendered(formatAccess(plan)).join("\n")

    expect(plan.lanUrls).toStrictEqual(["http://192.168.1.20:4096"])
    expect(plan.qrUrl).toBe("http://localhost:4096")
    expect(output).toContain("Network access: http://192.168.1.20:4096")
    expect(output).toContain("--hostname 0.0.0.0")
    expect(output).toMatch(/LAN access is insecure/)
  })

  test("a specific hostname prints the bound URL and not a misleading localhost line", () => {
    const plan = planAccess(input({ hostname: "app.example.com", tailnet: absentTailnet }))
    const output = rendered(formatAccess(plan)).join("\n")

    expect(plan.boundUrl).toBe("http://app.example.com:4096")
    expect(plan.qrUrl).toBe("http://app.example.com:4096")
    expect(output).toContain("Bound to: http://app.example.com:4096")
    expect(output).not.toContain("Local access:")
    expect(output).toContain("Network access: http://192.168.1.20:4096")
    expect(output).toMatch(/Insecure LAN access/)
  })

  test("IPv6 hostnames are bracketed and a wildcard bind is not a bound address", () => {
    const wildcardPlan = planAccess(input({ hostname: "::", tailnet: absentTailnet }))
    expect(wildcardPlan.boundUrl).toBeUndefined()
    expect(rendered(formatAccess(wildcardPlan)).join("\n")).toContain("Local access: http://localhost:4096")

    const literalPlan = planAccess(input({ hostname: "fd00::1", tailnet: absentTailnet }))
    expect(literalPlan.boundUrl).toBe("http://[fd00::1]:4096")
    expect(rendered(formatAccess(literalPlan)).join("\n")).toContain("Bound to: http://[fd00::1]:4096")
  })

  test("mdns is included when requested", () => {
    const output = rendered(formatAccess(planAccess(input({ tailnet: runningTailnet })), { mdns: "kilo.local:4096" }))
    expect(output).toContain("mDNS: kilo.local:4096")
  })
})

// ---------------------------------------------------------------------------
// Independent matrix decoder used to prove the encoder produced a real symbol.
// ---------------------------------------------------------------------------

const TEST_ALIGNMENT: Record<number, number[]> = {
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

const TEST_BLOCKS: Record<number, { ec: number; groups: [number, number][] }> = {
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

function testMaskAt(mask: number, row: number, col: number) {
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
      throw new Error(`bad mask ${mask}`)
  }
}

function functionMap(version: number) {
  const size = 17 + version * 4
  const map = Array.from({ length: size }, () => Array.from({ length: size }, () => false))
  const mark = (row: number, col: number) => {
    if (row >= 0 && row < size && col >= 0 && col < size) map[row][col] = true
  }

  for (const [top, left] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ]) {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) mark(top + dr, left + dc)
    }
  }

  for (let i = 8; i < size - 8; i += 1) {
    mark(6, i)
    mark(i, 6)
  }

  const positions = TEST_ALIGNMENT[version]
  const last = positions[positions.length - 1]
  for (const row of positions) {
    for (const col of positions) {
      if ((row === 6 && col === 6) || (row === 6 && col === last) || (row === last && col === 6)) continue
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) mark(row + dr, col + dc)
      }
    }
  }

  for (let i = 0; i < 15; i += 1) {
    if (i < 6) mark(i, 8)
    else if (i < 8) mark(i + 1, 8)
    else mark(size - 15 + i, 8)

    if (i < 8) mark(8, size - 1 - i)
    else if (i === 8) mark(8, 7)
    else mark(8, 14 - i)
  }
  mark(size - 8, 8)

  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      mark(Math.floor(i / 3), (i % 3) + size - 11)
      mark((i % 3) + size - 11, Math.floor(i / 3))
    }
  }

  return map
}

function readFormat(modules: boolean[][]) {
  const size = modules.length
  let vertical = 0
  let horizontal = 0
  for (let i = 0; i < 15; i += 1) {
    const vrow = i < 6 ? i : i < 8 ? i + 1 : size - 15 + i
    if (modules[vrow][8]) vertical |= 1 << i

    const hcol = i < 8 ? size - 1 - i : i === 8 ? 7 : 14 - i
    if (modules[8][hcol]) horizontal |= 1 << i
  }
  expect(horizontal).toBe(vertical)
  const masked = vertical ^ 0x5412
  return { ecLevel: (masked >> 13) & 0b11, mask: (masked >> 10) & 0b111, bits: vertical }
}

function readCodewords(modules: boolean[][], mask: number) {
  const size = modules.length
  const version = (size - 17) / 4
  const isFunction = functionMap(version)
  const bits: number[] = []
  let increment = -1
  let row = size - 1

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1
    while (true) {
      for (let offset = 0; offset < 2; offset += 1) {
        const current = col - offset
        if (isFunction[row][current]) continue
        bits.push(modules[row][current] !== testMaskAt(mask, row, current) ? 1 : 0)
      }
      row += increment
      if (row < 0 || row >= size) {
        row -= increment
        increment = -increment
        break
      }
    }
  }

  const codewords: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j]
    codewords.push(byte)
  }
  return codewords
}

function decodeQr(modules: boolean[][]) {
  const size = modules.length
  const version = (size - 17) / 4
  expect(Number.isInteger(version)).toBe(true)

  const format = readFormat(modules)
  const spec = TEST_BLOCKS[version]
  const lengths = spec.groups.flatMap(([blocks, length]) => Array.from({ length: blocks }, () => length))
  const raw = readCodewords(modules, format.mask)

  const blocks = lengths.map((length) => Array.from({ length }, () => 0))
  const maxLength = Math.max(...lengths)
  let index = 0
  for (let i = 0; i < maxLength; i += 1) {
    for (let block = 0; block < lengths.length; block += 1) {
      if (i < lengths[block]) {
        blocks[block][i] = raw[index]
        index += 1
      }
    }
  }

  const data = blocks.flat()
  let position = 0
  const read = (count: number) => {
    let value = 0
    for (let i = 0; i < count; i += 1) {
      const byte = data[position >> 3]
      const bit = 7 - (position & 7)
      value = (value << 1) | ((byte >> bit) & 1)
      position += 1
    }
    return value
  }

  const mode = read(4)
  const length = read(version < 10 ? 8 : 16)
  const bytes: number[] = []
  for (let i = 0; i < length; i += 1) bytes.push(read(8))

  return {
    version,
    mode,
    ecLevel: format.ecLevel,
    mask: format.mask,
    text: new TextDecoder().decode(new Uint8Array(bytes)),
  }
}

const stripAnsi = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "")

function renderedQrLines(lines: ReturnType<typeof formatAccess>) {
  return lines
    .filter((line) => line.tone === "plain" && /^[█ ]+$/.test(stripAnsi(line.text)))
    .map((line) => line.text)
}

/** Plain rendering: a dark module is drawn as a block. */
function matrixFromLines(lines: string[]) {
  const size = lines.length - 8
  return lines.slice(4, lines.length - 4).map((line) => {
    const row: boolean[] = []
    for (let i = 0; i < size; i += 1) {
      row.push(line.slice((i + 4) * 2, (i + 4) * 2 + 2) === "██")
    }
    return row
  })
}

/** CLI rendering: explicit colors draw LIGHT modules as white blocks. */
function matrixFromAnsiLines(lines: string[]) {
  const plain = lines.map(stripAnsi)
  const size = plain.length - 8
  return plain.slice(4, plain.length - 4).map((line) => {
    const row: boolean[] = []
    for (let i = 0; i < size; i += 1) {
      row.push(line.slice((i + 4) * 2, (i + 4) * 2 + 2) !== "██")
    }
    return row
  })
}

function asRows(modules: boolean[][]) {
  return modules.map((row) => row.map((dark) => (dark ? "1" : "0")).join(""))
}

// ---------------------------------------------------------------------------
// QR code
// ---------------------------------------------------------------------------

describe("QR code", () => {
  test("the module matrix round-trips back to the exact URL", () => {
    const url = "https://my-machine.tailnet-abc123.ts.net"
    const qr = encodeQr(url)
    const decoded = decodeQr(qr.modules)

    expect(qr.size).toBe(17 + qr.version * 4)
    expect(decoded.version).toBe(qr.version)
    expect(decoded.ecLevel).toBe(0) // level M
    expect(decoded.mask).toBe(qr.mask)
    expect(decoded.mode).toBe(0b0100) // byte mode
    expect(decoded.text).toBe(url)
  })

  test("has valid finder, timing and quiet-zone structure", () => {
    const url = "https://example.com"
    const qr = encodeQr(url)
    const { size, modules } = qr

    for (const [top, left] of [
      [0, 0],
      [0, size - 7],
      [size - 7, 0],
    ]) {
      for (let dr = 0; dr < 7; dr += 1) {
        for (let dc = 0; dc < 7; dc += 1) {
          const expected = dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
          expect(modules[top + dr][left + dc]).toBe(expected)
        }
      }
    }

    for (let i = 8; i < size - 8; i += 1) {
      expect(modules[6][i]).toBe(i % 2 === 0)
      expect(modules[i][6]).toBe(i % 2 === 0)
    }

    const lines = renderQr(url)
    expect(lines.length).toBe(size + 8)
    expect(lines[0].trim()).toBe("")
    expect(lines[lines.length - 1].trim()).toBe("")
    expect(matrixFromLines(lines)).toStrictEqual(modules)
  })

  test("matches qrencode reference symbols (levels M, versions 2, 3, 7 and 10)", () => {
    const references = [
      {
        name: "version 2-M",
        text: "https://example.com",
        mask: 1,
        rows: [
          "1111111010101010001111111",
          "1000001001101110101000001",
          "1011101011100100101011101",
          "1011101001001110001011101",
          "1011101001010010001011101",
          "1000001011011010001000001",
          "1111111010101010101111111",
          "0000000001001011100000000",
          "1010001100111110100100101",
          "1101110011111101011101011",
          "1001011101110001010011101",
          "0100110011111100100101000",
          "0001111110101101101100001",
          "0110100011101001101100011",
          "1110111010001111111001101",
          "0000000101011010110111000",
          "1100101101000110111110010",
          "0000000010000110100010001",
          "1111111010110000101010001",
          "1000001000000101100010011",
          "1011101001011101111110011",
          "1011101001001000010010110",
          "1011101011001111110111011",
          "1000001001011011111110000",
          "1111111011100110101001001",
        ],
      },
      {
        name: "version 3-M",
        text: "https://my-machine.tailnet-abc123.ts.net",
        mask: 2,
        rows: [
          "11111110001101000111101111111",
          "10000010011011111000101000001",
          "10111010101110000010001011101",
          "10111010101011111101001011101",
          "10111010101101001111101011101",
          "10000010100101110100101000001",
          "11111110101010101010101111111",
          "00000000101010011010000000000",
          "10111110010001111100001111100",
          "01010101000110001011111110001",
          "11010011100000110000010110000",
          "11101001100000101000100101010",
          "10010111101101100100100001100",
          "10010101101000100001111110001",
          "11010010000010111000010111100",
          "10100101011010000011101100010",
          "11101111111000011111000001100",
          "11110000010011000111011010101",
          "10010011011001110000111110100",
          "10000100110101000000110000010",
          "10111111100110111100111110111",
          "00000000111100000010100011111",
          "11111110010000011011101011100",
          "10000010110100110001100010010",
          "10111010111000011100111110111",
          "10111010111101100010100101111",
          "10111010101010011111111111110",
          "10000010010000100010111111010",
          "11111110100011010101000100100",
        ],
      },
      {
        name: "version 7-M",
        text: `https://${"a".repeat(112)}`,
        mask: 1,
        rows: [
          "111111101010011001001111001010101100101111111",
          "100000100011100000010101001000100101001000001",
          "101110101001011010111010111101110101001011101",
          "101110100110101101001010010101010101101011101",
          "101110100011101101001111101010101011101011101",
          "100000101110111111101000101000100000001000001",
          "111111101010101010101010101010101010101111111",
          "000000000110001100111000100010001000000000000",
          "101000110010001010011111101010101011000100101",
          "110010011011110010000000110101010101000110011",
          "001100100111000001111010110111011100100110101",
          "001110011010001101000101000010001000000011000",
          "110101101110001010101101101010101011001011010",
          "110110011000110110100000110101010101010100001",
          "001010100001110111110010110111011100110110101",
          "000001000100010111010101000010001000000011010",
          "101010111100000010101101101010101011001011011",
          "000110000100111000100000110101010101010100001",
          "101011100001100101110010110111011100010110101",
          "010101011100010001010101000010001001100011010",
          "000111111101100100101111101010101011111111011",
          "011010001101100010101000110101010101100011001",
          "110010101110010011111010110111011100101011101",
          "111010001001011001001000100010001000100011010",
          "010111111111000101111111101010101010111110011",
          "111000011011001011011010010101010100010100001",
          "110001101101110011110111010111011101101010101",
          "111001000110011000000101000010001001101001000",
          "011110101101100101011010101010101011010001010",
          "110100011000101110011010010101010100001100001",
          "100101110000100111110111010111011101111110101",
          "100101011011010100100101000010001001101001010",
          "100011101001101010011010101010101011011101011",
          "110110011010110011111010010101010100010100001",
          "000010110000101101110111010111011101101010101",
          "011110011011001100100101000010001001001001010",
          "100110111001110110011111101010101011111111011",
          "000000001011110111101000110101010101100011001",
          "111111101001010111101010110111011100101011101",
          "100000100111000101011000100010001001100011010",
          "101110100010010111111111101010101010111110011",
          "101110100100010111110101010101010100100010011",
          "101110101110010111111101110111011100101010101",
          "100000100110000101001000100010001001010101000",
          "111111101100110110001010101010101011110111001",
        ],
      },
      {
        name: "version 10-M",
        text: `https://${"b".repeat(182)}`,
        mask: 2,
        rows: [
          "111111100001001111110111110111101000011111101011001111111",
          "100000100010000001011100001100000110100010000101001000001",
          "101110101001010100010110100110110100000110101111001011101",
          "101110101011001110001000001000000111101000010001001011101",
          "101110101010001111110111101111110000010111101001001011101",
          "100000101010111000110100011000100110101100000110001000001",
          "111111101010101010101010101010101010101010101010101111111",
          "000000001000111100101000111000101010000110101100100000000",
          "101111100011010101101100001111110111101000010110001111100",
          "101001000010001011010001100111101010010111101001110110101",
          "100110101011110010110010001100000100101100000110001100010",
          "010001010001011000101110110000101101100110101100100111101",
          "111010101011001001101010101100010110101000010110001000000",
          "110111000010011011010101011001101001110111101001110110101",
          "101100101011101000110000001100000110101100000110001100010",
          "010001010101000110101101011110101100000110101100100111101",
          "110001101011001101110010000000010111101000010110011000011",
          "110101000010010101010001100111101000010111101001100110101",
          "101110101011101001111100001100000110101100000110011100010",
          "010111000001000011110000110111001100000100101100100011101",
          "110000100110101101110100001000010111110100010110001000000",
          "110111010110110100100001100111001000000111101001110100001",
          "011100100010001000110100001100100110110100000111001100110",
          "100111000111100011111000110110100100000110101101000111101",
          "100000111101001100101100001000011111101000010110001001000",
          "000111010101110101011001100111101000010111101001110110101",
          "111111111011101000011100011111111110101100000110111110010",
          "000110001110001010110000101000101100000110101101100011101",
          "000010101100001110101100001010110001101000010110101010000",
          "010110001100010000111001111000101100010111101000100010101",
          "001011111011011000011110011111100000101100000110111110010",
          "011000011111000100110000100100001100100110101101001101101",
          "011011101100001010101111110110110111001000010110100110000",
          "100000010100010100111110100000001000010111101001101000111",
          "000011101111011010011111111111100111001100000110110110001",
          "010100000011011010110010100100001100000110101101001101100",
          "010111101000010000100110000100110111101000010110100110000",
          "101011010010001000101101101010001000010111101001101000101",
          "000111101101011111011000000111100110101100000110110110010",
          "011100000101011110111110101010001100011110101101001101101",
          "010100101100110000010000010110110111101000010110101110000",
          "101011010100101000111011100000001000011111101001101001101",
          "010110101100111110100000011111100110100100000110100110110",
          "101111000000111111101110100100010100000110101101101101101",
          "110110111110110001110000010110100111101000010110000011000",
          "101000011110001001100011100001110000010111101001001000101",
          "101001100101010110011000011110100110101100000111110100010",
          "111110011001010111011110100101101010000110101101001001101",
          "000000101111010001010000001111110111101000010110111110000",
          "000000001111000000000011111000101010010111101000100010101",
          "111111100101100000011100001010100100101100000111101010010",
          "100000101000101101011110101000101101100110101100100011101",
          "101110101111000011010110111111110110101000010110111110000",
          "101110101111001010000011001110101001110111101000000110100",
          "101110101101100110011100000000000110101100000111101000000",
          "100000100110110001011011001111101100000110101100010111100",
          "111111101011011111011010010100010111101000010110101100010",
        ],
      },
    ]

    for (const reference of references) {
      const qr = encodeQr(reference.text, { mask: reference.mask })
      expect({ name: reference.name, rows: asRows(qr.modules) }).toStrictEqual({
        name: reference.name,
        rows: reference.rows,
      })
      expect(decodeQr(qr.modules).text).toBe(reference.text)
    }
  })

  test("version 1 has no alignment patterns and still decodes", () => {
    const text = "http://a.b"
    const qr = encodeQr(text)
    const decoded = decodeQr(qr.modules)

    expect(qr.version).toBe(1)
    expect(qr.size).toBe(21)
    expect(decoded.text).toBe(text)
  })

  test("every mask pattern produces a decodable symbol", () => {
    for (let mask = 0; mask < 8; mask += 1) {
      const qr = encodeQr("https://example.com", { mask })
      const decoded = decodeQr(qr.modules)
      expect(decoded.mask).toBe(mask)
      expect(decoded.text).toBe("https://example.com")
    }
  })

  test("rejects payloads that do not fit version 10", () => {
    expect(() => encodeQr("x".repeat(214))).toThrow()
    expect(encodeQr("x".repeat(213)).version).toBe(10)
  })

  test("format and version BCH values match the specification", () => {
    expect(qrFormatBits(0)).toBe(0x5412)
    expect(qrFormatBits(1)).toBe(0x5125)
    expect(qrFormatBits(2)).toBe(0x5e7c)
    expect(qrVersionBits(7)).toBe(0x07c94)
    expect(qrVersionBits(10)).toBe(0x0a4d3)
  })
})

describe("`nocowboy web --qr` output", () => {
  test("contains a scannable QR encoding exactly the selected URL", () => {
    const plan = planAccess(input({ tailnet: runningTailnet }))
    const lines = formatAccess(plan, { qr: true })
    const qr = renderedQrLines(lines)

    expect(qr.length).toBeGreaterThan(0)
    expect(matrixFromAnsiLines(qr)).toStrictEqual(encodeQr(plan.qrUrl).modules)
    expect(decodeQr(matrixFromAnsiLines(qr)).text).toBe("https://my-machine.tailnet-abc123.ts.net")
  })

  test("the QR payload and printed output never contain the password or credentials", () => {
    const secret = "correct-horse-battery-staple"
    const previous = process.env.NOCOWBOY_SERVER_PASSWORD
    process.env.NOCOWBOY_SERVER_PASSWORD = secret
    try {
      const plan = planAccess(input({ tailnet: runningTailnet, passwordSet: true }))
      const lines = formatAccess(plan, { qr: true })
      const text = rendered(lines).join("\n")
      const decoded = decodeQr(matrixFromAnsiLines(renderedQrLines(lines)))

      expect(plan.qrUrl).toBe(plan.tailnetUrl!)
      expect(decoded.text).toBe(plan.qrUrl)
      expect(decoded.text).not.toContain(secret)
      expect(text).not.toContain(secret)
      expect(text).not.toContain("nocowboy:")

      const url = new URL(plan.qrUrl)
      expect(url.username).toBe("")
      expect(url.password).toBe("")
      expect(url.search).toBe("")
    } finally {
      if (previous === undefined) delete process.env.NOCOWBOY_SERVER_PASSWORD
      else process.env.NOCOWBOY_SERVER_PASSWORD = previous
    }
  })

  test("falls back to the LAN URL without Tailscale and still emits a QR", () => {
    const plan = planAccess(input({ hostname: "0.0.0.0", lanAddresses: ["192.168.1.20"] }))
    const lines = formatAccess(plan, { qr: true })
    const decoded = decodeQr(matrixFromAnsiLines(renderedQrLines(lines)))

    expect(decoded.text).toBe("http://192.168.1.20:4096")
  })
})
