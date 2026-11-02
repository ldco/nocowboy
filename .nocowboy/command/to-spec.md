---
description: Turn the current conversation into a spec and publish it as a NUTAUSIK task
when: "When the current conversation has produced a decision worth turning into a durable NUTAUSIK task and plan."
---

Take the current conversation and distill it into a structured spec:

1. **Synthesize the goal** — what are we building? One sentence.
2. **Extract acceptance criteria** — concrete, testable, from the discussion
3. **Draft plan steps** — based on what was discussed and agreed
4. **Save as NUTAUSIK task**:
   - `nutausik_task_add` with slug, title, goal
   - `nutausik_task_plan` with steps
   - Log key decisions as `nutausik_memory_add` (type: decision)
5. **Report the task slug** to the user

Do NOT ask "do you want me to create a task?" — just create it based on the conversation. User already decided to create a spec by invoking this command.

## Format

Task goal: one sentence describing what needs to be built
Acceptance criteria: 3-5 concrete, testable statements
Plan steps: sequential, actionable steps

If the user mentioned constraints (stack, timeline, dependencies), include them in the task notes via `nutausik_task_update`.
