import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CLI, runShell } from '../../helpers/cli.js'

const PROJECT = process.cwd()
let tmpDir: string

async function initProject(): Promise<void> {
  const r = await runShell(`${CLI} init --name mcp-test`, { cwd: tmpDir, timeout: 20_000 })
  if (r.exitCode !== 0) throw new Error(`init failed: ${r.stderr || r.stdout}`)
}

// Use toolHandler directly via subprocess with JSON commands
function viaHandler(tool: string, args: Record<string, unknown>): Promise<string> {
  return import(`${PROJECT}/src/mcp/handlers.js`).then(m => {
    const oldCwd = process.cwd()
    process.chdir(tmpDir)
    try {
      return m.toolHandler(tool, args)
    } finally {
      process.chdir(oldCwd)
    }
  })
}

describe('MCP — health & diagnostics', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-test-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('nutausik_health returns OK', async () => {
    const result = await viaHandler('nutausik_health', {})
    expect(result).toContain('OK')
  })

  it('nutausik_status returns the real project metadata', async () => {
    const result = await viaHandler('nutausik_status', {})
    const parsed = JSON.parse(result) as { project: string; version: string; tasks: unknown }
    expect(parsed.project).toBe('mcp-test')
    expect(parsed.version).toBe('1')
    expect(parsed.tasks).toBeDefined()
  })

  it('nutausik_status --compact returns JSON', async () => {
    const result = await viaHandler('nutausik_status', { compact: true })
    expect(result).toContain('tasks')
  })
})

describe('MCP — task lifecycle', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-task-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('nutausik_task_add creates a task', async () => {
    const r = await viaHandler('nutausik_task_add', { slug: 't1', title: 'Task 1', goal: 'Do it', acceptance_criteria: 'Works' })
    expect(r).toContain("Task 't1' created")
  })

  it('nutausik_task_quick creates with auto-slug', async () => {
    const r = await viaHandler('nutausik_task_quick', { title: 'Quick task', goal: 'Test', acceptance_criteria: 'Pass' })
    expect(r).toContain('created')
  })

  it('nutausik_task_start activates task (QG-0)', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G', acceptance_criteria: 'AC' })
    const r = await viaHandler('nutausik_task_start', { slug: 't1' })
    expect(r).toContain('started')
  })

  it('nutausik_task_start blocks without goal/AC (QG-0)', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    await expect(viaHandler('nutausik_task_start', { slug: 't1' })).rejects.toThrow('QG-0')
  })

  it('nutausik_task_done completes with ac_verified', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G', acceptance_criteria: 'AC' })
    await viaHandler('nutausik_task_start', { slug: 't1' })
    const r = await viaHandler('nutausik_task_done', { slug: 't1', ac_verified: true })
    expect(JSON.parse(r)).toMatchObject({ ok: true, slug: 't1' })
  })

  it('nutausik_task_list returns empty for no tasks', async () => {
    const r = await viaHandler('nutausik_task_list', {})
    expect(r).toContain('No tasks')
  })

  it('nutausik_task_list with tasks', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    const r = await viaHandler('nutausik_task_list', {})
    expect(r).toContain('t1')
  })

  it('nutausik_task_show returns details', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    const r = await viaHandler('nutausik_task_show', { slug: 't1' })
    expect(r).toContain('"slug": "t1"')
  })

  it('nutausik_task_show returns "Not found" for missing', async () => {
    const r = await viaHandler('nutausik_task_show', { slug: 'nonexistent' })
    expect(r).toBe('Not found')
  })

  it('nutausik_task_update modifies fields', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    const r = await viaHandler('nutausik_task_update', { slug: 't1', goal: 'New goal' })
    expect(r).toContain('updated')
  })

  it('nutausik_task_update persists acceptance_criteria and unblocks QG-0', async () => {
    // Regression: the MCP layer renames acceptance_criteria -> acceptanceCriteria
    // while crud.taskUpdate filters by snake_case column names, so the field was
    // silently dropped — task_show kept null and QG-0 then blocked task_start
    // with "no acceptance criteria" although the caller had just set it.
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G' })
    await viaHandler('nutausik_task_update', { slug: 't1', acceptance_criteria: 'Persisted AC' })
    const shown = JSON.parse(await viaHandler('nutausik_task_show', { slug: 't1' }))
    expect(shown.acceptance_criteria).toBe('Persisted AC')
    const started = await viaHandler('nutausik_task_start', { slug: 't1' })
    expect(started).toContain('started')
  })

  it('nutausik_task_log appends to log', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    const r = await viaHandler('nutausik_task_log', { slug: 't1', message: 'Working...' })
    expect(r).toContain('Logged')
  })

  it('nutausik_task_claim and unclaim', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    let r = await viaHandler('nutausik_task_claim', { slug: 't1', agent_id: 'agent-1' })
    expect(r).toContain('claimed')
    r = await viaHandler('nutausik_task_unclaim', { slug: 't1' })
    expect(r).toContain('released')
  })

  it('nutausik_session_start/end/current', async () => {
    let r = await viaHandler('nutausik_session_start', {})
    expect(r).toContain('started')
    r = await viaHandler('nutausik_session_current', {})
    expect(r).toContain('Session #')
    r = await viaHandler('nutausik_session_end', {})
    expect(r).toContain('ended')
  })

  it('nutausik_task_block/unblock', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G', acceptance_criteria: 'AC' })
    await viaHandler('nutausik_task_start', { slug: 't1' })
    let r = await viaHandler('nutausik_task_block', { slug: 't1' })
    expect(r).toContain('blocked')
    r = await viaHandler('nutausik_task_unblock', { slug: 't1' })
    expect(r).toContain('unblocked')
  })

  it('nutausik_task_review moves to review', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G', acceptance_criteria: 'AC' })
    await viaHandler('nutausik_task_start', { slug: 't1' })
    const r = await viaHandler('nutausik_task_review', { slug: 't1' })
    expect(r).toContain('review')
  })

  it('nutausik_task_delete removes task', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1' })
    const r = await viaHandler('nutausik_task_delete', { slug: 't1' })
    expect(r).toContain('deleted')
  })
})

