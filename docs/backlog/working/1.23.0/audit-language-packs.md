# Language packs — правила аудита по языкам

## Контекст

NoCowboy — харнесс: его собственный код на TypeScript, но код пользователей
может быть на любом языке. Значит аудит обязан быть языко-независимым по
контракту, а не по текущему стеку.

Сейчас tree-sitter в `@nocowboy/indexing` поддерживает ~40 расширений
(`packages/nocowboy-indexing/src/tree-sitter/index.ts`), но структурированные
definitions/call edges (`tree-sitter/ast.ts`) — только TS/JS/TSX. Без языковых
пакетов аудит любого другого языка деградирует либо в текстовый поиск, либо в
LLM-перечитывание репозитория — то есть в Traycer с его ценой и
нестабильностью.

Конспекты в соседнем каталоге `books/` (K&R C, CSS, JS, Svelte, Flutter, C
advanced, Rust, OWASP) — таксономия идиом, а не набор правил. Пакет берёт из
них направление, но каждое правило обязано быть конкретным детектором.

## Что делает

- Схема пакета: `language`, detection (расширения + манифесты), parser
  capabilities (`parse | definitions | calls | confidence`), список правил,
  идиомы и типовые дефекты, security-правила, test conventions, bad/good
  примеры.
- Приоритетные пакеты: TS/JS, Python, Go, Rust, C/C++, Java/Kotlin, C#, PHP,
  Ruby, Swift.
- Конкретные детекторы, а не проза. Примеры: Python — mutable default args,
  bare `except`, `eval`, `pickle`, `subprocess(shell=True)`; Go —
  проигнорированные ошибки, goroutine leaks, отмена контекста; Rust — `unwrap`
  в библиотеке, `unsafe` без обоснования; C — UB, размеры буферов; Java —
  `equals/hashCode`, утечки ресурсов; PHP — type juggling, SQLi; Ruby — mass
  assignment.
- Detection: расширения + манифесты (`package.json`, `pyproject.toml`,
  `go.mod`, `Cargo.toml`, `pom.xml`/`build.gradle`, `composer.json`, `Gemfile`,
  `*.csproj`). Мультиязычный репозиторий выбирает все релевантные пакеты.
- Загрузка по требованию: 2–4k токенов на пакет, только для обнаруженных
  языков; отсутствующий язык не грузится.
- Неизвестный язык — явная запись в покрытии (`unsupported-language`), а не
  «чисто».
- Пакет ссылается на источник (`books/...`, спецификация, линтер), но не
  копирует прозу книг.

## Точки кода

- `packages/opencode/src/nocowboy/audit/languages/registry.ts` — реестр пакетов.
- `packages/opencode/src/nocowboy/audit/languages/detect.ts` — язык по
  расширениям и манифестам.
- `packages/opencode/src/nocowboy/audit/languages/<lang>/pack.ts` — правила и
  идиомы.
- `packages/opencode/src/nocowboy/audit/languages/<lang>/rules.ts` — детекторы.
- `packages/nocowboy-indexing/src/tree-sitter/index.ts` — поддерживаемые
  расширения.
- `packages/nocowboy-indexing/src/tree-sitter/languageParser.ts` — карта
  языков/парсеров.
- `packages/nocowboy-indexing/src/tree-sitter/ast.ts` — definitions/calls.
- `packages/opencode/test/nocowboy/audit/languages/` — фикстуры.

## AC

- Минимум три пакета — TS, Python, Go — с detection и ≥5 конкретными
  правилами; у каждого правила есть bad/good фикстура (critical).
- Detection работает по манифесту и расширению; мультиязычный репозиторий
  выбирает все релевантные пакеты (тест).
- Неизвестный язык даёт явную запись `unsupported-language` в покрытии, а не
  «чисто» (критично).
- Пакет не грузится, если языка нет в проекте; бюджет 2–4k токенов на пакет
  (тест со счётчиком загрузок).
- Каждое правило — runnable matcher, а не текст; тест проверяет срабатывание
  на фикстуре.
- Проза книг не копируется: пакет ссылается на источник и содержит только
  правила/примеры.
- `bun run typecheck` и целевые тесты зелёные.

**Priority:** P0
**Version при импорте:** v1.23.0
