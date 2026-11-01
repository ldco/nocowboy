# Headless TUI-тест-харнесс — двухъярусный контракт + seam

Рендер-тесты TUI требуют реального TTY и не идут headless, поэтому рефакторинг слоёв TUI
не защищён автотестами. `@opentui/solid` уже даёт `testRender` / `createTestRenderer`
(`captureCharFrame`, `waitForFrame`, mock input/mouse) — это уровень детерминированного рендера.

## Что делает
- **Уровень 1 (unit, in-memory, детерминированный)**: `@opentui/solid.testRender` — mount app,
  sidebar + табы (info/history/commands/settings) + 1–2 диалога, без реального TTY.
- **Уровень 2 (E2E, PTY через `@lydell/node-pty`)**: реальный launch → ready-frame, в CI.
- **Seam**: сейчас `tui()` сам создаёт `createCliRenderer`; ввести factory/injection рендерера,
  чтобы testRender и реальный рендерер входили через один интерфейс.
- `skipIf(...)` запрещён — отсутствие PTY/зависимости = fail, не тихий skip.
- Заменить untracked Python/pty `tui-headless.test.ts` (18.5s) на node-pty deterministic path.

## Точки кода
- `packages/opencode/src/cli/cmd/tui/` + `@opentui/solid` (`testRender`, `createTestRenderer`).
- `packages/opencode/src/cli/cmd/tui/worker.ts` — точка создания `createCliRenderer` (seam).
- `@lydell/node-pty` (catalog) — уровень 2.
- `docs/reference/known-test-failures.md` — зафиксированный gap.

## AC
- Уровень 1 проходит headless в CI, детерминированно (нет escape-интервалов/интервалов).
- Уровень 2 запускает реальный TUI в PTY и определяет ready-frame, без `skipIf`.
- Рендерер инъецируется через factory — тест и прод используют один seam.
- Регрессия рендера после вычистки слоёв ловится уровнем 1.