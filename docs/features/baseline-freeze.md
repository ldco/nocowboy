# Baseline и заморозка рабочего дерева (v1.8.7)

Дата снятия baseline: **2026-11-01**, окно 21:08–21:23 MSK.
Worktree: `.nocowboy/worktrees/baseline-freeze`, ветка `task/baseline-freeze`.
Изменений кода в этом айтеме нет — только фиксация состояния.

---

## 1. Исходное состояние: что реально произошло с «46 файлами»

Проверка выполнена в worktree и в trunk (`git -C ../../../`).

| Проверка | Команда | Результат |
|---|---|---|
| Дерево worktree | `git status --short` | пусто (clean) |
| Дерево trunk | `git -C ../../../ status --short` | пусто (clean) |
| Стэши | `git stash list` | пусто |
| Ветка worktree | `git branch --show-current` | `task/baseline-freeze` |
| Лог worktree | `git log --oneline -5` | `a53874738` → `23ef4656e` → `7525b19683` → `1f54683708` → `1906d85a88` |
| Worktrees | `git worktree list` | trunk (master) + 4 task-worktree, все на `a538747388` |

```
$ git status --short
(пусто)

$ git stash list
(пусто)

$ git -C ../../../ status --short
(пусто)
```

### Судьба набора: 46 файлов (17 tracked + 29 untracked)

**Достоверно установлено:**

- Набора больше нет: ни в worktree, ни в trunk нет ни одного незакоммиченного
  изменения.
- Нет ни одного стэша.
- `git reflog` в trunk от `36f0341e6d` (коммит, где айтем был создан,
  `2026-11-01 17:46:37 +0300`) до `HEAD` содержит **только коммиты** — ни
  `reset`, ни `checkout`, ни `stash`, ни `merge`.
- В диапазоне `36f0341e6d..HEAD` **есть** коммиты, трогающие исходники и тесты:
  - `1596a36356` (`fix(roadmap): keep imported backlog ideas whole and quoted`) —
    4 файла: `roadmap/backlog-import.ts`, `backlog-import.test.ts`,
    `generate-docs-render.test.ts`, `scripts/generate-docs.ts`;
  - `1906d85a88` (`feat(backlog): group ideas by release folder, next release by
    default`) — 7 файлов: `use-workspace-actions.tsx`, `workspace-actions.ts`,
    `roadmap/archive.ts`, `roadmap/backlog-import.ts`, `archive.test.ts`,
    `backlog-import.test.ts`, `workspace-actions.test.ts`.
  Это коммиты фич backlog-import / release-folders, **а не записанная операция
  «очистки грязного дерева»**.
- Полный список не-docs путей, изменённых в диапазоне, — 14 файлов: `README.md`,
  `bun.lock`, `install.sh`, `packages/app/package.json`,
  `packages/opencode/package.json`, 4 `src`-файла, 4 теста,
  `scripts/generate-docs.ts`.

**Судьбу 46 файлов по git-истории восстановить нельзя.** Исходный список
17 tracked + 29 untracked нигде не сохранён. Коммит `36f0341e6d`, создавший
айтем, добавил 27 docs-файлов — по масштабу близко к «29 untracked», но не равно
ему и относится к тому же моменту, когда набор наблюдался; выдавать это за
«решение владельца» нельзя. Связь 9 уникальных source/test-файлов из
`1596a36356`/`1906d85a88` с 17 tracked-файлами набора тоже недоказуема.

**Корректировка контекста айтема.** В постановке сказано, что trunk «был очищен
для релиза v1.8.6 коммитами `1f54683708`, `7525b19683`». Это **не
подтверждается историей**:

- `1f54683708` (`docs(backlog): schedule the open ideas for 1.8.7`) — перемещает
  25 docs-файлов из `docs/backlog/` в `docs/backlog/1.8.7/`, меняет 1 строку в
  README. Кода/тестов не касается.
- `7525b19683` (`chore(release): v1.8.6`) — 8 файлов релизных метаданных
  (README, bun.lock, docs/releases/1.8.6.md, package.json, install.sh). Кода и
  тестов не касается.

Эти два коммита не могли «принять» или «откатить» набор из 46 файлов.
`git checkout -- .` и `git clean` не пишут reflog, поэтому ручное уничтожение
набора оставило бы ровно такую картину — но подтвердить это историей нельзя.
**Точная судьба 17 tracked и 29 untracked файлов не определяется по
git-истории; выдумывать её мы не будем.** Что подтверждено — текущее дерево
чистое и baseline SHA единый.

