import { createHash } from "crypto"
import type { Node } from "web-tree-sitter"
import type { CodeBlock } from "../interfaces"
import {
  MAX_BLOCK_CHARS,
  MIN_BLOCK_CHARS,
  MIN_CHUNK_REMAINDER_CHARS,
} from "../constants"

export function hashBlock(filePath: string, startLine: number, endLine: number, content: string): string {
  return createHash("sha256")
    .update(`${filePath}-${startLine}-${endLine}-${content.length}-${content.slice(0, 100)}`)
    .digest("hex")
}

export function appendChunk(
  chunks: CodeBlock[],
  seenSegmentHashes: Set<string>,
  filePath: string,
  fileHash: string,
  chunkType: string,
  content: string,
  startLine: number,
  endLine: number,
): void {
  const segmentHash = hashBlock(filePath, startLine, endLine, content)
  if (seenSegmentHashes.has(segmentHash)) return
  seenSegmentHashes.add(segmentHash)
  chunks.push({
    file_path: filePath,
    identifier: null,
    type: chunkType,
    start_line: startLine,
    end_line: endLine,
    content,
    segmentHash,
    fileHash,
  })
}

export function appendSegmentBlock(
  chunks: CodeBlock[],
  seenSegmentHashes: Set<string>,
  filePath: string,
  fileHash: string,
  chunkType: string,
  segment: string,
  originalLineNumber: number,
  startCharIndex: number,
): void {
  const segmentHash = createHash("sha256")
    .update(
      `${filePath}-${originalLineNumber}-${originalLineNumber}-${startCharIndex}-${segment.length}-${segment.slice(0, 100)}`,
    )
    .digest("hex")
  if (seenSegmentHashes.has(segmentHash)) return
  seenSegmentHashes.add(segmentHash)
  chunks.push({
    file_path: filePath,
    identifier: null,
    type: `${chunkType}_segment`,
    start_line: originalLineNumber,
    end_line: originalLineNumber,
    content: segment,
    segmentHash,
    fileHash,
  })
}

export function splitOversizedLine(line: string): Array<{ segment: string; startCharIndex: number }> {
  const parts: Array<{ segment: string; startCharIndex: number }> = []
  let remainingLineContent = line
  let currentSegmentStartChar = 0
  while (remainingLineContent.length > 0) {
    const segment = remainingLineContent.substring(0, MAX_BLOCK_CHARS)
    remainingLineContent = remainingLineContent.substring(MAX_BLOCK_CHARS)
    parts.push({ segment, startCharIndex: currentSegmentStartChar })
    currentSegmentStartChar += MAX_BLOCK_CHARS
  }
  return parts
}

export function findBalancedSplitIndex(
  lines: string[],
  currentChunkLength: number,
  currentChunkLinesCount: number,
  i: number,
  chunkStartLineIndex: number,
): number {
  let splitIndex = i - 1
  if (currentChunkLength < MIN_BLOCK_CHARS || currentChunkLinesCount <= 1) return splitIndex
  let remainderLength = 0
  for (let j = i; j < lines.length; j++) {
    remainderLength += lines[j].length + (j < lines.length - 1 ? 1 : 0)
  }
  if (remainderLength >= MIN_CHUNK_REMAINDER_CHARS) return splitIndex
  for (let k = i - 2; k >= chunkStartLineIndex; k--) {
    const potentialChunkLines = lines.slice(chunkStartLineIndex, k + 1)
    const potentialChunkLength = potentialChunkLines.join("\n").length + 1
    const potentialNextChunkLength = lines.slice(k + 1).join("\n").length + 1
    if (potentialChunkLength >= MIN_BLOCK_CHARS && potentialNextChunkLength >= MIN_CHUNK_REMAINDER_CHARS) {
      splitIndex = k
      break
    }
  }
  return splitIndex
}

export function createBlockFromNode(node: Node, filePath: string, fileHash: string): CodeBlock {
  const identifier =
    node.childForFieldName("name")?.text ||
    node.children.find((c) => c?.type === "identifier")?.text ||
    null
  const start_line = node.startPosition.row + 1
  const end_line = node.endPosition.row + 1
  const content = node.text
  return {
    file_path: filePath,
    identifier,
    type: node.type,
    start_line,
    end_line,
    content,
    segmentHash: hashBlock(filePath, start_line, end_line, content),
    fileHash,
  }
}
