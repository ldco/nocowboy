# Единые hover-подсказки, перенос бэклога и выбор того, что импортировать

> Код: `components/hover-tip.tsx`, `components/icon-button.tsx`,
> `components/dialog-backlog-import.tsx`, `roadmap/backlog-import.ts`,
> `roadmap/backlog-scope.ts`.

## 1. Один hover для всех кнопок промпта

Раньше подсказки жили в двух моделях: `IconButton` показывал всплывающий бокс, а
остальные кнопки (YOLO, вложение, вставка, очистка, отправка, микрофон) только
переписывали постоянную строку `ActionHintBar` под промптом. Строка дублировала
hover, занимала место и требовала `F4`/Tab-навигации.

Теперь `HoverTipView` — единственный примитив:

- бокс появляется над кнопкой при наведении и исчезает при `mouseout`;
- ширина считается из `Bun.stringWidth` и ограничивается расстоянием до левого
  края, поэтому длинная подсказка не уезжает за экран;
- показывается и горячая клавиша, если у действия она есть;
- disabled-кнопка показывает причину недоступности вместо обещания клика.

`ActionHintBar`, `ui/action-registry.ts`, привязка `F4`/`prompt.actions` и их
тесты удалены. Проверка: `test/nocowboy/hover-tip.test.tsx`,
`test/nocowboy/icon-button.test.tsx`.

## 2. Бэклог только переносится

Жизненный цикл тикета — это **move**, а не copy:

```
docs/backlog/<name>.md          → docs/backlog/working/<name>.md
docs/backlog/working/<name>.md  → docs/backlog/finished/<name>.md
```

Импорт и архив используют `renameSync`. После переноса опустевшая релизная
папка (`docs/backlog/1.12.0/`, `working/1.12.0/`) удаляется, чтобы не выглядеть
как второй экземпляр бэклога. Дедупликация импорта теперь смотрит и в
`docs/roadmap-finished.json`: завершённый тикет не будет заново
спланирован и не появится в `working/` рядом с копией в `finished/`.

Проверка: `test/nocowboy/backlog-import.test.ts`,
`test/nocowboy/archive.test.ts`.

## 3. Меню выбора при импорте

Кнопка импорта больше не отправляет «импортировать всё» молча. Если в
`docs/backlog/` есть и корневые файлы, и релизные папки, открывается
`DialogSelect`:

- **Всё** — корневые файлы и все релизные папки;
- **Только файлы из корня** — не трогать папки;
- **Папка `<версия>`** — импортировать один релиз.

Если importable-юнит ровно один, меню не показывается. Выбор сериализуется в
аргумент внутреннего RPC `workspace.import-backlog` (`all`, `files`,
`dir:<version>`); `Esc` отменяет запуск целиком. Список строится из
`file.list` через `useWorkspaceActions`, поэтому работает и на удалённом
сервере, а не только с локальной файловой системой.

Проверка: `test/nocowboy/workspace-actions.test.ts`,
`test/nocowboy/backlog-scope.test.ts`.
