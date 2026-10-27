#!/usr/bin/env bash
set -e

export NOCOWBOY_NO_TELEMETRY="true"
export NOCOWBOY_LOG_LEVEL="silent"

# Point indexing worker to the installed LanceDB module
export NOCOWBOY_LANCEDB_PATH="file://$(pwd)/node_modules/@lancedb/lancedb/dist/index.js"

# The MCP server is a separate process loaded from its built dist; rebuild it
# once so a source checkout never runs a stale NUTAUSIK server.
bun run --cwd packages/nutausik build

# Use bun --watch for auto-reload (handles terminal cleanup properly)
bun --watch --cwd packages/opencode --conditions=browser src/index.ts
