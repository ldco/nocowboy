import { existsSync, mkdirSync } from 'fs'
import { dirname } from 'path'
import { isNutausikProject, findProjectRoot, nutausikDir, loadConfig } from '../config.js'
import { initSchema } from '../backend/init.js'
import { openSqlite } from '../backend/sqlite.js'
import { ftsSearch } from '../backend/fts.js'
import type { SQLiteBackend } from '../backend/database.js'
import * as crud from '../backend/crud.js'
import * as queries from '../backend/queries.js'
import * as serviceTask from '../service/task.js'
import * as serviceTaskLink from '../service/task-link.js'
import { taskProgress } from '../service/progress.js'
import * as serviceSession from '../service/session.js'
import * as serviceHierarchy from '../service/hierarchy.js'
import * as serviceKnowledge from '../service/knowledge.js'
import * as serviceVerify from '../service/verification.js'
import * as serviceHandoff from '../service/handoff.js'
import * as serviceCoherence from '../service/coherence.js'
import * as serviceLoopClose from '../service/loop-close.js'
import * as serviceEscalation from '../service/escalation.js'


/** `<root>/.nutausik/nutausik.db` -> `<root>`. */
function projectRootOf(be: SQLiteBackend): string {
  return dirname(dirname(be.dbPath))
}

function openBackend(projectDir?: string): SQLiteBackend {
  const dir = projectDir ?? process.cwd()
  if (!isNutausikProject(dir)) {
    // Auto-init if project dir provided
    if (projectDir) {
      const nd = nutausikDir(projectDir)
      if (!existsSync(nd)) mkdirSync(nd, { recursive: true })
    }
    if (!isNutausikProject(dir)) throw new Error('Not a nutausik project')
  }
  const dbPath = findProjectRoot(dir) + '/.nutausik/nutausik.db'
  const db = openSqlite(dbPath)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  initSchema(db)
  return { db, dbPath, close: () => db.close(), inTransaction: <T>(fn: () => T) => db.transaction(fn)() } as SQLiteBackend
}

function str(v: unknown): string { return String(v ?? '') }

function opt(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  return String(v)
}

// Map snake_case MCP args to camelCase service fields
function taskFields(args: Record<string, unknown>): Record<string, unknown> {
  const f: Record<string, unknown> = { ...args }
  if (f.acceptance_criteria !== undefined) {
    f.acceptanceCriteria = f.acceptance_criteria
    delete f.acceptance_criteria
  }
  if (f.story_slug !== undefined) {
    f.storySlug = f.story_slug
    delete f.story_slug
  }
  if (f.call_budget !== undefined) {
    f.callBudget = f.call_budget
    delete f.call_budget
  }
  if (f.defect_of !== undefined) {
    f.defectOf = f.defect_of
    delete f.defect_of
  }
  if (f.scope_exclude !== undefined) {
    f.scopeExclude = f.scope_exclude
    delete f.scope_exclude
  }
  if (f.feature_id !== undefined) {
    f.featureId = f.feature_id
    delete f.feature_id
  }
  return f
}

export async function toolHandler(name: string, args: Record<string, unknown>): Promise<string> {
  const projectDir = (args.projectDir as string) || process.env.NUTAUSIK_PROJECT_DIR
  const be = openBackend(projectDir)
  try {
    const result = await dispatch(name, args, be)
    return result
  } finally {
    be.close()
  }
}

