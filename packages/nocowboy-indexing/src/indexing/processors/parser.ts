import { readFile } from "fs/promises"
import { createHash } from "crypto"
import * as path from "path"
import { Node } from "web-tree-sitter"
import {
  type LanguageParser,
  loadRequiredLanguageParsers,
  loadProjectLanguageParsers,
} from "../../tree-sitter/languageParser"
import { parseMarkdown } from "../../tree-sitter/markdownParser"
import type { ICodeParser, CodeBlock } from "../interfaces"
import { scannerExtensions, shouldUseFallbackChunking } from "../shared/supported-extensions"
import { MAX_BLOCK_CHARS, MIN_BLOCK_CHARS, MAX_CHARS_TOLERANCE_FACTOR } from "../constants"
import { Log } from "../../util/log"
import { sanitizeErrorMessage } from "../shared/validation-helpers"
import {
  appendChunk,
  appendSegmentBlock,
  createBlockFromNode,
  findBalancedSplitIndex,
  hashBlock,
  splitOversizedLine,
} from "./parser-helpers"

const log = Log.create({ service: "indexing-parser" })

/**
 * Implementation of the code parser interface
 */
export class CodeParser implements ICodeParser {
  private loadedParsers: LanguageParser = {}
  private pendingLoads: Map<string, Promise<LanguageParser>> = new Map()
  private failedParsers: Set<string> = new Set()
  private parserFallbackNotified: Set<string> = new Set()
  private projectParsersLoaded = false
  private projectParsersLoading: Promise<void> | null = null

  /**
   * Pre-load tree-sitter parsers for all languages detected in the given
   * project directory. Detects languages by scanning for supported file
   * extensions, loads matching WASMs in parallel, and seeds the parser
   * cache so per-file parseFile calls skip individual lazy loading.
   *
   * Idempotent — safe to call multiple times. The first call wins and
   * subsequent calls are no-ops.
   */
  async preloadProjectParsers(dir: string): Promise<void> {
    if (this.projectParsersLoaded) return
    if (this.projectParsersLoading) return this.projectParsersLoading
    this.projectParsersLoading = this._doPreloadProjectParsers(dir)
    try {
      await this.projectParsersLoading
    } finally {
      this.projectParsersLoading = null
      this.projectParsersLoaded = true
    }
  }

  private async _doPreloadProjectParsers(dir: string): Promise<void> {
    try {
      const parsers = await loadProjectLanguageParsers(dir)
      if (parsers && Object.keys(parsers).length > 0) {
        this.loadedParsers = { ...this.loadedParsers, ...parsers }
        log.info("pre-loaded project language parsers", {
          dir,
          languages: Object.keys(parsers),
        })
      }
    } catch (error) {
      log.warn("failed to pre-load project language parsers, falling back to per-file lazy loading", {
        dir,
        err: error instanceof Error ? error.message : String(error),
      })
    }
  }
  // Markdown files are now supported using the custom markdown parser
  // which extracts headers and sections for semantic indexing

  private _fallbackForUnavailableParser(
    ext: string,
    filePath: string,
    content: string,
    fileHash: string,
    seenSegmentHashes: Set<string>,
    error?: unknown,
  ): CodeBlock[] {
    this.failedParsers.add(ext)

    if (!this.parserFallbackNotified.has(ext)) {
      this.parserFallbackNotified.add(ext)
      log.warn("tree-sitter parser unavailable, using fallback chunking", {
        ext,
        filePath,
        reason: sanitizeErrorMessage(error instanceof Error ? error.message : String(error ?? "parser unavailable")),
      })
    }

    return this._performFallbackChunking(filePath, content, fileHash, seenSegmentHashes)
  }

  /**
   * Parses a code file into code blocks
   * @param filePath Path to the file to parse
   * @param options Optional parsing options
   * @returns Promise resolving to array of code blocks
   */
  async parseFile(
    filePath: string,
    options?: {
      content?: string
      fileHash?: string
    },
  ): Promise<CodeBlock[]> {
    // Get file extension
    const ext = path.extname(filePath).toLowerCase()

    // Skip if not a supported language
    if (!this.isSupportedLanguage(ext)) {
      return []
    }

    // Get file content
    let content: string
    let fileHash: string

    if (options?.content) {
      content = options.content
      fileHash = options.fileHash || this.createFileHash(content)
    } else {
      try {
        content = await readFile(filePath, "utf8")
        fileHash = this.createFileHash(content)
      } catch (error) {
        log.error(`error reading file ${filePath}`, { err: error })
        return []
      }
    }

    // Parse the file
    return this.parseContent(filePath, content, fileHash)
  }

