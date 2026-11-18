import {
  BACKLOG_IMPORT_REJECTION,
  Effect,
  boot,
  exists,
  expect,
  formatBacklogImportRequest,
  formatBacklogScope,
  issueBacklogImportApproval,
  it,
  localAnswerText,
  path,
  provideTmpdirServer,
  providerCfg,
  resetBacklogImportApprovals,
  seedBacklog,
} from "./prompt-support"

it.live(
  "workspace.import-backlog refuses without a human approval",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir }) {
        resetBacklogImportApprovals()
        yield* Effect.promise(() => seedBacklog(dir))
        const { prompt, chat } = yield* boot()
        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "workspace.import-backlog",
          arguments: "all",
        })
        expect(localAnswerText(result.parts).startsWith(BACKLOG_IMPORT_REJECTION)).toBe(true)
        // Nothing moved: the inbox is untouched.
        expect(yield* exists(path.join(dir, "docs", "backlog", "1.1.0", "idea.md"))).toBe(true)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "workspace.import-backlog imports the unit the human confirmed",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir }) {
        resetBacklogImportApprovals()
        yield* Effect.promise(() => seedBacklog(dir))
        const { prompt, chat } = yield* boot()
        const scope = { kind: "dir" as const, name: "1.1.0" }
        const token = issueBacklogImportApproval(formatBacklogScope(scope))
        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "workspace.import-backlog",
          arguments: formatBacklogImportRequest(scope, token),
        })
        expect(localAnswerText(result.parts)).toContain("Backlog import: added 1 feature(s)")
        expect(yield* exists(path.join(dir, "docs", "backlog", "working", "1.1.0", "idea.md"))).toBe(true)
        expect(yield* exists(path.join(dir, "docs", "backlog", "1.1.0", "idea.md"))).toBe(false)
        const roadmap = JSON.parse(yield* Effect.promise(() => Bun.file(path.join(dir, "docs", "roadmap.json")).text()))
        expect(roadmap.features.some((feature: any) => feature.id === "idea")).toBe(true)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)

it.live(
  "workspace.import-backlog refuses a token minted for another unit",
  () =>
    provideTmpdirServer(
      Effect.fnUntraced(function* ({ dir }) {
        resetBacklogImportApprovals()
        yield* Effect.promise(() => seedBacklog(dir))
        const { prompt, chat } = yield* boot()
        const token = issueBacklogImportApproval(formatBacklogScope({ kind: "dir", name: "1.1.0" }))
        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "workspace.import-backlog",
          arguments: formatBacklogImportRequest({ kind: "all" }, token),
        })
        expect(localAnswerText(result.parts).startsWith(BACKLOG_IMPORT_REJECTION)).toBe(true)
      }),
      { git: true, config: providerCfg },
    ),
  30_000,
)
