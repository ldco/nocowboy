// Background mode description, split out of task.ts to keep that file at
// its audit baseline size (structure gate measures regressions vs baseline).

export const BACKGROUND_DESCRIPTION = [
  "",
  "",
  [
    "Background mode: background=true launches the subagent asynchronously.",
    "Use task_status(task_id=..., wait=false) to poll, or wait=true to block until done.",
  ].join(" "),
].join("\n")
