# Изменённые файлы — в отдельный таб Changed

Сейчас список изменённых файлов (`feature-plugins/sidebar/files.tsx`, order 500) — одна
из шести секций Info-таба, из-за чего Info переполнен. Вынести полный список диффа
в отдельный таб, в Info оставить компактную строку-сводку.

## Что делает
- Новый таб `changed` в `SidebarTab` (сейчас `"info" | "history" | "commands" | "settings"`).
- Таб `changed` = полный список изменённых файлов с +add/-del, скролл, по файлу — открытие диффа.
- В Info секции `files.tsx` заменить на компактную строку: «N файлов изменено (+X/-Y)».
- Коллапс (>2) убрать из Info полностью — компактная строка не занимает места.

## Точки кода
- `packages/opencode/src/cli/cmd/tui/routes/session/sidebar.tsx` — `SidebarTab`, TabBar, рендер табов.
- `packages/opencode/src/cli/cmd/tui/feature-plugins/sidebar/files.tsx` — источник списка (`session.diff`).
- `packages/opencode/src/cli/cmd/tui/routes/session/dialog-timeline.tsx` — образец полноценного дифф-списка.

## AC
- Полный список изменённых файлов виден в табе `changed`, не в Info.
- В Info — однострочная сводка «N файлов (+X/-Y)», без разворачивания длинного списка.
- По клику на файл в `changed` открывается дифф (или хотя бы переход к существующему дифф-просмотру).