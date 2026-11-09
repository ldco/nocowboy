#!/usr/bin/env bun
// Reproducer for the harness benchmark (roadmap item `docs-harness-benchmark`).
//
//   bun run scripts/bench/cli.ts --dry-run --date 2026-11-09
//   bun run scripts/bench/cli.ts --check --date 2026-11-09
//   bun run scripts/bench/cli.ts --recorded results/codex.json --date 2026-11-09
//
// The run is local and deterministic: fixtures are copied to a temp directory,
// a mocked agent applies the fixture's reference patch, and the hidden grader
// decides pass/fail. No provider is contacted, so no score can be invented.

import { runBenchCli } from "./command"

process.exitCode = await runBenchCli(process.argv.slice(2))
