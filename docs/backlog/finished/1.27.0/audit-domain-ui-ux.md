# Audit domain ui ux

> Релиз v1.27.0. UI/UX и доступность — полный домен, а не «alt у картинок».

## Контекст

Аудит не покрывает UI/UX: нет рендера, скриншотов, a11y-замеров, клавиатурной навигации, контраста,
адаптивности, текстов интерфейса, i18n/RTL. Это требует запуска приложения/компонентов.

## Что проверяем

- **Доступность (WCAG 2.2):** semantic HTML, alt, labels, aria, roles, контраст, фокус, порядок табуляции,
  screen reader, reduced motion, zoom 200%, touch targets, error identification.
- **Клавиатура:** всё доступно с клавиатуры, focus trap, escape, возврат фокуса, skip links.
- **Состояния:** loading/empty/error/partial, skeleton, retry, offline, permission denied.
- **Формы:** labels, validation, ошибки у поля, autocomplete, ввод с клавиатуры, сохранение.
- **Опасные действия:** подтверждение, undo, destructive styling, защита от случайного удаления.
- **Адаптивность:** mobile/tablet/desktop, touch, safe areas, orientation.
- **i18n/RTL:** строки, плюрализация, даты/числа, RTL-зеркалирование, длинные переводы.
- **Копирайтинг:** понятность, тон, ошибки, пустые состояния, микрокопи.
- **Визуальная иерархия:** читаемость, плотность, консистентность взаимодействий.

## Как проверяем

- Детерминированно: axe-правила, контраст, touch targets, semantic HTML, i18n-ключи.
- Semantic: UX-потоки, состояния, копирайт, опасные действия — с контекстом и скриншотами.
- Ручное: экспертная UX-оценка, screen reader — attestation со witness.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/ui/*`
- browser tooling, fixtures
- отчёт: ui/ux-секция со скриншотами

## AC

- Ловятся a11y-нарушения (alt/aria/labels/контраст/фокус/клавиатура).
- Скриншоты loading/empty/error приложены; touch targets и zoom проверяются.
- i18n/RTL и опасные действия покрыты кейсами.
- Clean-корпус без FP; отчёт содержит ui/ux-секцию.

**Priority:** P1

**Version при импорте:** v1.27.0
