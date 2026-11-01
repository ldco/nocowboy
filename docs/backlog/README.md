# Backlog

Одна папка, один файл на идею. Это человеческий вход, не генератор.

```
docs/backlog/<name>.md          очередь: ждёт импорта в roadmap.json
docs/backlog/working/<name>.md  импортировано, фича ещё не done
docs/backlog/finished/<name>.md фича done/abandoned
```

- Импорт (кнопка в промпт-баре, `/backlog-import`, `nocowboy roadmap import`)
  читает только верхний уровень папки, добавляет новое в `docs/roadmap.json`
  как `planned` **без версии** и **после успешной записи** переносит
  импортированные файлы в `working/`.
- Когда фича становится терминальной, `worktree finish` архивирует её в
  `docs/roadmap-finished.json` и переносит файл из `working/` в `finished/`.
- Содержимое файлов никогда не редактируется автоматикой. Повторный импорт
  идемпотентен.
- Старые `docs/BACKLOG.md`, `docs/human_backlog/` и `docs/human-backlog/`
  больше не читаются; импорт предупреждает, если они есть, и не удаляет их.
