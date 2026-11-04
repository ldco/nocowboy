# Section Header — one visual system for list sections

> Design rule for the TUI. Every counted list section renders through
> `packages/opencode/src/nocowboy/components/section-header.tsx`.

## Why

Roadmap sections used to be written independently: `Blocked · 2` was bold white
while `Completed 198` was dim gray, and MCP/LSP/Token usage each invented their
own header. Two lists that mean the same thing looked like different products.

## Rules

| Role | Style | Owner |
|---|---|---|
| Primary header (screen/tab title) | `theme.text` + bold | the screen itself |
| Secondary header (list section) | `theme.textMuted` + bold | `SectionHeader` |
| Count | `theme.textMuted`, after a fixed ` · ` separator | `SectionHeader` |
| Fold marker | `icons.foldOpen` / `icons.foldClosed` | `SectionHeader` when `onToggle` is set |
| Warning/error banner | `theme.error` | the caller (not a section header) |

Spacing is fixed by the component: `marker + " " + title + " · " + count`.
A caller cannot change color, weight or spacing — only the title, count, fold
state and an optional right-aligned action (the roadmap audit button).

## Users

- Roadmap: In progress, In review, Queued, Blocked, Completed
- Sidebar: Changed files, Agents, Token usage, MCP, LSP, Todo, Background processes
- Files screen: Changed files, Project

## Interactive behaviour

A header with `onToggle` is collapsible by mouse (the label is the click target).
The component is presentational: the caller owns the open/closed signal and the
rows underneath.
