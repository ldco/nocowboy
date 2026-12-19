interface EmbeddingItem {
  embedding: string | number[]
  [key: string]: any
}

export function decodeEmbeddings(data: EmbeddingItem[]): number[][] {
  return data.map((item) => decodeEmbedding(item.embedding))
}

function decodeEmbedding(embedding: string | number[]): number[] {
  if (typeof embedding !== "string") return embedding as number[]
  const buffer = Buffer.from(embedding, "base64")
  const float32Array = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4)
  return Array.from(float32Array)
}
