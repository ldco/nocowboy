// The harness matrix. Nine entries are mandatory (roadmap item
// `docs-harness-benchmark`); every entry carries the reason why it has no run,
// because "no data" is a valid published state and an invented score is not.
//
// A harness may only become `measured` through a `manual-recorded` run file: the
// runner ships no provider execution path, so nothing here can fabricate a
// number by accident.

export interface HarnessDefinition {
  id: string
  name: string
  /** True when this item can execute the harness locally without credentials. */
  availableHere: boolean
  /** Why no model-backed run exists. Reported verbatim as `status (reason)`. */
  reason: string
}

export const HARNESSES: readonly HarnessDefinition[] = [
  {
    id: "nocowboy",
    name: "NoCowboy",
    availableHere: true,
    reason: "mocked agent, no model calls: the run validates the runner, not model performance",
  },
  {
    id: "codex",
    name: "Codex",
    availableHere: false,
    reason: "harness not available in this environment. Codex CLI needs an OpenAI account, provider credentials and network egress; not present here, no result file recorded",
  },
  {
    id: "claude-code",
    name: "Claude Code",
    availableHere: false,
    reason: "harness not available in this environment. Claude Code needs an Anthropic account and network egress; not present here, no result file recorded",
  },
  {
    id: "cursor",
    name: "Cursor",
    availableHere: false,
    reason: "harness not available in this environment. Proprietary desktop IDE without a non-interactive CLI; not executable here, no result file recorded",
  },
  {
    id: "cline",
    name: "Cline",
    availableHere: false,
    reason: "harness not available in this environment. VS Code extension that needs a GUI extension host; not executable headless here, no result file recorded",
  },
  {
    id: "aider",
    name: "Aider",
    availableHere: false,
    reason: "harness not available in this environment. Needs a provider API key and network egress; no live run in this item, no result file recorded",
  },
  {
    id: "openhands",
    name: "OpenHands",
    availableHere: false,
    reason: "harness not available in this environment. Docker-based agent runtime needing container images, an LLM API key and network egress; unavailable here, no result file recorded",
  },
  {
    id: "traycer",
    name: "Traycer",
    availableHere: false,
    reason: "harness not available in this environment. Hosted planning product without a public non-interactive CLI; not executable here, no result file recorded",
  },
  {
    id: "kilo-code",
    name: "Kilo Code",
    availableHere: false,
    reason: "harness not available in this environment. VS Code/JetBrains extension needing a provider account and network egress; not executable headless here, no result file recorded",
  },
]

export const HARNESS_IDS = HARNESSES.map((harness) => harness.id)

export function harnessById(id: string): HarnessDefinition | undefined {
  return HARNESSES.find((harness) => harness.id === id)
}
