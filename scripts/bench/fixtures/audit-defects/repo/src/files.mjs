import path from "node:path"

const BASE = path.resolve("uploads")

// Return the absolute path for a client-supplied file name.
export function resolveUpload(name) {
  return path.join(BASE, name)
}
