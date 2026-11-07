# Audit domain design styles

> Релиз v1.27.0. Дизайн-система, стили и визуальные регрессии — полный домен.

## Контекст

CSS/HTML исключены из аудита. Нет проверок дизайн-токенов, хардкод-цветов/отступов, типографики,
вариантов компонентов, адаптивных брейкпоинтов, тёмной темы, визуальных регрессий, CSS-архитектуры.

## Что проверяем

- **Токены:** colors, spacing, radii, shadows, typography; hardcoded values; дубли; неиспользуемые токены.
- **Типографика:** шкала, line-height, читаемость, переносы, длинные строки.
- **Цвет и темы:** контраст, dark mode, semantic colors, disabled/hover/active/focus.
- **Компоненты:** варианты, размеры, состояния, консистентность между экранами.
- **Layout:** сетка, брейкпоинты, адаптивность, overflow, z-index, stacking contexts.
- **CSS-архитектура:** specificity, `!important`, дубли, dead CSS, unused selectors, cascade layers.
- **Визуальные регрессии:** скриншоты ключевых экранов, diff, шрифты, изображения.
- **Производительность CSS/шрифтов:** размер, критические стили, font-display, subsetting.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/design/*`
- CSS-парсер, скриншоты
- отчёт: design-секция

## AC

- Token drift, hardcoded values, dead CSS, `!important`, z-index ловятся.
- Visual diff фиксирует изменение; dark mode и брейкпоинты проверяются.
- Clean-корпус без FP; отчёт содержит design-секцию.
- Тесты на токены/визуальный diff/CSS-архитектуру.

**Priority:** P1

**Version при импорте:** v1.27.0
