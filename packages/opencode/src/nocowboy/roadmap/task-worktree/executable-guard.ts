import { readRoadmapMerged } from "../archive"

/**
 * Строка, помеченная `executable: false`, кода не содержит: это реестр, эпик или
 * решенческий тикет. Слот и worktree под неё выделять нельзя — иначе кондуктор
 * берётся «чинить» эпик, тратит прогон и оставляет пустую ветку.
 *
 * Наблюдалось 2026-11-26: run 20261126-084319 заклеймил `r46-02-style-corrections-epic`
 * сразу после того, как фильтр в frontier/batch был влит — путь старта его не спрашивал.
 *
 * Возвращает текст отказа или `undefined`, когда строка работу содержит.
 */
export function refuseNonExecutable(root: string, id: string): string | undefined {
  const rows = readRoadmapMerged(root).data?.features ?? []
  const row = rows.find((feature) => feature.id === id)
  if (!row || (row as { executable?: boolean }).executable !== false) return undefined
  return [
    `"${id}" is marked executable:false — a registry / epic / decision row, not work.`,
    "No worktree was created and no slot was claimed.",
    "This row closes by a human decision; work the rows that own code.",
  ].join("\n")
}
