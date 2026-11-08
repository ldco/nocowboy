#!/usr/bin/env bun
/**
 * Reproducible roadmap width benchmark (roadmap item `harness-width-8-benchmark`).
 *
 * Runs one fixed 20-item synthetic set at widths 4/6/8 (and 10/12 to decide the
 * cap) through the real batch selector and metrics model. Deterministic: no
 * wall-clock reads, no provider calls, no randomness at run time.
 *
 *   bun run scripts/benchmark-width.ts
 *   bun run scripts/benchmark-width.ts --widths 4,6,8 --base 4 --max 8
 *   bun run scripts/benchmark-width.ts --json
 *   bun run scripts/benchmark-width.ts --markdown
 */

import { runWidthBenchmarkCli } from "../packages/opencode/src/nocowboy/roadmap/width-benchmark"

function flag(name: string): boolean {
  return process.argv.includes(name)
}

function value(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  return process.argv[index + 1]
}

process.exitCode = runWidthBenchmarkCli({
  widths: value("--widths"),
  base: value("--base"),
  max: value("--max"),
  json: flag("--json"),
  markdown: flag("--markdown"),
})
