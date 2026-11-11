/**
 * Autopilot UI entry points.
 *
 * Autopilot is the *mode* (keep working with no human "continue"); the *target*
 * is a goal. "Finish the roadmap" is one target, started from the shared
 * contextual toolbar (`nocowboy/components/prompt-toolbar.tsx`) or the command
 * palette. There is no separate autopilot toggle button: the run control
 * starts, resumes and stops a run, and `/autopilot` remains the explicit mode
 * command for a custom goal.
 */
import { useToast } from "@tui/ui/toast"
import type { KiloClient } from "@nocowboy/sdk/v2"
import { t } from "@tui/context/i18n"

type Toast = ReturnType<typeof useToast>

/**
 * Create a session for an autopilot run started from the home screen, reusing
 * the agent/model the user has selected. Returns the new session id, or
 * undefined (with a toast) when creation fails.
 */
export async function ensureAutopilotSession(input: {
  sdk: { client: KiloClient }
  toast: Toast
  agent: string
  model: { providerID: string; modelID: string; variant?: string }
}): Promise<string | undefined> {
  try {
    const res = await input.sdk.client.session.create({
      agent: input.agent,
      model: {
        providerID: input.model.providerID,
        id: input.model.modelID,
        variant: input.model.variant,
      },
    })
    if (res.error || !res.data) {
      input.toast.show({ message: t("autopilot.sessionFailed"), variant: "error" })
      return undefined
    }
    return res.data.id
  } catch (error: any) {
    input.toast.show({ message: t("autopilot.error", { error: error?.message ?? error }), variant: "error" })
    return undefined
  }
}

/**
 * Create + navigate to a session for an autopilot run started from the home
 * screen. Shared by the finish-roadmap (flag icon) badge and the command palette so both
 * launch paths resolve the agent/model and navigate identically (they must not
 * drift).
 */
export async function createAutopilotSessionFromLocal(input: {
  sdk: { client: KiloClient }
  toast: Toast
  currentAgent: () => { name: string } | undefined
  currentModel: () => { providerID: string; modelID: string } | undefined
  currentVariant: () => string | undefined
  navigate: (sessionID: string) => void
}): Promise<string | undefined> {
  const agent = input.currentAgent()
  const model = input.currentModel()
  if (!agent || !model) {
    input.toast.show({ message: t("autopilot.pickAgentModel"), variant: "error" })
    return undefined
  }
  const created = await ensureAutopilotSession({
    sdk: input.sdk,
    toast: input.toast,
    agent: agent.name,
    model: { providerID: model.providerID, modelID: model.modelID, variant: input.currentVariant() },
  })
  if (created) input.navigate(created)
  return created
}

/**
 * Send a goal command to a session. When `sessionID` is absent, `createSession`
 * creates one and returns its id — this is what lets the home-screen launcher
 * work in a brand-new chat instead of demanding an existing session.
 *
 * `command` is `autopilot` (the mode: arm the active goal, or set a custom scope
 * when `arguments` is given), `roadmap` (the target: finish docs/roadmap.json),
 * or `workspace.import-backlog` (the toolbar's one-click import of the
 * human backlog into the roadmap; it is an internal RPC, not a slash command).
 *
 * `onSession` reports the id as soon as it exists, so the launching button can
 * turn into a Stop control that aborts the run while the command is dispatched.
 * `isCancelled` is checked after the session is created and before the success
 * toast, so a Stop click during the round trip never reports "started".
 */
export async function launchAutopilot(input: {
  sdk: { client: KiloClient }
  toast: Toast
  sessionID?: string
  createSession: () => Promise<string | undefined>
  command?: "autopilot" | "roadmap" | "workspace.import-backlog" | "commit-clean" | "project-audit" | "audit"
  arguments?: string
  /** Toast text on success; defaults from the command name. */
  successMessage?: string
  /** Called once the target session id is known (created or supplied). */
  onSession?: (sessionID: string) => void
  /** True once the user pressed Stop instead of waiting for the launch. */
  isCancelled?: () => boolean
}): Promise<string | undefined> {
  const id = input.sessionID ?? (await input.createSession())
  if (!id) return undefined
  input.onSession?.(id)
  if (input.isCancelled?.()) return id

  const command = input.command ?? "autopilot"
  try {
    const result = await input.sdk.client.session.command({
      sessionID: id,
      command,
      arguments: input.arguments ?? "",
    })
    if (input.isCancelled?.()) return id
    if (result.error) {
      const label =
        command === "roadmap"
          ? "Roadmap"
          : command === "workspace.import-backlog"
            ? "Backlog import"
            : command === "commit-clean"
              ? "Commit"
              : command === "project-audit" || command === "audit"
                ? "Project audit"
                : "Autopilot"
      input.toast.show({
        message: `${label} failed: ${result.error.data?.message ?? "unknown error"}`,
        variant: "error",
      })
      return id
    }
    // commit-clean answers with a synthetic `commit` tool part. The HTTP call
    // succeeds even when a pre-commit hook rejects the commit, so a success
    // toast would be a false positive: read the part instead.
    const commitPart =
      command === "commit-clean"
        ? (result.data?.parts.find(
            (part): part is Extract<typeof part, { type: "tool" }> =>
              part.type === "tool" && (part as { tool?: string }).tool === "commit",
          ) as { state?: { status?: string; error?: string; metadata?: { ok?: boolean } } } | undefined)
        : undefined
    if (commitPart && (commitPart.state?.status === "error" || commitPart.state?.metadata?.ok === false)) {
      input.toast.show({
        message: commitPart.state?.error ?? t("autopilot.error", { error: "commit failed" }),
        variant: "error",
      })
      return id
    }
    // A local answer (agent "autopilot") already explains what happened in the
    // chat — "already active in session X", "no roadmap", … . Repeating a
    // "run started" toast over it would be a false positive.
    const local = result.data?.info?.agent === "autopilot"
    const localText = local
      ? result.data?.parts.find((part) => part.type === "text")?.text
      : undefined
    input.toast.show({
      message: local
        ? (localText ?? "No run started")
        : input.successMessage ??
          (command === "roadmap"
            ? t("autopilot.runStarted")
            : command === "project-audit" || command === "audit"
              ? t("audit.runStarted")
            : command === "workspace.import-backlog"
              ? t("autopilot.backlogImported")
              : command === "commit-clean"
                ? t("autopilot.commitFinished")
                : t("autopilot.armed")),
      variant: local ? "error" : "success",
    })
  } catch (error: any) {
    if (input.isCancelled?.()) return id
    input.toast.show({ message: t("autopilot.error", { error: error?.message ?? error }), variant: "error" })
  }
  return id
}
