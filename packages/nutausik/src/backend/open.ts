import { existsSync, mkdirSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { isNutausikProject, findProjectRoot, nutausikDir } from '../config.js'
import { SQLiteBackend } from './database.js'

/**
 * Which project directory an entry point opens.
 *
 * One order for tools and prompts: an explicit project dir, then
 * `NUTAUSIK_PROJECT_DIR`, then the working directory. They used to resolve
 * separately — tools took the dir from the call, prompts took `process.cwd()` —
 * so one server answered from two different databases and the prompt path
 * migrated the checkout's DB instead of the project's.
 */
export function resolveProjectDir(explicit?: string): { dir: string; explicit: boolean } {
  const fromArg = explicit?.trim()
  if (fromArg) return { dir: fromArg, explicit: true }
  const fromEnv = process.env.NUTAUSIK_PROJECT_DIR?.trim()
  if (fromEnv) return { dir: fromEnv, explicit: true }
  return { dir: process.cwd(), explicit: false }
}

/**
 * Open the project database for a tool call or a prompt.
 *
 * An explicitly named project is created when it has no `.nutausik/` yet; the
 * working directory is never turned into a project behind the caller's back.
 */
export function openProjectBackend(projectDir?: string): SQLiteBackend {
  const { dir, explicit } = resolveProjectDir(projectDir)
  if (!isNutausikProject(dir) && explicit) {
    const nd = nutausikDir(dir)
    if (!existsSync(nd)) mkdirSync(nd, { recursive: true })
  }
  if (!isNutausikProject(dir)) throw new Error('Not a nutausik project')
  return new SQLiteBackend(findProjectRoot(dir) + '/.nutausik/nutausik.db')
}

/**
 * The repository a backend belongs to: `<root>/.nutausik/nutausik.db` -> `<root>`.
 * Null when the backend is not backed by a project file (in-memory test stores),
 * so a record never claims a directory it cannot name.
 */
export function projectRootOf(be: SQLiteBackend): string | null {
  const dir = dirname(be.dbPath)
  if (basename(dir) !== '.nutausik') return null
  return dirname(dir)
}
