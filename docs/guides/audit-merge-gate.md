# Audit merge gate — аудит как обязательный шаг слияния

Аудит полезен только тогда, когда без него нельзя влить код. Этот гайд — про
гейт: что он проверяет, где запускается, что делать, если он упал.

## Контракт

Гейт — это `audit diff` по изменённым файлам и их одношаговой зоне графа
(`incremental.ts`), сверенный с baseline. Коды выхода фиксированы:

| Код | Значение | Что делать |
| --- | --- | --- |
| `0` | clean — все изменённые файлы проверены, новых подтверждённых находок нет | ничего |
| `1` | findings — новая подтверждённая находка | исправить или осознанно принять в baseline |
| `2` | incomplete — изменённый файл не удалось проверить (нет правила/пака, неполный прогон) | добавить правило/пак или сузить изменение |

`2` — не ошибка детектора, а честное «я не посмотрел на этот код». Молчаливый
«clean» по непроверенному коду — ровно та ложная уверенность, ради устранения
которой гейт и существует.

### Fast path: коммит без audit-scope файлов

Скан (детект языков, построение графа, precision по чистому корпусу) стоит
десятки секунд. Поэтому гейт выходит **до** него, если ни один изменённый файл
не входит в audit scope (`isAuditScopePath`): docs, данные, конфиги, `.yml`,
`package.json`. Такой прогон печатает
`PASS — no changed file is in audit scope — N file(s) changed, none auditable` и
занимает ~0.3 с, `audited = 0`. Именно это делает pre-commit дешёвым для
docs-only коммитов; коммит с исходником платит за один diff-прогон (~25 с).

## Где он запускается

| Место | Что запускает | Когда |
| --- | --- | --- |
| CI (`.github/workflows/audit-merge-gate.yml`) | `bun scripts/audit-ci.ts --base="origin/<base>"` на PR | каждый PR |
| CI (тот же workflow) | `--base=<before>` для push-диапазона и `--full` на trunk | каждый push в master |
| `.husky/pre-commit` | `bun scripts/audit-ci.ts --staged` | каждый коммит (docs-only выходит сразу) |
| `worktree finish` (`roadmap/task-worktree.ts`) | тот же гейт по файлам слияния, до rebase/merge | каждое слияние стадии |
| audit #2 (`roadmap/audit.ts`) | `bun run scripts/audit-ci.ts --full` | каждое завершение прогона roadmap |

Все пять путей — один и тот же модуль `nocowboy/audit/merge-gate.ts`. CI-скрипт
`scripts/audit-ci.ts` — его CLI-лицо; `worktree finish` вызывает его, если
репозиторий его содержит, иначе запускает модуль в процессе.

## Локальный запуск

```bash
bun scripts/audit-ci.ts                         # рабочее дерево vs HEAD
bun scripts/audit-ci.ts --base=origin/master    # как PR
bun scripts/audit-ci.ts --staged                # то, что попадёт в коммит
bun scripts/audit-ci.ts --changed=a.ts,b.py     # явный список
bun scripts/audit-ci.ts --full                  # полный прогон (release / audit #2)
echo $?
```

Вывод при провале уже action-able: `file:line`, правило, severity, `repro` и id
находки.

## Упал с кодом 1 (новая находка)

1. Прочитать блок `blocking findings:`. `repro:` — как воспроизвести.
2. Исправить код. Гейт перезапускается на тех же файлах и должен дать `0`.
3. Если находка — осознанный технический долг: принять её явно, а не правкой
   baseline руками:

   ```bash
   bun run --cwd packages/opencode --conditions=browser src/index.ts audit full \
     --update-baseline --reason "почему это допустимо" \
     --owner @team --expires 2026-12-31
   ```

   Принятие — обычное изменение в ревью: baseline и
   `scripts/audit-baseline-notes.json` видны в диффе. Сокращение baseline —
   только `audit baseline --prune` в транке.

Гейт слияния всегда сверяется с baseline **транка**, а не ветки: иначе ветка
могла бы принять свой же дефект и пройти. Единственное исключение — merge,
который сам вводит baseline: в транке его ещё нет, поэтому берётся файл ветки, а
audit #2 после слияния перепроверяет уже транк.

## Упал с кодом 2 (incomplete)

```
changed files that were not examined:
  packaging/.../main.rs
    reason: no audit rule covers this file's language
```

- изменить файл языка, для которого нет правил (например `.rs`) — добавить пак
  (`audit/languages/`) или правило; либо
- сузить изменение так, чтобы оно не трогало непроверяемый файл. Гейт не
  пропустит «clean» по коду, который не смотрел.

Полный прогон `audit full` код `2` не отдаёт за отсутствие правил: там такие
языки — раздел coverage («languages without rules»), а не провал.

## Провал внутри `worktree finish`

```
audit diff gate failed (exit 1): the merge would land a new confirmed finding or an unaudited change.
...
The merge was not performed; the worktree and branch were kept.
```

Слияние не выполнено, ветка и worktree целы, метаданный коммит стадии откатан.
Исправить находку в worktree и повторить `finish`. Если в репозитории нет ни
`scripts/audit-ci.ts`, ни `scripts/audit-workflow-baseline.json`, гейт не
применяется: репозиторий просто не принял аудит.

## Почему diff-прогон не пишет «fixed: 1807»

Diff видит только изменённые файлы и их зону. Baseline-записи, которых в этой
зоне нет, попадают в `outOfScope`, а не в `fixed`: частичный прогон не может
доказать, что остальное починили. Иначе каждый PR предлагал бы «опустить
baseline» на тысячи записей.

## Траблшутинг

| Симптом | Причина | Решение |
| --- | --- | --- |
| `INCOMPLETE` на PR с одним `.rs`/`.go` файлом | для языка нет правил | добавить пак/правило или не трогать файл |
| baseline-запись «новая» после слияния | baseline ветки старее транка | гейт берёт baseline транка; перезапустить после rebase |
| pre-commit висит десятки секунд | в коммите есть audit-scope код | это цена гейта: один diff-прогон (~25 с). Если в коммите только docs/data/config, гейт выходит за ~0.3 с, не запуская скан |
| `audit-ci.ts: command not found` | запуск не из корня репозитория | запускать из корня или передать `--root` |
