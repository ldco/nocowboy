import type { Prompt, GetPromptResult, PromptMessage } from '@modelcontextprotocol/sdk/types.js'
import { openProjectBackend } from '../backend/open.js'
import type { SQLiteBackend } from '../backend/database.js'
import * as crud from '../backend/crud.js'

/**
 * The project the prompt reads.
 *
 * A prompt has no per-request project field of its own, so the client passes
 * one as an argument and the server accepts it exactly like a tool's
 * `projectDir` (argument, then `NUTAUSIK_PROJECT_DIR`, then cwd). Without this
 * the shared daemon answered prompts from its own working directory — a
 * different database than the tools had just written to.
 */
const PROJECT_DIR_ARGUMENT = {
  name: 'project_dir',
  description: 'Project root to read; defaults to NUTAUSIK_PROJECT_DIR, then the server working directory',
  required: false,
} as const

export const PROMPTS: Prompt[] = [
  {
    name: 'dream',
    description: 'Summarize session learnings and save them as NUTAUSIK memory',
    arguments: [
      {
        name: 'session_summary',
        description: 'Brief summary of what was accomplished this session',
        required: false,
      },
      PROJECT_DIR_ARGUMENT,
    ],
  },
  {
    name: 'memory',
    description: 'Surface recent memory entries for agent context injection',
    arguments: [
      {
        name: 'last',
        description: 'Number of recent memories to surface (default: 5)',
        required: false,
      },
      PROJECT_DIR_ARGUMENT,
    ],
  },
  {
    name: 'context_inject',
    description: 'Generate NUTAUSIK context block showing active task, TODOs, recent memory, and decisions',
    arguments: [
      {
        name: 'format',
        description: 'Output format: text (default) or json',
        required: false,
      },
      PROJECT_DIR_ARGUMENT,
    ],
  },
]

function textContent(text: string): PromptMessage['content'] {
  return { type: 'text' as const, text }
}

function userMsg(text: string): PromptMessage {
  return { role: 'user' as const, content: textContent(text) }
}

/**
 * Generate a "dream" prompt — processes session learnings and saves memory.
 * Context: End-of-session reflection.
 */
function handleDream(args: Record<string, string | undefined>): GetPromptResult {
  const summary = args.session_summary ?? ''
  const be = openProjectBackend(args.project_dir)
  try {
    const memories = crud.memoryList(be, {})
    const recentMemories = memories.slice(-5).reverse()
    const decisions = crud.decisionList(be)
    const recentDecisions = decisions.slice(-3)

    const memoryBlock = recentMemories.length > 0
      ? recentMemories.map(m => `- [${m.type}] ${m.title}: ${m.content.slice(0, 200)}`).join('\n')
      : '(no memory yet)'

    const decisionBlock = recentDecisions.length > 0
      ? recentDecisions.map(d => `- ${d.decision}`).join('\n')
      : '(no decisions yet)'

    const promptText = [
      '## Session Dream — Process Learnings',
      '',
      'Review the session below and extract key learnings: patterns, gotchas, conventions, or dead ends.',
      `Session summary: ${summary || '(not provided)'}`,
      '',
      '### Existing memory context:',
      memoryBlock,
      '',
      '### Existing decisions:',
      decisionBlock,
      '',
      '### Instructions:',
      '1. Identify 1-3 key learnings from this session.',
      '2. For each learning, determine if it is a:',
      '   - **pattern**: repeatable approach worth remembering',
      '   - **gotcha**: easy-to-make mistake with a specific fix',
      '   - **convention**: team/project decision worth documenting',
      '   - **dead_end**: approach that was tried and failed (save time for others)',
      '3. Call `nutausik_memory_add` for each learning with appropriate type.',
      '4. Call `nutausik_memory_decide` for any design decisions made.',
    ].join('\n')

    return {
      description: 'Session dream: process learnings and persist to NUTAUSIK memory',
      messages: [userMsg(promptText)],
    }
  } finally {
    be.close()
  }
}

/**
 * Generate a "memory" prompt — surface recent memory for agent context.
 * Returns a context block of recent memories.
 */
function handleMemory(args: Record<string, string | undefined>): GetPromptResult {
  const last = Number(args.last) || 5
  const be = openProjectBackend(args.project_dir)
  try {
    const memories = crud.memoryList(be, {})
    const recentMemories = memories.slice(-last).reverse()

    if (recentMemories.length === 0) {
      return {
        description: 'Recent memory context',
        messages: [userMsg('No memory entries found. You have a clean slate.')],
      }
    }

    const blocks: string[] = ['<nutausik_memory>']
    blocks.push(`Recent memory (${recentMemories.length}):`)
    for (const m of recentMemories) {
      const label = m.type === 'pattern' ? '(pattern)' :
        m.type === 'gotcha' ? '(gotcha)' :
        m.type === 'dead_end' ? '(dead_end)' :
        m.type === 'convention' ? '(convention)' : '(context)'
      blocks.push(`  ${label} ${m.title}`)
      if (m.content) {
        const lines = m.content.split('\n').filter(Boolean)
        for (const line of lines.slice(0, 3)) {
          blocks.push(`    ${line.slice(0, 200)}`)
        }
      }
      if (m.tags) blocks.push(`    tags: ${m.tags}`)
    }
    blocks.push('</nutausik_memory>')

    return {
      description: `Recent memory context (last ${recentMemories.length} entries)`,
      messages: [userMsg(blocks.join('\n'))],
    }
  } finally {
    be.close()
  }
}

/**
 * Generate a "context_inject" prompt — full NUTAUSIK context block.
 * Reuses the logic from service/context-inject.ts but returns as a prompt.
 */
async function handleContextInject(args: Record<string, string | undefined>): Promise<GetPromptResult> {
  const be = openProjectBackend(args.project_dir)
  try {
    const { contextInject } = await import('../service/context-inject.js') as { contextInject: (be: SQLiteBackend) => string }
    const block = contextInject(be)
    const format = args.format ?? 'text'

    if (format === 'json') {
      return {
        description: 'NUTAUSIK context block',
        messages: [userMsg(block)],
      }
    }

    const promptText = [
      '## NUTAUSIK Context',
      '',
      'The following context block is injected from NUTAUSIK. Use it to understand the current project state:',
      '',
      block,
      '',
      '### Instructions:',
      '- If there is an active task, work on that task.',
      '- If you find TODOs in planning status, consider what to work on next.',
      '- Respect decisions and memory from previous sessions.',
    ].join('\n')

    return {
      description: 'NUTAUSIK context block with active task, TODOs, memory, and decisions',
      messages: [userMsg(promptText)],
    }
  } finally {
    be.close()
  }
}

export async function promptHandler(name: string, args: Record<string, string | undefined>): Promise<GetPromptResult> {
  switch (name) {
    case 'dream':
      return handleDream(args)
    case 'memory':
      return handleMemory(args)
    case 'context_inject':
      return handleContextInject(args)
    default:
      throw new Error(`Unknown prompt: ${name}`)
  }
}
