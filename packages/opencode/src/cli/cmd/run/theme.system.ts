import type { RGBA } from "@opentui/core"

export function systemAnsi(color: (index: number) => RGBA) {
  return {
    red: color(1),
    green: color(2),
    yellow: color(3),
    blue: color(4),
    magenta: color(5),
    cyan: color(6),
    red_bright: color(9),
    green_bright: color(10),
  }
}
