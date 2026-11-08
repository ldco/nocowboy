# Harness batch touch map

> Релиз v1.26.5. Детерминированный precheck пересечений: два item'а, которые трогают одни файлы или one-hop соседей, не идут в параллель и не мержатся вслепую.

## Контекст

`depends_on` гарантирует объявленную независимость, но не файловую. Два item'а без зависимости могут:
- менять один файл;
- менять один тип/route/schema/i18n-ключ/permission;
- менять символ и его one-hop импортёра.

Per-item reviewer этого не видит, merge-gate проверяет mechanics + changed files, а LLM `audit-batch-review` появится только в 1.27.0. Дешёвый детерминированный precheck закрывает большую часть риска без LLM.

## Что делает

1. **На выборе батча:** для готовых item'ов собрать заявленную зону (файлы/подсистема из тикета, прошлый touch map); при пересечении взять один item, второй отложить или сериализовать.
2. **После воркеров:** вычислить фактические changed paths каждого item'а + one-hop graph-соседей. При пересечении:
   - не мержить эти item'ы в одном параллельном окне;
   - записать `interaction surface` для 1.27.0 batch-review;
   - при необходимости переоткрыть один item с пометкой.
3. **Причина всегда записана:** `no overlap`, `shared file`, `shared neighbor`, `declared dependency`.
4. **Никакого LLM:** только git diff, graph и объявленные поля.

## Точки кода

- `packages/opencode/src/nocowboy/session/autopilot.ts` — `batch()` / выбор item'ов
- `packages/opencode/src/nocowboy/roadmap/merge-queue.ts` — порядок и группировка
- `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — changed paths item'а
- graph-слой аудита (one-hop соседи)

## AC

- [ ] Два item'а с общим changed file не мержатся конкурентно; они сериализуются или разводятся по разным окнам, причина записана.
- [ ] Пересечение one-hop ловится так же, как прямое.
- [ ] Disjoint item'ы сохраняют полную ширину W.
- [ ] Touch map детерминирован: одинаковое дерево → одинаковый результат; LLM не участвует.
- [ ] Результат отдаётся в 1.27.0 `batch-review` как interaction surface (единый источник, без дублирования эвристик).
- [ ] Тесты: shared file, shared one-hop, disjoint, declared dependency.

**Priority:** P1

**Version при импорте:** v1.26.5

## Связь

- `harness-merge-queue-default.md` — очередь — второй рубеж.
- `docs/backlog/1.27.0/audit-batch-review.md` — семантический разбор той же зоны.