async function dispatch(name: string, args: Record<string, unknown>, be: SQLiteBackend): Promise<string> {
  switch (name) {
    // ── Status & diagnostics ──
    case 'nutausik_status': {
      const cfg = loadConfig(findProjectRoot())
      const s = {
        project: cfg.project || 'default',
        version: String(cfg.version ?? '?'),
        tasks: queries.taskCounts(be),
        session: crud.sessionCurrent(be) ? 'active' : 'none',
        epics: queries.epicCount(be),
        stories: queries.storyCount(be),
      }
      return JSON.stringify(s, null, 2)
    }
    case 'nutausik_health': case 'nutausik_doctor': {
      const counts = queries.taskCounts(be)
      return `OK\nTasks: ${Object.values(counts).reduce((a: number, b: number) => a + b, 0)}\nDB: ${queries.dbSize(be).pageCount} pages`
    }
    // ── Tasks ──
    case 'nutausik_task_add': return serviceTask.taskAdd(be, str(args.slug), str(args.title), taskFields(args))
    case 'nutausik_task_quick': return serviceTask.taskAddQuick(be, str(args.title), str(args.goal), str(args.role), str(args.stack), str(args.acceptance_criteria))
    case 'nutausik_task_start': {
      const feature = opt(args.feature)
      if (feature) {
        return JSON.stringify(serviceTaskLink.linkFeatureTask(be, {
          projectRoot: projectRootOf(be),
          featureId: feature,
          start: true,
          ...(opt(args.title) ? { title: str(args.title) } : {}),
          ...(opt(args.goal) ? { goal: str(args.goal) } : {}),
          ...(opt(args.acceptance_criteria) ? { acceptanceCriteria: str(args.acceptance_criteria) } : {}),
        }))
      }
      const slug = str(args.slug)
      if (!slug) throw new Error("task_start needs either 'slug' (an existing task) or 'feature' (a roadmap item).")
      return serviceTask.taskStart(be, slug, { projectRoot: projectRootOf(be) })
    }
    case 'nutausik_task_link': return JSON.stringify(serviceTaskLink.linkFeatureTask(be, {
      projectRoot: projectRootOf(be),
      featureId: str(args.feature),
      start: args.start === true,
      ...(opt(args.title) ? { title: str(args.title) } : {}),
      ...(opt(args.goal) ? { goal: str(args.goal) } : {}),
      ...(opt(args.acceptance_criteria) ? { acceptanceCriteria: str(args.acceptance_criteria) } : {}),
    }))
    case 'nutausik_task_done': {
      const memoryStatus = opt(args.memory_status)
      return JSON.stringify(await serviceTask.taskDone(be, str(args.slug), !!args.ac_verified, {
        projectRoot: projectRootOf(be),
        ...(memoryStatus ? { memoryStatus } : {}),
      }))
    }
    case 'nutausik_task_done_with_concerns': return serviceTask.taskDoneWithConcerns(be, str(args.slug), opt(args.concerns) ?? undefined)
    case 'nutausik_task_show': { const t = crud.taskGet(be, str(args.slug)); return t ? JSON.stringify(t, null, 2) : 'Not found' }
    case 'nutausik_task_list': { const tasks = crud.taskList(be, args as { status?: string; story?: string; epic?: string; role?: string; stack?: string; feature?: string; kind?: string }); return tasks.map(t => `${t.slug} ${t.status} ${t.title}`).join('\n') || 'No tasks' }
    case 'nutausik_task_update': return serviceTask.taskUpdate(be, str(args.slug), taskFields(args))
    case 'nutausik_task_log': return serviceTask.taskLog(be, str(args.slug), str(args.message), opt(args.phase))
    case 'nutausik_task_logs': { const logs = crud.taskLogList(be, str(args.slug), str(args.phase)); return logs.map(l => `[${l.created_at}] ${l.message}`).join('\n') || 'No logs' }
    case 'nutausik_task_block': return serviceTask.taskBlock(be, str(args.slug))
    case 'nutausik_task_unblock': return serviceTask.taskUnblock(be, str(args.slug))
    case 'nutausik_task_review': return serviceTask.taskReview(be, str(args.slug))
    case 'nutausik_task_delete': return serviceTask.taskDelete(be, str(args.slug))
    case 'nutausik_task_claim': return serviceTask.taskClaim(be, str(args.slug), str(args.agent_id))
    case 'nutausik_task_unclaim': return serviceTask.taskUnclaim(be, str(args.slug))
    // ── Sessions ──
    case 'nutausik_session_start': return serviceSession.sessionStart(be)
    case 'nutausik_session_end': return serviceSession.sessionEnd(be)
    case 'nutausik_session_current': return serviceSession.sessionCurrent(be)
    // ── Hierarchy ──
    case 'nutausik_epic_add': return serviceHierarchy.epicAdd(be, str(args.slug), str(args.title), str(args.description))
    case 'nutausik_epic_list': { const list = serviceHierarchy.epicList(be, str(args.status)); return list.map(e => `${e.slug} ${e.status} ${e.title}`).join('\n') || 'No epics' }
    case 'nutausik_epic_delete': return serviceHierarchy.epicDelete(be, str(args.slug))

    case 'nutausik_story_add': return serviceHierarchy.storyAdd(be, str(args.epic_slug), str(args.slug), str(args.title), str(args.description))
    case 'nutausik_story_list': { const list = serviceHierarchy.storyList(be, args as { epic?: string; status?: string }); return list.map(s => `${s.slug} ${s.status} ${s.title}`).join('\n') || 'No stories' }
    case 'nutausik_story_show': { const s = serviceHierarchy.storyGet(be, str(args.slug)); return JSON.stringify(s, null, 2) }
    case 'nutausik_story_update': return serviceHierarchy.storyUpdate(be, str(args.slug), args)
    case 'nutausik_story_delete': return serviceHierarchy.storyDelete(be, str(args.slug))

    // ── Memory & decisions ──
    case 'nutausik_memory_add': return serviceKnowledge.memoryAdd(be, str(args.type), str(args.title), str(args.content), opt(args.tags), opt(args.task_slug))
    case 'nutausik_memory_search': return await serviceKnowledge.memorySearch(be, str(args.query))
    case 'nutausik_memory_get': { const m = serviceKnowledge.memoryGet(be, Number(args.id)); return JSON.stringify(m, null, 2) }
    case 'nutausik_memory_update': return serviceKnowledge.memoryUpdate(be, Number(args.id), args)
    case 'nutausik_memory_delete': return serviceKnowledge.memoryDelete(be, Number(args.id))
    case 'nutausik_memory_list': { const list = serviceKnowledge.memoryList(be, args as { type?: string; taskSlug?: string }); return list.map(m => `#${m.id} [${m.type}] ${m.title}`).join('\n') || 'No memory' }
    case 'nutausik_memory_compact': case 'nutausik_memory_surface': case 'nutausik_memory_block':
      return serviceKnowledge.memoryCompact(be, Number(args.last) || 10)
    case 'nutausik_memory_decide': case 'nutausik_decision_add':
      return crud.decisionAdd(be, str(args.decision), str(args.task_slug), str(args.rationale))
    case 'nutausik_decision_list': { const list = crud.decisionList(be, str(args.task_slug)); return list.map(d => `- ${d.decision}`).join('\n') || 'No decisions' }

    // ── Verify & evidence ──
    case 'nutausik_verify': {
      const result = await serviceVerify.runVerifyForTask(be, str(args.task_slug), (args.relevant_files as string ?? '').split(',').filter(Boolean), str(args.scope) || 'standard')
      return JSON.stringify(result, null, 2)
    }
    case 'nutausik_gates_list': return 'filesize: enabled\nruff: enabled\nmypy: enabled\ntsc: enabled\neslint: enabled'
    // ── Search ──
    case 'nutausik_fts_search': case 'nutausik_search': {
      const results = ftsSearch(be, str(args.query), Number(args.limit) || 10)
      return results.map(r => `[${r.table}] ${r.title ?? r.slug ?? ''} (rank: ${r.rank.toFixed(1)})`).join('\n') || 'No results'
    }

    case 'nutausik_ac_evidence_log': {
      const msg = `AC Evidence: ${str(args.evidence)}`
      return crud.taskLogAdd(be, str(args.slug), msg, 'done') + ''
    }
    case 'nutausik_ac_evidence_list': {
      const logs = crud.taskLogList(be, str(args.slug), 'done')
      return logs.map(l => `[${l.created_at}] ${l.message}`).join('\n') || 'No evidence logged.'
    }

    case 'nutausik_session_usage': {
      const s = crud.sessionGet(be, Number(args.session_id))
      return s ? `Session #${args.session_id}: started ${s.started_at}${s.ended_at ? ', ended' : ', active'}` : 'Session not found.'
    }

    // ── Planning ──
    case 'nutausik_task_plan': {
      const steps = JSON.parse(str(args.steps))
      const update = { plan: JSON.stringify(steps) }
      return serviceTask.taskUpdate(be, str(args.slug), update)
    }
    case 'nutausik_task_step': {
      const msg = `Step ${Number(args.step_num)} completed`
      return crud.reasoningStepAdd(be, str(args.slug), Number(args.step_num), 'action', msg) + ''
    }
    case 'nutausik_task_progress': {
      const task = crud.taskGet(be, str(args.slug))
      if (!task) return 'Not found'
      const records = crud.reasoningStepList(be, str(args.slug))
      return JSON.stringify(taskProgress(task, records), null, 2)
    }
    // ── Handoff & close ──
    case 'nutausik_handoff_save': return serviceHandoff.handoffSave(be, {
      session_id: str(args.session_id),
      task_slug: opt(args.task_slug) ?? undefined,
      summary: str(args.summary),
      last_message: opt(args.last_message) ?? undefined,
      state: (args.state as Record<string, string>) ?? {},
      created_at: new Date().toISOString(),
    })
    case 'nutausik_handoff_load': return serviceHandoff.handoffLoad(be, opt(args.session_id) ?? undefined)

    case 'nutausik_coherence_check': {
      const steps = Array.isArray(args.steps) ? args.steps.map(String) : []
      return serviceCoherence.coherenceCheck(be, steps, opt(args.task_slug) ?? undefined)
    }

    case 'nutausik_loop_close': return serviceLoopClose.loopClose(be, str(args.slug))

    // ── Escalations ──
    case 'nutausik_escalate': return JSON.stringify(serviceEscalation.escalationCreate(be, {
      severity: str(args.severity),
      agent: str(args.agent),
      taskID: opt(args.task_id),
      reason: str(args.reason),
      target: opt(args.target),
    }), null, 2)
    case 'nutausik_escalation_list': return JSON.stringify(serviceEscalation.escalationList(be, {
      includeAcked: args.include_acked === true,
      ...(opt(args.severity) ? { severity: str(args.severity) } : {}),
    }), null, 2)
    case 'nutausik_escalation_ack': return JSON.stringify(serviceEscalation.escalationAck(be, str(args.id)), null, 2)
    case 'nutausik_escalation_resolve': return JSON.stringify(
      serviceEscalation.escalationResolve(be, str(args.id), str(args.resolution)),
      null,
      2,
    )

    default:
      return `Unknown tool: ${name}`
  }
}
