/** Minimal SSE frame parser. Returns a feed(chunk) function and flush().
 *  `data:` lines of one frame are joined with newlines, as the SSE spec says. */
export function createSseParser(onEvent: (data: string) => void): {
  feed(chunk: string): void
  flush(): void
} {
  let buffer = ""

  function emit(frame: string) {
    const data: string[] = []
    for (const rawLine of frame.split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(":")) continue
      const colon = rawLine.indexOf(":")
      const field = colon === -1 ? rawLine : rawLine.slice(0, colon)
      const value = colon === -1 ? "" : rawLine.slice(colon + 1).replace(/^ /, "")
      if (field === "data") data.push(value)
    }
    if (data.length > 0) onEvent(data.join("\n"))
  }

  return {
    feed(chunk) {
      buffer += chunk
      let boundary = buffer.search(/\r?\n\r?\n/)
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary)
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0].length ?? 4
        buffer = buffer.slice(boundary + separator)
        emit(frame)
        boundary = buffer.search(/\r?\n\r?\n/)
      }
    },
    flush() {
      if (buffer.trim()) emit(buffer)
      buffer = ""
    },
  }
}
