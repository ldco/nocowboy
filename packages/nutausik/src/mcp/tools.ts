import type { Tool } from './index.js'
import { MEMORY_TYPES } from './contract.js'

const T: Tool[] = []

function add(name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): void {
  const inputSchema: Record<string, unknown> = {
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
  }
  T.push({ name, description, inputSchema })
}

// ── Status ──────────────────────────────────────────────────────
add('nutausik_status', 'Project status overview', {
  compact: { type: 'boolean', description: 'Compact JSON output' },
})

// ── Task lifecycle (19 tools) ───────────────────────────────────
add('nutausik_task_add', 'Create a new task', {
  story_slug: { type: 'string', description: 'Parent story slug' },
  slug: { type: 'string', description: 'Task slug' },
  title: { type: 'string', description: 'Task title' },
  goal: { type: 'string', description: 'Goal' },
  complexity: { type: 'string', enum: ['simple', 'medium', 'complex'] },
  role: { type: 'string' },
  tier: { type: 'string', enum: ['trivial', 'light', 'moderate', 'substantial', 'deep'] },
  stack: { type: 'string' },
  feature_id: { type: 'string', description: 'Roadmap feature slug this task executes' },
  kind: { type: 'string', enum: ['product', 'internal', 'research'], description: 'product participates in roadmap promotion; internal/research do not' },
}, ['slug', 'title'])

add('nutausik_task_quick', 'Quick-create a task', {
  title: { type: 'string' },
  goal: { type: 'string' },
  role: { type: 'string' },
  stack: { type: 'string' },
  acceptance_criteria: { type: 'string' },
}, ['title'])

add('nutausik_task_start', 'Start a task (QG-0 enforced). Pass slug, or feature to create/reuse the one task linked to a roadmap item.', {
  slug: { type: 'string', description: 'Task slug' },
  feature: { type: 'string', description: 'Roadmap feature slug: create or reuse its single linked task and start it' },
})
add('nutausik_task_link', 'Create or reuse the one task linked to a roadmap feature (idempotent)', {
  feature: { type: 'string', description: 'Roadmap feature slug' },
  start: { type: 'boolean', description: 'Start the linked task after linking (QG-0 applies)' },
  title: { type: 'string', description: 'Optional task title override' },
  goal: { type: 'string', description: 'Optional goal override' },
  acceptance_criteria: { type: 'string', description: 'Optional acceptance criteria override' },
}, ['feature'])
add('nutausik_task_done', 'Complete a task (QG-2 enforced)', {
  slug: { type: 'string' },
  ac_verified: { type: 'boolean', description: 'Acceptance criteria verified' },
  memory_status: { type: 'string', enum: ['available', 'degraded', 'unavailable'], description: 'Observed memory endpoint status at completion; a gate that did not run cannot pass' },
}, ['slug'])
add('nutausik_task_done_with_concerns', 'Complete a task with known concerns (escalation status)', {
  slug: { type: 'string' },
  concerns: { type: 'string', description: 'Known concerns or reasons for escalation' },
}, ['slug'])
add('nutausik_task_show', 'Show task details', { slug: { type: 'string' } }, ['slug'])
add('nutausik_task_list', 'List tasks', {
  status: { type: 'string' },
  story: { type: 'string' },
  epic: { type: 'string' },
  role: { type: 'string' },
  stack: { type: 'string' },
  feature: { type: 'string', description: 'Only tasks linked to this roadmap feature' },
  kind: { type: 'string', enum: ['product', 'internal', 'research'] },
})
add('nutausik_task_update', 'Update task fields', {
  slug: { type: 'string' }, title: { type: 'string' }, goal: { type: 'string' },
  plan: { type: 'string' }, notes: { type: 'string' }, acceptance_criteria: { type: 'string' },
  status: { type: 'string', enum: ['planning', 'active', 'blocked', 'review', 'done'] },
  stack: { type: 'string' }, role: { type: 'string' }, tier: { type: 'string' },
}, ['slug'])
add('nutausik_task_log', 'Log to task', { slug: { type: 'string' }, message: { type: 'string' }, phase: { type: 'string' } }, ['slug', 'message'])
add('nutausik_task_logs', 'Show task logs', { slug: { type: 'string' }, phase: { type: 'string' } }, ['slug'])
add('nutausik_task_block', 'Block a task', { slug: { type: 'string' } }, ['slug'])
add('nutausik_task_unblock', 'Unblock a task', { slug: { type: 'string' } }, ['slug'])
add('nutausik_task_review', 'Move to review', { slug: { type: 'string' } }, ['slug'])
add('nutausik_task_delete', 'Delete a task', { slug: { type: 'string' } }, ['slug'])
add('nutausik_task_claim', 'Claim a task', { slug: { type: 'string' }, agent_id: { type: 'string' } }, ['slug', 'agent_id'])
add('nutausik_task_unclaim', 'Release a task', { slug: { type: 'string' } }, ['slug'])
// ── Session (4 tools) ──────────────────────────────────────────
add('nutausik_session_start', 'Start a new session', {})
add('nutausik_session_end', 'End the active session', {})
add('nutausik_session_current', 'Show active session', {})
// ── Epic (3 tools) ─────────────────────────────────────────────
add('nutausik_epic_add', 'Create epic', { slug: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } }, ['slug', 'title'])
add('nutausik_epic_list', 'List epics', { status: { type: 'string' } })
add('nutausik_epic_delete', 'Delete epic', { slug: { type: 'string' } }, ['slug'])

