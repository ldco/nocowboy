export function extractVectorSize(vectors: unknown): number {
  if (typeof vectors === "number") return vectors
  if (vectors && typeof vectors === "object" && "size" in vectors && typeof vectors.size === "number") {
    return vectors.size
  }
  return 0
}
