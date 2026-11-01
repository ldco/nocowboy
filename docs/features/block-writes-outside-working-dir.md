# blockWritesOutsideWorkingDirectories — запрет записи вне рабочего каталога

> Generated from docs/roadmap.json — part of NoCowboy verification system.

## Description
Write, Edit и файловые мутации должны отклонять пути вне рабочих каталогов во ВСЕХ
режимах разрешений, а не только спрашивать. Заимствовано из Claude Code 2.1.314
(`permissions.blockWritesOutsideWorkingDirectories`).

У нас близко: `external_directory: "ask"`, read-only агенты (architect/reviewer) и защита
конфига. Не хватает жёсткого запрета записи вне рабочего каталога, не зависящего от
режима разрешений (YOLO его не должен поднимать, как не поднимает внеш-каталог-безопасность).

## Что делает
- Правило `blockWritesOutsideWorkingDirectories`: Write/Edit/NotebookEdit отклоняют путь
  вне рабочих каталогов в любом mode (включая YOLO/auto).
- Явные allow-правила на конкретный внешний путь остаются способом разрешить (не блокирует насовсем).
- Инвариант: защита конфига и внеш-каталог-безопасность не регрессируют.

## Точки кода
- `packages/opencode/src/permission/` — движок разрешений (`fromConfig`, external_directory).
- `packages/opencode/src/tool/` — Write/Edit (точки мутации).
- `packages/opencode/src/nocowboy/blocked-tools.ts` — смежная блокировка.

## AC
- Запись вне рабочего каталога отклоняется во всех режимах, включая YOLO.
- Явный allow на внешний путь работает.
- Read-only агенты не затронуты; тесты permission зелёные.

Source: docs/backlog/working/1.8.7/block-writes-outside-working-dir.md

## Key files
- `packages/opencode/src/permission/index.ts`
- `packages/opencode/src/nocowboy/permission/write-outside.ts`
- `packages/opencode/src/tool/external-directory.ts`
- `packages/opencode/src/tool/write.ts`
- `packages/opencode/src/tool/edit.ts`
- `packages/opencode/src/tool/apply_patch.ts`
- `packages/opencode/src/tool/search_replace.ts`
- `packages/opencode/test/nocowboy/permission/write-outside.test.ts`

## Verification
- File existence: ✅ not tracked
- Attestation for overseer: ✅ not required