// ── Story (5 tools) ────────────────────────────────────────────
add('nutausik_story_add', 'Create story', { epic_slug: { type: 'string' }, slug: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } }, ['epic_slug', 'slug', 'title'])
add('nutausik_story_list', 'List stories', { epic: { type: 'string' }, status: { type: 'string' } })
add('nutausik_story_show', 'Show story', { slug: { type: 'string' } }, ['slug'])
add('nutausik_story_update', 'Update story', { slug: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, ['slug'])
add('nutausik_story_delete', 'Delete story', { slug: { type: 'string' } }, ['slug'])

// ── Memory & decisions (12 tools) ──────────────────────────────
add('nutausik_memory_add', 'Add memory', { type: { type: 'string', enum: [...MEMORY_TYPES] }, title: { type: 'string' }, content: { type: 'string' }, tags: { type: 'string' }, task_slug: { type: 'string' } }, ['type', 'title', 'content'])
add('nutausik_memory_search', 'Search memory', { query: { type: 'string' }, limit: { type: 'number' } }, ['query'])
add('nutausik_memory_get', 'Get memory', { id: { type: 'number' } }, ['id'])
add('nutausik_memory_update', 'Update memory', { id: { type: 'number' }, title: { type: 'string' }, content: { type: 'string' }, tags: { type: 'string' } }, ['id'])
add('nutausik_memory_delete', 'Delete memory', { id: { type: 'number' } }, ['id'])
add('nutausik_memory_list', 'List memory', { type: { type: 'string' }, task_slug: { type: 'string' } })
add('nutausik_memory_compact', 'Compact memory block', { last: { type: 'number' } })
add('nutausik_memory_surface', 'Surface recent memory', { last: { type: 'number' } })
add('nutausik_memory_block', 'Memory block for context injection', { last: { type: 'number' } })
add('nutausik_memory_decide', 'Record decision', { decision: { type: 'string' }, rationale: { type: 'string' }, task_slug: { type: 'string' } }, ['decision'])
add('nutausik_decision_add', 'Add decision', { decision: { type: 'string' }, task_slug: { type: 'string' }, rationale: { type: 'string' } }, ['decision'])
add('nutausik_decision_list', 'List decisions', { task_slug: { type: 'string' } })

// ── Verify & evidence (4 tools) ────────────────────────────────
add('nutausik_verify', 'Run verification', {
  task_slug: { type: 'string' },
  relevant_files: { type: 'string' },
  scope: { type: 'string', enum: ['lightweight', 'standard', 'high', 'critical', 'manual'] },
})
add('nutausik_gates_list', 'List gates', {})
add('nutausik_ac_evidence_log', 'Log AC evidence', { slug: { type: 'string' }, evidence: { type: 'string' } }, ['slug', 'evidence'])
add('nutausik_ac_evidence_list', 'List AC evidence', { slug: { type: 'string' } }, ['slug'])

// ── Diagnostics (3 tools) ──────────────────────────────────────
add('nutausik_health', 'Server health', {})
add('nutausik_doctor', 'Full diagnostics', {})
add('nutausik_session_usage', 'Session usage summary', { session_id: { type: 'number' } })


// ── Search (1 tool) ────────────────────────────────────────────
add('nutausik_fts_search', 'FTS5 search across tasks, memory, decisions', {
  query: { type: 'string', description: 'Search query' },
  limit: { type: 'number', description: 'Max results' },
}, ['query'])


// ── Planning (3 tools) ─────────────────────────────────────────
add('nutausik_task_plan', 'Set plan steps for a task', {
  slug: { type: 'string', description: 'Task slug' },
  steps: { type: 'string', description: 'JSON array of plan steps' },
}, ['slug', 'steps'])

add('nutausik_task_step', 'Mark a plan step as done', {
  slug: { type: 'string', description: 'Task slug' },
  step_num: { type: 'number', description: 'Step number (1-based)' },
}, ['slug', 'step_num'])

add('nutausik_task_progress', "Where a task's plan stands: completed steps, the next step, and whether it is complete — the durable resume read model", {
  slug: { type: 'string', description: 'Task slug' },
}, ['slug'])

// ── Handoff & close (4 tools) ────────────────────────────────
add('nutausik_handoff_save', 'Save handoff data for the next session', {
  session_id: { type: 'string', description: 'Session ID' },
  task_slug: { type: 'string', description: 'Optional task slug' },
  summary: { type: 'string', description: 'Session summary' },
  last_message: { type: 'string', description: 'Last message content' },
  state: { type: 'object', description: 'Additional state key-value pairs' },
}, ['session_id', 'summary'])
add('nutausik_handoff_load', 'Load handoff data from previous session', {
  session_id: { type: 'string', description: 'Optional session ID. Latest if omitted.' },
})
add('nutausik_coherence_check', 'Validate a plan against memory, decisions, and existing tasks', {
  steps: { type: 'array', items: { type: 'string' }, description: 'Plan steps to validate' },
  task_slug: { type: 'string', description: 'Optional task slug to check for duplicates' },
}, ['steps'])
add('nutausik_loop_close', 'Compare plan vs actual, generate SUMMARY', {
  slug: { type: 'string', description: 'Task slug to close the loop for' },
}, ['slug'])

// ── Escalations (3 tools) ──────────────────────────────────────
add('nutausik_escalate', 'Record a blocker escalation and route it by severity (P0 human / P1 review / P2 backlog)', {
  severity: { type: 'string', enum: ['P0', 'P1', 'P2'], description: 'P0 wakes the human, P1 queues for review, P2 files to the backlog' },
  reason: { type: 'string', description: 'What is blocked and what is needed' },
  agent: { type: 'string', description: 'Role that escalated (the current agent name)' },
  task_id: { type: 'string', description: 'Task slug or work item the escalation belongs to' },
  target: { type: 'string', description: 'Optional explicit addressee; defaults by severity' },
  project_root: {
    type: 'string',
    description: 'Repository the blocker belongs to (absolute path); defaults to the project the call opened',
  },
}, ['severity', 'reason', 'agent'])
add('nutausik_escalation_list', 'List escalations (open by default, most severe first)', {
  include_acked: { type: 'boolean', description: 'Include acknowledged escalations' },
  severity: { type: 'string', enum: ['P0', 'P1', 'P2'] },
})
add('nutausik_escalation_ack', 'Acknowledge (clear) an escalation; repeated calls are idempotent', {
  id: { type: 'string', description: 'Escalation id' },
}, ['id'])
add('nutausik_escalation_resolve', 'Close an escalation with evidence that its cause is gone (required proof)', {
  id: { type: 'string', description: 'Escalation id' },
  resolution: { type: 'string', description: 'Proof the cause is gone (command output, commit SHA, re-check result)' },
}, ['id', 'resolution'])

export const TOOLS: Tool[] = T