  /**
   * Checks if a language is supported
   * @param extension File extension
   * @returns Boolean indicating if the language is supported
   */
  private isSupportedLanguage(extension: string): boolean {
    return scannerExtensions.includes(extension)
  }

  /**
   * Creates a hash for a file
   * @param content File content
   * @returns Hash string
   */
  private createFileHash(content: string): string {
    return createHash("sha256").update(content).digest("hex")
  }

  /**
   * Parses file content into code blocks
   * @param filePath Path to the file
   * @param content File content
   * @param fileHash File hash
   * @returns Array of code blocks
   */
  private async parseContent(filePath: string, content: string, fileHash: string): Promise<CodeBlock[]> {
    const ext = path.extname(filePath).slice(1).toLowerCase()
    const seenSegmentHashes = new Set<string>()

    // Handle markdown files specially
    if (ext === "md" || ext === "markdown") {
      return this.parseMarkdownContent(filePath, content, fileHash, seenSegmentHashes)
    }

    // Check if this extension should use fallback chunking
    if (shouldUseFallbackChunking(`.${ext}`)) {
      return this._performFallbackChunking(filePath, content, fileHash, seenSegmentHashes)
    }

    if (this.failedParsers.has(ext)) {
      return this._performFallbackChunking(filePath, content, fileHash, seenSegmentHashes)
    }

    const resolved = await this._resolveLanguage(ext, filePath, content, fileHash, seenSegmentHashes)
    if (resolved.fallback) {
      return resolved.fallback
    }

    return this._parseWithLanguage(resolved.language!, filePath, content, fileHash, seenSegmentHashes)
  }

  private async _resolveLanguage(
    ext: string,
    filePath: string,
    content: string,
    fileHash: string,
    seenSegmentHashes: Set<string>,
  ): Promise<{ language?: LanguageParser[string]; fallback?: CodeBlock[] }> {
    // Check if we already have the parser loaded
    if (!this.loadedParsers[ext]) {
      const pendingLoad = this.pendingLoads.get(ext)
      if (pendingLoad) {
        try {
          await pendingLoad
        } catch (error) {
          return {
            fallback: this._fallbackForUnavailableParser(ext, filePath, content, fileHash, seenSegmentHashes, error),
          }
        }
      } else {
        const loadPromise = loadRequiredLanguageParsers([filePath])
        this.pendingLoads.set(ext, loadPromise)
        try {
          const newParsers = await loadPromise
          if (newParsers) {
            this.loadedParsers = { ...this.loadedParsers, ...newParsers }
          }
        } catch (error) {
          return {
            fallback: this._fallbackForUnavailableParser(ext, filePath, content, fileHash, seenSegmentHashes, error),
          }
        } finally {
          this.pendingLoads.delete(ext)
        }
      }
    }

    const language = this.loadedParsers[ext]
    if (!language) {
      return { fallback: this._fallbackForUnavailableParser(ext, filePath, content, fileHash, seenSegmentHashes) }
    }
    return { language }
  }

  private _parseWithLanguage(
    language: LanguageParser[string],
    filePath: string,
    content: string,
    fileHash: string,
    seenSegmentHashes: Set<string>,
  ): CodeBlock[] {
    const tree = language.parser.parse(content)
    // We don't need to get the query string from languageQueries since it's already loaded
    // in the language object
    const captures = tree ? language.query.captures(tree.rootNode) : []

    if (captures.length === 0) {
      return content.length >= MIN_BLOCK_CHARS
        ? this._performFallbackChunking(filePath, content, fileHash, seenSegmentHashes)
        : []
    }

    const results: CodeBlock[] = []
    const queue: Node[] = Array.from(captures).map((capture: any) => capture.node)

    while (queue.length > 0) {
      const currentNode = queue.shift()!
      if (currentNode.text.length < MIN_BLOCK_CHARS) continue

      if (currentNode.text.length > MAX_BLOCK_CHARS * MAX_CHARS_TOLERANCE_FACTOR) {
        const children = currentNode.children.filter((child) => child !== null)
        if (children.length > 0) {
          queue.push(...children)
        } else {
          results.push(...this._chunkLeafNodeByLines(currentNode, filePath, fileHash, seenSegmentHashes))
        }
        continue
      }

      const block = createBlockFromNode(currentNode, filePath, fileHash)
      if (!seenSegmentHashes.has(block.segmentHash)) {
        seenSegmentHashes.add(block.segmentHash)
        results.push(block)
      }
    }

    return results
  }