Замечание по `tui-headless.test.ts`: файл **отслеживается git** (добавлен
`c4f062b457`, `2026-09-16`, `test(tui): run the render smoke tests headless on a
pty`) и не является untracked. В baseline он **проходит** за 75.5s
(`[129/593] PASS cli/tui/tui-headless.test.ts (75.5s)`). Утверждение айтема о
«незавершённом untracked `tui-headless.test.ts`» на текущий HEAD не
распространяется.

---

## 2. Baseline SHA

```
$ git rev-parse HEAD
a5387473886a25c9dc038fdc0cea321ac8c5a8ad

$ git -C ../../../ rev-parse HEAD
a5387473886a25c9dc038fdc0cea321ac8c5a8ad
```

**Baseline SHA = `a5387473886a25c9dc038fdc0cea321ac8c5a8ad`** (`chore(roadmap):
start the v1.8.7 wave with the first batch and declared prerequisites`).

HEAD worktree равен HEAD trunk (`master`) на момент диспатча — worktree создан
от той же вершины, поэтому baseline валиден для обоих деревьев.

---

## 3. Точка перф-протокола (якорь окружения)

Метрики производительности в этом айтеме **не снимались и не выдумываются** —
их снимет `perf-gate`. Здесь фиксируется только окружение, к которому эти
метрики будут привязаны.

| Параметр | Значение |
|---|---|
| ОС | Garuda Linux (Arch-based), ядро `7.2.11-zen1-1-zen` |
| Архитектура | `x86_64` |
| CPU | 12th Gen Intel(R) Core(TM) i7-12700H |
| Логических CPU | 20 |
| RAM (total) | `32463900 kB` ≈ 30.96 GiB (`free -h`: 30Gi) |
| Bun | `1.3.14` |
| Turbo | `2.9.14` |
| Node | `v26.12.1` |
| Host | `ldco` |

```
$ uname -a
Linux ldco 7.2.11-zen1-1-zen #1 ZEN SMP PREEMPT_DYNAMIC Fri, 16 Oct 2026
00:28:42 +0000 x86_64 GNU/Linux

$ nproc
20

$ grep MemTotal /proc/meminfo
MemTotal:       32463900 kB

$ bun --version
1.3.14
```

Метрики `perf-gate` должны приводиться вместе с этим окружением; сравнение
значений с другим железом/версией bun некорректно.

---

## 4. Baseline-гейты

### 4.1 Typecheck — PASS

Команда (одна и та же для обоих прогонов):

```
bun turbo typecheck
```

Тёплый прогон (shared worktree cache): **PASS, exit 0, 372ms, `FULL TURBO`**,
14/14 задач из кеша. Как доказательство типа-check он не годится — поэтому
сделан принудительно холодный прогон:

```
bun turbo typecheck --force
```

Результат: **PASS, exit 0, 12s wall (turbo Time: 11.251s), 0 cached**.

```
   • Packages in scope: @nocowboy/app, @nocowboy/core, @nocowboy/engine-adapter,
     @nocowboy/gateway, @nocowboy/http-recorder, @nocowboy/indexing, @nocowboy/llm,
     @nocowboy/nutausik, @nocowboy/plugin, @nocowboy/runtime, @nocowboy/sdk,
     @nocowboy/telemetry, @nocowboy/ui, @nocowboy/wol-agent, nocowboy-tui
   • Running typecheck in 15 packages
...
 Tasks:    14 successful, 14 total
Cached:    0 cached, 14 total
  Time:    11.251s
```
_EXIT=0; DURATION=12s (date-diff)._

15 пакетов в scope, 14 задач: у `packages/http-recorder` нет скрипта
`typecheck` (проверено по `package.json`).

### 4.2 Тесты — FAIL (1 детерминированное падение)

Команда:

```
bun run --cwd packages/opencode test --ci
```

Результат: **exit 1, 505s wall**, JUnit — `tests="5679" failures="1"
errors="0" time="504.203"`.

```
593 files | 592 passed | 1 failed | 0 flaky | 504.2s
```

Разбор чисел:

| Метрика | Значение | Источник |
|---|---|---|
| Файлов запущено | 593 | сводка раннера (`test-runner.ts`) |
| Файлов passed | 592 | сводка раннера |
| Файлов failed | 1 | сводка раннера |
| Flaky (прошли на ретрае) | 0 | сводка раннера |
| Тестов (testcases) | 5679 | JUnit XML |
| Skipped | 40 | JUnit XML |
| Wall time | 505s | date-diff; раннер 504.2s |

Пять запущенных файлов не эмитят ни одного testcase в JUnit (раннер всё равно
считает их PASS). Это не скипы, а пустые/заглушечные файлы:

- `config/plugin.test.ts` — 0 строк;
- `nocowboy/model-info-panel.types.test.ts` — type-only (7 строк, compile-time);
- `provider/gitlab-duo.test.ts` — весь файл закомментирован (`export {}`,
  `TODO: UNCOMMENT WHEN GITLAB SUPPORT IS COMPLETED`);
- `suggestion/suggestion.test.ts` — 2-строчная заглушка, тестов нет;
- `tool/suggest.test.ts` — 2-строчная заглушка, тестов нет.

### 4.3 Roadmap verifier — PASS

Точная команда (скрипт существует в корне, не в `packages/`):

```
bun scripts/verify-roadmap.ts
```

Результат: **exit 0, 180s wall**.

```
📊 221/221 features passed (524/524 directives)

✅ All 221 done features verified.
```

Скрипт read-only: импортирует только `readFileSync`/`existsSync`; `writeFile`,
`Bun.write`, `--fix` в нём отсутствуют. `docs/roadmap.json` и
`docs/roadmap-finished.json` не изменялись.

---

## 5. Known-flaky политика и список

**Политика.** Падение теста с ретраем фиксируется явно. Если файл прошёл только
со второй попытки — он попадает в список flaky ниже с номером попытки, и
последующая регрессия не может быть замаскирована этим списком: регрессия
означает падение на **обеих** попытках и попадает в failed, а не в flaky.
Раннер делает 1 дополнительный ретрай (`--retries 1`, всего 2 попытки).

**Наблюдённые flaky в baseline: 0.** Список пуст.

**Единственное падение — не flaky:** файл отработал две попытки
(`[159/593] FAIL nocowboy/components/nutausik.test.ts (1.6s) [attempt 2/2]`) и
упал обе.

### 5.1 Падение baseline (truthful, не чинилось)

Файл: `packages/opencode/test/nocowboy/components/nutausik.test.ts`
Тест: `NUTAUSIK initialization > has config.json in .nutausik`

```
12 |     expect(existsSync(dbPath)).toBe(true)
13 |   })
14 |
15 |   it("has config.json in .nutausik", () => {
16 |     const configPath = resolve(PROJECT_DIR, ".nutausik", "config.json")
17 |     expect(existsSync(configPath)).toBe(true)
                                          ^
  error: expect(received).toBe(expected)
  Expected: true
  Received: false
...
   4 pass
   1 fail
   7 expect() calls
```

**Корневая причина (установлена, не исправлялась — правки кода запрещены
айтемом):** тест читает `PROJECT_DIR = resolve(import.meta.dir, "../../../../..")`,
то есть корень текущего worktree, и требует наличие
`.nutausik/config.json`. Каталог `.nutausik/` игнорируется git
(`.gitignore:97`), поэтому в свежем worktree его нет — есть только
`nutausik.db`, созданный рантаймом. В trunk же `config.json` присутствует
локально (создан `2026-07-04`). То есть тест зависит от незатрекованного
локального файла и в изолированном worktree детерминированно красный.

```
$ ls .nutausik
nutausik.db

$ ls ../../../.nutausik
config.json  nutausik.db

$ git check-ignore -v .nutausik/config.json
.gitignore:97:.nutausik/	.nutausik/config.json
```

Это фиксируется как **baseline-факт**: suite красный, причина — worktree-локальное
окружение, а не регрессия кода. Исправление (сделать тест worktree-safe или
генерировать `config.json` в тесте) — отдельная задача, вне scope этого айтема.

### 5.2 Skipped тесты (40, по именам)

Источник — JUnit XML: 5679 `<testcase>`-блоков, из них 40 содержат `<skipped />`.
Сгруппировано по файлам (14 файлов):