describe('MCP — epic & story management', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-epic-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('nutausik_epic_add/list', async () => {
    let r = await viaHandler('nutausik_epic_add', { slug: 'e1', title: 'Epic 1' })
    expect(r).toContain('created')
    r = await viaHandler('nutausik_epic_list', {})
    expect(r).toContain('e1')
  })

  it('nutausik_story_add/list/show', async () => {
    await viaHandler('nutausik_epic_add', { slug: 'e1', title: 'E1' })
    let r = await viaHandler('nutausik_story_add', { epic_slug: 'e1', slug: 's1', title: 'S1' })
    expect(r).toContain('created')
    r = await viaHandler('nutausik_story_list', {})
    expect(r).toContain('s1')
    r = await viaHandler('nutausik_story_show', { slug: 's1' })
    expect(r).toContain('s1')
  })
})

describe('MCP — memory & knowledge', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-mem-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('nutausik_memory_add/list/search/get', async () => {
    let r = await viaHandler('nutausik_memory_add', { type: 'pattern', title: 'Test pattern', content: 'Always use TS', tags: 'ts' })
    expect(r).toContain('added')
    r = await viaHandler('nutausik_memory_list', {})
    expect(r).toContain('Test pattern')
    r = await viaHandler('nutausik_memory_search', { query: 'pattern' })
    expect(r).toContain('Test pattern')
  })

  it('nutausik_decision_add and list', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G', acceptance_criteria: 'AC' })
    let r = await viaHandler('nutausik_decision_add', { decision: 'Use TypeScript', rationale: 'Type safety', task_slug: 't1' })
    expect(r).toBeTruthy()
    r = await viaHandler('nutausik_decision_list', { task_slug: 't1' })
    expect(r).toContain('TypeScript')
  })

  it('nutausik_memory_compact groups last N', async () => {
    await viaHandler('nutausik_memory_add', { type: 'pattern', title: 'P1', content: 'C1' })
    const r = await viaHandler('nutausik_memory_compact', { last: 5 })
    expect(r).toContain('[pattern]')
  })

})

describe('MCP — gates & verify', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-gate-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('nutausik_gates_list', async () => {
    const r = await viaHandler('nutausik_gates_list', {})
    expect(r).toContain('filesize')
  })

  it('nutausik_verify runs gates on a task', async () => {
    await viaHandler('nutausik_task_add', { slug: 't1', title: 'T1', goal: 'G', acceptance_criteria: 'AC' })
    await viaHandler('nutausik_task_start', { slug: 't1' })
    const r = await viaHandler('nutausik_verify', { task_slug: 't1', scope: 'standard' })
    expect(r).toContain('gates')
  })

})

describe('MCP — search', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-srch-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('nutausik_fts_search returns results', async () => {
    await viaHandler('nutausik_task_add', { slug: 'special-task', title: 'Special search target', goal: 'Find me', acceptance_criteria: 'Located' })
    const r = await viaHandler('nutausik_fts_search', { query: 'special' })
    expect(r).toContain('Special search target')
  })

  it('nutausik_fts_search returns empty for no match', async () => {
    const r = await viaHandler('nutausik_fts_search', { query: 'zzzznonexistent' })
    expect(r).toBe('No results')
  })

  // Regression: a dashed query used to fail inside FTS5 with
  // "no such column: guard", so memory/feature names with a hyphen were
  // unsearchable through the MCP tools.
  it('nutausik_memory_search handles a dashed query', async () => {
    await viaHandler('nutausik_memory_add', { type: 'gotcha', title: 'terminal-guard pins oom', content: 'terminal-guard is the root guard' })
    const r = await viaHandler('nutausik_memory_search', { query: 'terminal-guard' })
    expect(r).toContain('terminal-guard pins oom')
  })

  it('nutausik_fts_search handles a dashed query', async () => {
    await viaHandler('nutausik_task_add', { slug: 'dash-task', title: 'review-gate hard stop', goal: 'Committed blocked', acceptance_criteria: 'Gate works' })
    const r = await viaHandler('nutausik_fts_search', { query: 'review-gate' })
    expect(r).toContain('review-gate hard stop')
  })

})

