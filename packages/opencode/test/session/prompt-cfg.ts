import { ref } from "./prompt-support-effect"

// Config that registers a custom "test" provider with a "test-model" model
// so provider model lookup succeeds inside the loop.
export const cfg = {
  model: "test/test-model",
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

export function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

// nocowboy_change: a `#route:` turn must run with the TARGET agent's model, not
// the model of the agent whose turn started. A second provider model plus an
// agent-level override makes that observable in the request body.
export function routedCfg(url: string) {
  const base = providerCfg(url)
  return {
    ...base,
    provider: {
      ...base.provider,
      test: {
        ...base.provider.test,
        models: {
          ...base.provider.test.models,
          "routed-model": {
            ...base.provider.test.models["test-model"],
            id: "routed-model",
            name: "Routed Model",
          },
        },
      },
    },
    agent: {
      architect: { model: "test/routed-model" },
    },
  }
}

// A custom subagent for the handoff-drop test: `#route:` only switches the
// session to a user-facing agent, so a subagent target must be refused.
export function subagentCfg(url: string) {
  const base = providerCfg(url)
  return {
    ...base,
    agent: {
      helper: { mode: "subagent" as const, description: "helper subagent", model: "test/test-model" },
    },
  }
}
