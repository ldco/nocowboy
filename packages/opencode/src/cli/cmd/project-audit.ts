import { cmd } from "./cmd"
import { PROJECT_AUDIT_DESCRIBE, projectAuditBuilder, runProjectAudit, type ProjectAuditArgs } from "./audit"

/**
 * The agent project audit as a first-class command.
 *
 * `audit project-audit` remains for one release; both surfaces share the same
 * options and handler, so they cannot drift.
 */
export const ProjectAuditCommand = cmd({
  command: "project-audit",
  describe: PROJECT_AUDIT_DESCRIBE,
  builder: projectAuditBuilder,
  handler: async (args: ProjectAuditArgs) => {
    const code = await runProjectAudit(args)
    if (code !== 0) process.exitCode = code
  },
})