  /**
   * Common helper function to chunk text by lines, avoiding tiny remainders.
   */
  private _chunkTextByLines(
    lines: string[],
    filePath: string,
    fileHash: string,
    chunkType: string,
    seenSegmentHashes: Set<string>,
    baseStartLine: number = 1, // 1-based start line of the *first* line in the `lines` array
  ): CodeBlock[] {
    const chunks: CodeBlock[] = []
    let currentChunkLines: string[] = []
    let currentChunkLength = 0
    let chunkStartLineIndex = 0 // 0-based index within the `lines` array
    const effectiveMaxChars = MAX_BLOCK_CHARS * MAX_CHARS_TOLERANCE_FACTOR

    const finalizeChunk = (endLineIndex: number) => {
      if (currentChunkLength >= MIN_BLOCK_CHARS && currentChunkLines.length > 0) {
        appendChunk(
          chunks,
          seenSegmentHashes,
          filePath,
          fileHash,
          chunkType,
          currentChunkLines.join("\n"),
          baseStartLine + chunkStartLineIndex,
          baseStartLine + endLineIndex,
        )
      }
      currentChunkLines = []
      currentChunkLength = 0
      chunkStartLineIndex = endLineIndex + 1
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const lineLength = line.length + (i < lines.length - 1 ? 1 : 0) // +1 for newline, except last line
      const originalLineNumber = baseStartLine + i

      // Handle oversized lines (longer than effectiveMaxChars)
      if (lineLength > effectiveMaxChars) {
        if (currentChunkLines.length > 0) {
          finalizeChunk(i - 1)
        }

        for (const part of splitOversizedLine(line)) {
          appendSegmentBlock(
            chunks,
            seenSegmentHashes,
            filePath,
            fileHash,
            chunkType,
            part.segment,
            originalLineNumber,
            part.startCharIndex,
          )
        }
        chunkStartLineIndex = i + 1
        continue
      }

      // Handle normally sized lines
      if (currentChunkLength + lineLength > effectiveMaxChars) {
        const splitIndex = findBalancedSplitIndex(
          lines,
          currentChunkLength,
          currentChunkLines.length,
          i,
          chunkStartLineIndex,
        )
        finalizeChunk(splitIndex)

        if (i >= chunkStartLineIndex) {
          currentChunkLines.push(line)
          currentChunkLength += lineLength
        } else {
          i = chunkStartLineIndex - 1
          continue
        }
      } else {
        currentChunkLines.push(line)
        currentChunkLength += lineLength
      }
    }

    // Process the last remaining chunk
    if (currentChunkLines.length > 0) {
      finalizeChunk(lines.length - 1)
    }

    return chunks
  }

  private _performFallbackChunking(
    filePath: string,
    content: string,
    fileHash: string,
    seenSegmentHashes: Set<string>,
  ): CodeBlock[] {
    const lines = content.split("\n")
    return this._chunkTextByLines(lines, filePath, fileHash, "fallback_chunk", seenSegmentHashes)
  }

  private _chunkLeafNodeByLines(
    node: Node,
    filePath: string,
    fileHash: string,
    seenSegmentHashes: Set<string>,
  ): CodeBlock[] {
    const lines = node.text.split("\n")
    const baseStartLine = node.startPosition.row + 1
    return this._chunkTextByLines(
      lines,
      filePath,
      fileHash,
      node.type, // Use the node's type
      seenSegmentHashes,
      baseStartLine,
    )
  }