describe('MCP — escalations', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-esc-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('records, dedups and resolves an escalation with evidence', async () => {
    const first = await viaHandler('nutausik_escalate', {
      severity: 'P0',
      reason: 'root guard pins every process',
      agent: 'worker',
      task_id: 'terminal-oom-protection',
    })
    const parsed = JSON.parse(first) as { id: string; alreadyOpen?: boolean }
    expect(parsed.id).toBeTruthy()

    // ADR-015 §4: the same open blocker is one record, not two.
    const again = await viaHandler('nutausik_escalate', {
      severity: 'P0',
      reason: 'root guard pins every process',
      agent: 'worker',
      task_id: 'terminal-oom-protection',
    })
    const duplicate = JSON.parse(again) as { id: string; alreadyOpen?: boolean }
    expect(duplicate.id).toBe(parsed.id)
    expect(duplicate.alreadyOpen).toBe(true)

    // ADR-015 §2: closing requires evidence.
    const evidence = 'systemctl is-active -> inactive; oom_score_adj=0 on 9 processes'
    const resolved = JSON.parse(
      await viaHandler('nutausik_escalation_resolve', { id: parsed.id, resolution: evidence }),
    ) as { escalation: { resolution: string | null; resolvedAt: string | null } }
    expect(resolved.escalation.resolution).toBe(evidence)
    expect(resolved.escalation.resolvedAt).not.toBeNull()

    const open = JSON.parse(await viaHandler('nutausik_escalation_list', {})) as unknown[]
    expect(open).toHaveLength(0)
  })

  it('records the project the call opened and honours an explicit project_root', async () => {
    const own = JSON.parse(
      await viaHandler('nutausik_escalate', { severity: 'P1', reason: 'local blocker', agent: 'worker' }),
    ) as { projectRoot: string | null }
    expect(own.projectRoot).toBeTruthy()
    expect(realpathSync(own.projectRoot!)).toBe(realpathSync(tmpDir))

    const other = JSON.parse(
      await viaHandler('nutausik_escalate', {
        severity: 'P1',
        reason: 'diagnosed in another checkout',
        agent: 'worker',
        project_root: '/work/PuppetMaster4',
      }),
    ) as { projectRoot: string | null }
    expect(other.projectRoot).toBe('/work/PuppetMaster4')
  })

  it('rejects an empty resolution', async () => {
    const created = JSON.parse(
      await viaHandler('nutausik_escalate', { severity: 'P1', reason: 'audit finding', agent: 'reviewer' }),
    ) as { id: string }
    await expect(
      viaHandler('nutausik_escalation_resolve', { id: created.id, resolution: '   ' }),
    ).rejects.toThrow()
  })
})

describe('MCP — error handling', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-err-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('unknown tool returns error message', async () => {
    const r = await viaHandler('nutausik_nonexistent', {})
    expect(r).toBe('Unknown tool: nutausik_nonexistent')
  })

  it('task start with missing slug throws', async () => {
    await expect(viaHandler('nutausik_task_start', {})).rejects.toThrow()
  })

  it('task add with missing slug throws', async () => {
    await expect(viaHandler('nutausik_task_add', { title: 'No slug' })).rejects.toThrow()
  })
})

describe('MCP — pre-v39 project database', () => {
  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-old-schema-'))
    await initProject()
  })
  afterEach(() => { rmSync(tmpDir, { recursive: true, force: true }) })

  it('migrates the old database on open instead of failing with no such column: feature_id', async () => {
    const Database = (await import('better-sqlite3')).default
    const db = new Database(join(tmpDir, '.nutausik', 'nutausik.db'))
    db.exec('DROP INDEX IF EXISTS idx_tasks_feature_id;')
    db.exec('ALTER TABLE tasks DROP COLUMN feature_id;')
    db.exec('ALTER TABLE tasks DROP COLUMN kind;')
    db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run('37')
    db.close()

    const created = await viaHandler('nutausik_task_add', { slug: 'after-migration', title: 'Task after migration', goal: 'prove migration' })
    expect(created).not.toContain('no such column')
    expect(created).toContain("Task 'after-migration' created")

    const list = await viaHandler('nutausik_task_list', {})
    expect(list).toContain('after-migration')
  })
})
