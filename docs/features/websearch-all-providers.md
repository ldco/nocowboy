# Web search works for every model provider

> Generated from docs/roadmap.json — part of NoCowboy verification system.

## Description
The native `websearch` tool was gated behind the built-in provider, so the common case — an external provider such as deepseek, openrouter or kimi — had no web search at all. The documented fallback was worse: DuckDuckGo lite answers automated requests with HTTP 202 and a CAPTCHA challenge, and NUTAUSIK's scraper swallowed that into an empty result list.

The provider gate is gone. Provider choice selects the Exa/Parallel backend; it does not hide the tool. The four dead NUTAUSIK web tools (`web_search`, `web_fetch`, `web_context`, `web_cache_clear`), `src/providers/` and five dependencies were removed. Web access belongs to the host, not to the durable-state MCP server.

## Key files
- `packages/opencode/src/tool/websearch.ts`
- `packages/opencode/src/tool/registry.ts`
- `packages/opencode/test/tool/websearch.test.ts`
- `packages/opencode/test/tool/registry.test.ts`

## Verification
- DuckDuckGo lite/html returns 202 + CAPTCHA for six user agents; a first fetch succeeds and a second is challenged — rate/IP based.
- Exa and Parallel free MCP endpoints both returned real results.
- `packages/opencode/test/tool/registry.test.ts` asserts `websearch` is offered for `ProviderID.openai`.
- Live MCP: 126 tools, zero web tools.
