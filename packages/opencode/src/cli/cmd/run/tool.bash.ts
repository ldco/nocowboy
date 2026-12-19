export function bashEchoSkip(lines: string[], cmd: string, wd: string, wdRaw: string): number {
  const first = (lines[0] || "").trim()
  const second = (lines[1] || "").trim()
  const dirs = wd ? [wd, wdRaw] : []
  if (dirs.length > 0 && dirs.includes(first) && second === cmd) {
    return 2
  }

  if (first === cmd || first === `$ ${cmd}`) {
    return 1
  }

  if (dirs.some((dir) => first === `${dir} ${cmd}`)) {
    return 1
  }

  return 0
}
