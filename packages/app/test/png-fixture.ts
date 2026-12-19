import { inflateSync } from "node:zlib"

export type RgbImage = { width: number; height: number; data: Uint8Array }

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function unfilterRow(filter: number, line: Uint8Array, previous: Uint8Array, channels: number): Uint8Array {
  const stride = line.length
  const current = new Uint8Array(stride)
  for (let x = 0; x < stride; x++) {
    const left = x >= channels ? current[x - channels] : 0
    const up = previous[x]
    const upLeft = x >= channels ? previous[x - channels] : 0
    let value = line[x]
    if (filter === 1) value = (value + left) & 0xff
    else if (filter === 2) value = (value + up) & 0xff
    else if (filter === 3) value = (value + ((left + up) >> 1)) & 0xff
    else if (filter === 4) value = (value + paeth(left, up, upLeft)) & 0xff
    else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`)
    current[x] = value
  }
  return current
}

/** Minimal PNG decoder for the maskable-icon check (8-bit truecolour, no interlace). */
export function decodeRgbPng(bytes: Uint8Array): RgbImage {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idat: Uint8Array[] = []
  while (offset < bytes.length) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7])
    const start = offset + 8
    if (type === "IHDR") {
      width = view.getUint32(start)
      height = view.getUint32(start + 4)
      bitDepth = bytes[start + 8]
      colorType = bytes[start + 9]
    } else if (type === "IDAT") {
      idat.push(bytes.subarray(start, start + length))
    }
    offset = start + length + 4
    if (type === "IEND") break
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG: depth ${bitDepth} color ${colorType}`)
  }
  const channels = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat.map((chunk) => Buffer.from(chunk))))
  const stride = width * channels
  const data = new Uint8Array(width * height * channels)
  let previous = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    const current = unfilterRow(filter, line, previous, channels)
    data.set(current, y * stride)
    previous = current
  }
  return { width, height, data }
}
