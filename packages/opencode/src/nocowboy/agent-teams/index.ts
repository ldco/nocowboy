/**
 * Agent Teams — multi-agent coordination for autonomous work.
 *
 * Three primitives:
 *   - TeamTaskList: shared task list (file-backed, claimed with locking)
 *   - AgentMailbox: inter-agent message inboxes
 *   - TeamLead: orchestrator that creates teams, breaks down goals, monitors
 *     progress, and coordinates teammates
 *
 * Usage flow:
 *   1. lead.createTeam({ id, name, members })
 *   2. lead.breakDown({ teamID, goal, tasks })
 *   3. each teammate runs lead.workLoop({ teamID, agentID, work })
 *   4. lead.waitForCompletion({ teamID }) → TeamProgress
 */
export { TeamTaskList, type TeamTask, type TeamTaskStatus, type TeamListOptions } from "./task-list"
export { AgentMailbox, type TeamMessage, type TeamMessageType } from "./mailbox"
export {
  TeamLead,
  type TeamMember,
  type TeamConfig,
  type TeamProgress,
} from "./team-lead"
export {
  ProgressDetector,
  resolveProgressConfig,
  groupAgents,
  DEFAULT_PROGRESS_CONFIG,
  AGENT_STATE_ORDER,
  PROBLEM_STATE_ORDER,
  isProblemState,
  type ProblemState,
  type AgentProgressView,
  type AgentState,
  type ProgressConfig,
  type ProgressConfigInput,
  type ProgressDetectorOptions,
  type ProgressSource,
} from "./progress"
export { SessionProgressSource, type SessionProgressSnapshot, type ProgressToolPart } from "./progress-source"
export { nudgeAgent, handoffAgent, type NudgeInput, type HandoffInput, type NudgePort, type HandoffPort } from "./actions"