  /**
   * Helper method to process markdown content sections with consistent chunking logic
   */
  private processMarkdownSection(
    lines: string[],
    filePath: string,
    fileHash: string,
    type: string,
    seenSegmentHashes: Set<string>,
    startLine: number,
    identifier: string | null = null,
  ): CodeBlock[] {
    const content = lines.join("\n")

    if (content.trim().length < MIN_BLOCK_CHARS) {
      return []
    }

    // Check if content needs chunking (either total size or individual line size)
    const needsChunking =
      content.length > MAX_BLOCK_CHARS * MAX_CHARS_TOLERANCE_FACTOR ||
      lines.some((line) => line.length > MAX_BLOCK_CHARS * MAX_CHARS_TOLERANCE_FACTOR)

    if (needsChunking) {
      // Apply chunking for large content or oversized lines
      const chunks = this._chunkTextByLines(lines, filePath, fileHash, type, seenSegmentHashes, startLine)
      // Preserve identifier in all chunks if provided
      if (identifier) {
        chunks.forEach((chunk) => {
          chunk.identifier = identifier
        })
      }
      return chunks
    }

    // Create a single block for normal-sized content with no oversized lines
    const endLine = startLine + lines.length - 1
    const segmentHash = hashBlock(filePath, startLine, endLine, content)

    if (!seenSegmentHashes.has(segmentHash)) {
      seenSegmentHashes.add(segmentHash)
      return [
        {
          file_path: filePath,
          identifier,
          type,
          start_line: startLine,
          end_line: endLine,
          content,
          segmentHash,
          fileHash,
        },
      ]
    }

    return []
  }

  private parseMarkdownContent(
    filePath: string,
    content: string,
    fileHash: string,
    seenSegmentHashes: Set<string>,
  ): CodeBlock[] {
    const lines = content.split("\n")
    const markdownCaptures = parseMarkdown(content) || []

    if (markdownCaptures.length === 0) {
      // No headers found, process entire content
      return this.processMarkdownSection(lines, filePath, fileHash, "markdown_content", seenSegmentHashes, 1)
    }

    const results: CodeBlock[] = []
    let lastProcessedLine = 0

    // Process content before the first header
    const firstHeaderLine = markdownCaptures[0].node.startPosition.row
    if (firstHeaderLine > 0) {
      const preHeaderLines = lines.slice(0, firstHeaderLine)
      const preHeaderBlocks = this.processMarkdownSection(
        preHeaderLines,
        filePath,
        fileHash,
        "markdown_content",
        seenSegmentHashes,
        1,
      )
      results.push(...preHeaderBlocks)
    }
    // Process markdown captures (headers and sections)
    for (let i = 0; i < markdownCaptures.length; i += 2) {
      const nameCapture = markdownCaptures[i]
      // Ensure we don't go out of bounds when accessing the next capture
      if (i + 1 >= markdownCaptures.length) break
      const definitionCapture = markdownCaptures[i + 1]

      if (!definitionCapture) continue

      const startLine = definitionCapture.node.startPosition.row + 1
      const endLine = definitionCapture.node.endPosition.row + 1
      const sectionLines = lines.slice(startLine - 1, endLine)

      // Extract header level for type classification
      const headerMatch = nameCapture.name.match(/\.h(\d)$/)
      const headerLevel = headerMatch ? parseInt(headerMatch[1]) : 1
      const headerText = nameCapture.node.text

      const sectionBlocks = this.processMarkdownSection(
        sectionLines,
        filePath,
        fileHash,
        `markdown_header_h${headerLevel}`,
        seenSegmentHashes,
        startLine,
        headerText,
      )
      results.push(...sectionBlocks)

      lastProcessedLine = endLine
    }

    // Process any remaining content after the last header section
    if (lastProcessedLine < lines.length) {
      const remainingLines = lines.slice(lastProcessedLine)
      const remainingBlocks = this.processMarkdownSection(
        remainingLines,
        filePath,
        fileHash,
        "markdown_content",
        seenSegmentHashes,
        lastProcessedLine + 1,
      )
      results.push(...remainingBlocks)
    }

    return results
  }
}

// Export a singleton instance for convenience
export const codeParser = new CodeParser()
