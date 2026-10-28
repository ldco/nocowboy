/** Magic packet layout: 6 bytes of 0xFF followed by the 6-byte MAC repeated 16 times. */
export const MAGIC_PACKET_SIZE = 6 + 16 * 6

const MAC_HEX = /^[0-9a-f]{12}$/i
const IPV4_OCTET = /^(0|[1-9]\d{0,2})$/

/**
 * Normalises `aa:bb:cc:dd:ee:ff`, `aa-bb-cc-dd-ee-ff` or `aabbccddeeff` into
 * six bytes. Anything else is rejected — the MAC is configuration, never input.
 */
export function parseMac(mac: string): Uint8Array {
  const hex = mac.replace(/[:-]/g, "")
  if (!MAC_HEX.test(hex)) throw new Error(`invalid MAC address: ${JSON.stringify(mac)}`)
  const bytes = new Uint8Array(6)
  for (let index = 0; index < 6; index++) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

export function formatMac(mac: Uint8Array): string {
  return Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join(":")
}

export function isIpv4(value: string): boolean {
  const parts = value.split(".")
  if (parts.length !== 4) return false
  return parts.every((part) => IPV4_OCTET.test(part) && Number(part) <= 255)
}

/** Builds the 102-byte packet from the configured MAC only. */
export function buildMagicPacket(mac: string | Uint8Array): Uint8Array {
  const bytes = typeof mac === "string" ? parseMac(mac) : mac
  if (bytes.length !== 6) throw new Error(`invalid MAC byte length: ${bytes.length}`)
  const packet = new Uint8Array(MAGIC_PACKET_SIZE)
  packet.fill(0xff, 0, 6)
  for (let repeat = 0; repeat < 16; repeat++) {
    packet.set(bytes, 6 + repeat * 6)
  }
  return packet
}
