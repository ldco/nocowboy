# blockWritesOutsideWorkingDirectories — запрет записи вне рабочего каталога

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