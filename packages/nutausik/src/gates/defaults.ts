import type { GateTrigger, GateSeverity } from '../types/index.js'

export interface GateDefinition {
  name: string
  description: string
  enabled: boolean
  severity: GateSeverity
  trigger: GateTrigger[]
  command?: string
  timeout?: number
  maxLines?: number
  fileExtensions?: string[]
  stacks?: string[]
}

export const UNIVERSAL_GATES: GateDefinition[] = [
  {
    name: 'filesize',
    description: 'File is under 400 lines',
    enabled: true,
    severity: 'block',
    trigger: ['verify', 'commit'],
    maxLines: 400,
    fileExtensions: ['.py', '.ts', '.tsx', '.js', '.go', '.rs', '.java', '.rb', '.php', '.vue', '.svelte'],
  },
  {
    name: 'qg0_check',
    description: 'QG-0: goal and acceptance criteria present',
    enabled: true,
    severity: 'block',
    trigger: ['task-done'],
  },
  {
    name: 'ac_check',
    description: 'AC verification checklist complete',
    enabled: true,
    severity: 'block',
    trigger: ['task-done'],
  },
]

export const STACK_GATES: Record<string, GateDefinition[]> = {
  python: [
    { name: 'ruff', description: 'Ruff lint', enabled: true, severity: 'warn', trigger: ['verify', 'commit'], command: 'ruff check {files}', fileExtensions: ['.py'] },
    { name: 'mypy', description: 'Mypy type check', enabled: true, severity: 'warn', trigger: ['verify', 'commit'], command: 'mypy {files}', fileExtensions: ['.py'] },
  ],
  typescript: [
    { name: 'tsc', description: 'TypeScript type check', enabled: true, severity: 'block', trigger: ['verify'], command: 'tsc --noEmit', fileExtensions: ['.ts', '.tsx'] },
    { name: 'eslint', description: 'ESLint', enabled: true, severity: 'warn', trigger: ['verify'], command: 'eslint {files}', fileExtensions: ['.ts', '.tsx'] },
  ],
  go: [
    { name: 'go_vet', description: 'Go vet', enabled: true, severity: 'warn', trigger: ['verify'], command: 'go vet {files}', fileExtensions: ['.go'] },
    { name: 'golangci_lint', description: 'GolangCI lint', enabled: true, severity: 'warn', trigger: ['verify'], command: 'golangci-lint run {files}', fileExtensions: ['.go'] },
  ],
  rust: [
    { name: 'clippy', description: 'Clippy lint', enabled: true, severity: 'warn', trigger: ['verify'], command: 'cargo clippy', fileExtensions: ['.rs'] },
    { name: 'cargo_check', description: 'Cargo check', enabled: true, severity: 'block', trigger: ['verify'], command: 'cargo check', fileExtensions: ['.rs'] },
  ],
}

/**
 * The certification gate for task_done. A gate that did not run is not a gate
 * that passed: when the harness could not reach the memory endpoint, none of
 * the gates above executed for that completion, so done may only be recorded
 * through an explicit manual override backed by recorded AC evidence.
 */
export type CertificationState = 'gates' | 'degraded' | 'manual'

export const CERTIFICATION_UNAVAILABLE_REFUSAL =
  'CERTIFICATION BLOCKED: the memory endpoint is unavailable, so no certification gate ran. ' +
  'A gate that did not run is not a gate that passed. Retry once the endpoint is reachable, or ' +
  'override explicitly with ac_verified=true and recorded AC evidence (nutausik_ac_evidence_log).'

export const CERTIFICATION_EVIDENCE_REFUSAL =
  'CERTIFICATION BLOCKED: ac_verified=true is not enough while the memory endpoint is unavailable. ' +
  'Record the evidence first with nutausik_ac_evidence_log; a manual override without evidence is unchecked.'

