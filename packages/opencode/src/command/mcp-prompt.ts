/**
 * Routing for MCP prompts that are scoped to a project.
 *
 * A tool call carries its own `projectDir`; a prompt does not, so a shared
 * daemon used to read prompts from its own working directory — a different
 * database than the tools had just written to. The instance knows which project
 * the session belongs to and fills the argument the server declares for it.
 *
 * The project argument is routing, not content: it is filled on every render and
 * kept out of the user-facing hints, while every other declared argument becomes
 * a positional `$N` placeholder in the template.
 */
export const AUTO_PROJECT_ARGUMENT = "project_dir"

export interface PromptArgument {
  name: string
}

function userArguments(declared: readonly PromptArgument[]): PromptArgument[] {
  return declared.filter((argument) => argument.name !== AUTO_PROJECT_ARGUMENT)
}

export function mcpPromptArguments(
  declared: readonly PromptArgument[],
  projectDir: string,
): Record<string, string> {
  const user = userArguments(declared)
  return Object.fromEntries(
    declared.map((argument): [string, string] => {
      if (argument.name === AUTO_PROJECT_ARGUMENT) return [argument.name, projectDir]
      return [argument.name, `$${user.findIndex((candidate) => candidate.name === argument.name) + 1}`]
    }),
  )
}

export function mcpPromptHints(declared: readonly PromptArgument[]): string[] {
  return userArguments(declared).map((_, i) => `$${i + 1}`)
}
