# NoCowboy — Competitive analysis (historical snapshot)

> **SUPERSEDED.** This file is the 2026-06-24 competitive snapshot, kept as a
> historical record. It is not a source of current claims and it is not
> maintained. For current, code-anchored comparisons use
> [`docs/WHY_NOCOWBOY.md`](../WHY_NOCOWBOY.md) and its Russian counterpart
> [`docs/ru/WHY_NOCOWBOY.ru.md`](../ru/WHY_NOCOWBOY.ru.md). For measured results
> use [`docs/analysis/harness-benchmark-2026-11-09.md`](../analysis/harness-benchmark-2026-11-09.md),
> which publishes `not measured — reason` instead of invented scores.
>
> The duplicate competitor tables and the June "market differentiation" section
> were removed: they contradicted each other and the code. What remains is the
> list of claims that were wrong or unverifiable, with the correction and the
> anchor that corrects it.

## What this file was

A 2026-06-24 assessment of NoCowboy against other terminal and IDE coding
agents, re-checked against the code on 2026-11-02 (v1.8.8). It was written when
the product was a two-month-old fork and most comparisons were aspirational. The
honest parts of it survived; the marketing parts did not.

## Corrections (verified 2026-11-11)

| 2026-06-24 claim | Verdict | Correction and anchor |
|---|---|---|
| "NoCowboy TUI: Rust, not built yet" | **wrong** | The harness is TypeScript on Bun with a SolidJS TUI (`packages/opencode/src/cli/cmd/tui`), shipped as a compiled binary (`packages/opencode/script/build.ts`). |
| "200+ providers via LiteLLM" | **wrong** | There is no LiteLLM in this tree. The catalog comes from the bundled `models.dev` snapshot and AI SDK provider wiring (`packages/opencode/src/provider/models.ts`, `packages/opencode/src/nocowboy/provider/models-snapshot.ts`). The count of providers is whatever the snapshot contains; no "200+" claim is measured. |
| "Shared MCP server architecture: one set of servers for all sessions" | **superseded** | MCP servers run as daemons with a recorded build identity; a daemon is reused only when its build is not provably older ([ADR-012](../adr/012-mcp-daemon-build-identity.md), `packages/opencode/src/nocowboy/mcp/lifecycle.ts#startOne`). Process-per-session memory savings are **unknown** — not measured in this checkout. |
| "Binary is 162MB" | **unknown** | No size measurement is committed, and this checkout has no built binary. The number is not repeated. |
| "No Windows support" | **partially corrected** | The build matrix defines Windows targets (`packages/opencode/script/build.ts#allTargets`), but the default release build filters them out (`nocowboy_change` block). Windows source runs read git-bash from `NOCOWBOY_GIT_BASH_PATH` (`packages/opencode/src/shell/shell.ts`). |
| "No sandbox" (marked superseded 2026-11-02) | **corrected pointer** | Sandbox code lives in `packages/opencode/src/nocowboy/sandbox/` (`docker.ts`, `policy.ts`), not in a single `sandbox.ts`; it is opt-in command isolation, and the permission engine remains the primary fence. |
| "No web UI" (marked superseded 2026-11-02) | **corrected pointer** | The web client is `packages/app` (feature v1.7.0). The TUI remains the primary surface. |
| "Plugin out/plugin in: `npm install` auto-configures MCP servers" | **unverified** | First-party servers, legacy removals and launch priority are documented in [`docs/reference/mcp-first-party.md`](../reference/mcp-first-party.md). Automatic postinstall configuration is not shown by that file; treat it as **unknown**. |
| "Embeddings: Voyage, OpenAI, Bedrock, Mistral, Ollama" | **partially corrected** | The indexing code probes Voyage and falls back to local Ollama (`packages/opencode/src/nocowboy/indexing.ts`). OpenAI, Bedrock and Mistral embedding backends are not visible in that path. |
| "Startup in seconds, 0ms JS parse" | **replaced by a measurement** | `--version` was measured at 0.28 s and `--help` at 0.62 s after the lazy registry change (`7160fbbe13`), recorded in [`docs/analysis/harness-comparison.md`](../analysis/harness-comparison.md). That is a dated measurement, not a universal claim. |
| "NoCowboy is B-tier, same as OpenCode" | **unverifiable** | No model-backed benchmark run exists for either harness; the benchmark report states the reason per cell. Any tier list is opinion, and it is not repeated here. |
| "Zero external users, zero testimonials" | **unknown** | The repository contains no adoption data. This claim cannot be verified in either direction from the code. |

## What survived as true

- The fork lineage: NoCowboy is a fork of Kilo Code, which is an OpenCode-lineage TypeScript harness. See [`docs/что-такое-ноковбой.md`](../что-такое-ноковбой.md) for the dated genealogy.
- Provider-agnostic wiring (any OpenAI-compatible or local endpoint) is real and code-anchored in the WHY document.
- The ecosystem and community are smaller than vendor-backed harnesses. That is a structural fact of a young fork; no number is claimed.

## Where current claims live

- Capability-by-capability comparison with code anchors: [`docs/WHY_NOCOWBOY.md`](../WHY_NOCOWBOY.md).
- Measured comparison: [`docs/analysis/harness-benchmark-2026-11-09.md`](../analysis/harness-benchmark-2026-11-09.md).
- Audit vocabulary and statuses: [`docs/reference/audit-terminology.md`](audit-terminology.md).