- `test/config/tui.test.ts` (3):
  - `defaults Ctrl+Z to input undo on Windows`
  - `keeps explicit input undo overrides on Windows`
  - `ignores terminal suspend bindings on Windows`
- `test/file/fsmonitor.test.ts` (2):
  - `status does not start fsmonitor for readonly git checks`
  - `read does not start fsmonitor for git diffs`
- `test/file/watcher.test.ts` (6):
  - `publishes root create, update, and delete events`
  - `watches non-git roots`
  - `cleanup stops publishing events`
  - `ignores .git/index changes`
  - `publishes .git/HEAD events`
  - `publishes .git/HEAD events through a symlinked .git directory`
- `test/nocowboy/indexing-startup.test.ts` (1):
  - `ignores a project-scoped NoCowboy origin`
- `test/nocowboy/server/httpapi-nocowboy-edit.test.ts` (7):
  - `requires NoCowboy Gateway authentication for the NoCowboy-backed model`
  - `rejects non-edit placeholder targets`
  - `proxies Kilo-backed edits with gateway auth and autocomplete headers`
  - `preserves direct Inception BYOK edits`
  - `passes upstream statuses through when the error body is unreadable`
  - `maps upstream timeouts to 504`
  - `maps request cancellation to 499`
- `test/nocowboy/server/httpapi-public.test.ts` (9):
  - `uses NoCowboy branding`
  - `constrains embedding model metadata`
  - `constrains agent builder route ids`
  - `keeps workspace routing queries on background process routes`
  - `keeps directory routing queries on NoCowboy Console routes`
  - `keeps workspace routing queries on all NoCowboy-owned routed endpoints`
  - `keeps personal organization resets nullable`
  - `keeps NoCowboy Gateway responses nullable`
  - `keeps transcription prompts in the public contract`
- `test/nocowboy/session-export/perf.test.ts` (2):
  - `ineligible beforeRequest p99 stays under 0.1 ms`
  - `eligible beforeRequest p99 stays under 1 ms for 256 KB inputs`
- `test/project/worktree-remove.test.ts` (1):
  - `stops fsmonitor before removing a worktree`
- `test/server/httpapi-sync.test.ts` (1):
  - `returns structured validation errors`
- `test/session/instruction.test.ts` (1):
  - `fetches remote instructions from config URLs via HttpClient`
- `test/session/prompt-concurrent.test.ts` (1):
  - `prompt submitted during an active run is included in the next LLM input`
- `test/session/prompt-tools.test.ts` (1):
  - `glob tool keeps instance context during prompt runs`
- `test/session/structured-output-integration.test.ts` (4):
  - `produces structured output with simple schema`
  - `produces structured output with nested objects`
  - `works with text outputFormat (default)`
  - `stores outputFormat on user message`
- `test/snapshot/snapshot.test.ts` (1):
  - `unicode filenames modification and restore`

Сумма по файлам: 3+2+6+1+7+9+2+1+1+1+1+1+4+1 = **40**, совпадает с
`skipped` в JUnit и с числом `<skipped />`-узлов.

---

## 6. Чистота дерева после прогонов

```
$ git status --short
(пусто)
```

Прогоны не оставили отслеживаемых изменений. Сгенерированные артефакты
игнорируются git:

```
$ git status --short --ignored
!! .nutausik/
!! packages/opencode/.artifacts/
...
```

`packages/opencode/.artifacts/` — JUnit XML (`--ci`), уже в
`.gitignore` (`packages/opencode/.gitignore:11`).

---

## 7. Воспроизведение

```bash
# окружение и SHA
git rev-parse HEAD
uname -a; nproc; grep MemTotal /proc/meminfo; bun --version

# гейты
bun turbo typecheck --force                       # PASS, ~12s
bun run --cwd packages/opencode test --ci         # FAIL (1), 505s, 40 skipped
bun scripts/verify-roadmap.ts                     # PASS, 221/221, 180s

# чистота
git status --short                                # пусто
```

---

## 8. Что НЕ делалось (по ограничениям айтема)

- Кода не меняли: только этот документ.
- Не правили `docs/roadmap.json`, `docs/roadmap-finished.json`.
- Не запускали `scripts/generate-docs.ts`.
- Не «чинили» упавший тест и не трогали flaky — только зафиксировали.
- Не выдумывали перф-метрики: их снимет `perf-gate`.
