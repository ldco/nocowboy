---
description: Plan a large chunk of work as investigation tickets on the issue tracker
when: "When a chunk of work is too large or too uncertain for one session and needs investigation tickets instead of implementation."
---

For work that is too large for one session:

1. **Identify the unknown areas** — what questions still need answers?
   - What don't we know about the domain?
   - What decisions are blocked?
   - What technical questions need investigation?

2. **Create one investigation ticket per question:**
   - Each ticket is a NUTAUSIK task
   - Title: the question to answer (e.g. «Can library X handle Y?»)
   - Goal: what knowledge we need to gain
   - AC: the concrete deliverable (a document, a prototype, a decision record)

3. **Order tickets by dependency:**
   - Some questions must be answered before others
   - Mark blocking edges via story dependency structure
   - Questions with no dependencies can be done in parallel

4. **Group under a NUTAUSIK story:**
   - Create one story for the investigation
   - Link all tickets there
   - Set story goal: «Понять как подойти к [большая задача]»

Do NOT create implementation tickets — only investigation tickets.
The goal is to clarify the path, not to build the thing.

## When to use

Use this command when:
- Work spans multiple sessions
- There are unknowns blocking decisions
- You need to explore before committing to an approach
- The task is marked as «deep» tier in NUTAUSIK

## Example output

Story: «Investigation: migrate from X to Y»
- Task 1: What does X's export format look like? (doc as AC)
- Task 2: Can Y import X's format? (prototype as AC)
- Task 3: What performance difference? (benchmark numbers as AC)
