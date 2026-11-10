# Shell pack (`shell`)

**ID:** `audit-shell-pack`
**Version:** `v1.27.0`

## Зачем

Merge gate отказался пропустить `packaging/publish.sh`: файл в audit scope, но
языка `shell` не было ни в одном паке, поэтому гейт вернул INCOMPLETE —
«no audit rule covers this file's language». Гейт, который не может прочитать
релизный скрипт, — это ровно та дыра, которую закрывает v1.27.0: скрипт,
публикующий артефакт, обязан быть проверяемым до публикации.

Пак намеренно маленький: пять правил, каждое защитимо как `confirmed` по тексту
файла. Ложное срабатывание на реальном релизном скрипте хуже, чем меньшее
правило, поэтому каждый матчер сначала маскирует кавычки и комментарии, и только
потом решает.

## Правила

| Правило | Что утверждает | Severity | Clean twin |
|---|---|---|---|
| `sh-rm-rf-unquoted-variable` | `rm -rf $VAR` — непустой `$VAR` режется по пробелам и глобится, пустой схлопывает аргумент | error | `rm -rf "$VAR"`, `rm -rf "${VAR:?set}"` |
| `sh-curl-pipe-shell` | `curl … \| bash` — исполняются байты, которые сервер вернул сейчас | critical | `curl … -o file` + `sha256sum -c` + `bash file` |
| `sh-chmod-777` | `chmod 777` / `chmod -R 0777` делает цель world-writable | warning | `chmod 755`, `chmod -R u+rwX,go+rX` |
| `sh-eval-downloaded` | `eval "$(curl …)"` исполняет скачанный текст как код | error | `APP_ENV="production"` + `printf` |
| `sh-publish-without-errexit` | publish/deploy-скрипт без `set -e` / `-o errexit` / `trap … ERR` | warning | тот же скрипт с `set -euo pipefail` |

Правило №5 не разбирает обработку ошибок построчно: оно утверждает ровно то, что
видит — в скрипте есть publish/push/apply и нет fail-fast директивы. Поэтому
severity `warning`, а не `error`.

## Почему нет ложных срабатываний

Матчеры читают текст построчно:

- `maskQuoted` заменяет содержимое `'…'` и `"…"` пробелами, сохраняя длину строки,
  поэтому `echo "curl … | bash"` и `printf "chmod 777"` — не находки, а
  `curl … "$URL" | bash` — находка (кавычки вокруг URL не отменяют пайп);
- комментарий (`#` в начале слова) отрезается до матчинга, поэтому
  `# rm -rf $OLD` — не находка;
- `rm` разбирается по токенам: нужны одновременно recursive и force
  (`-rf`, `-r -f`, `--recursive --force`), а переменная должна быть **вне**
  кавычек; `${VAR:-x}` и `${VAR:?msg}` — защищённые формы и не репортятся;
- `eval` ищется только как видимая команда, а скачивание — только в той же строке
  (`$(curl`/`$(wget` или backtick), поэтому `eval "$KNOWN_FIXED"` молчит;
- `chmod` и `curl | sh` матчатся по masked-строке, поэтому строковые литералы и
  echo-примеры не считаются выполнением.

Шелл не запускается и ничего не раскрывается: evidence — это строка, которую
прочитал бы шелл.

## Детекция и conformance

- Extensions: `bash`, `sh`, `zsh`; manifest: `.shellcheckrc`.
- Parser: `parse: true, definitions: false, calls: false, confidence: none` —
  tree-sitter маршрутизирует shell, но структурных definition/call edges для него
  нет; правило не притворяется, что они есть.
- Адаптер: `shell-rule-scanner` покрывает все три расширения.
- `scripts/audit-conformance.ts` проверяет каталог, детекцию, парсер, адаптер,
  правила, bad/good фикстуры и registry lint. Пак не регистрируется без этого:
  `5 language pack(s), 47 stack pack(s), 7 language adapter(s), … 623 registered rule(s)`.

## Precision и merge gate

Правила — blocking: в `precision/policy.ts` каждое объявлено с
`cleanCorpus: ["sh-pack-clean"]`, `fpBudget: 0`. Корпус
`audit/precision/corpus.json` содержит:

- `sh-pack-clean` — clean-близнец всех пяти правил (quoted rm, curl без пайпа,
  chmod 755, без eval, `set -euo pipefail` перед `bun publish`);
- `defect-sh-rm-rf-unquoted`, `defect-sh-curl-pipe-shell`, `defect-sh-chmod-777`,
  `defect-sh-eval-downloaded`, `defect-sh-publish-without-errexit`.

Каждый defect-кейс триггерит только своё правило — иначе чужое срабатывание
считается false и правило теряет blocking. `audit precision` показывает пять
shell-строк с `false: 0`, `posture: blocking`.

Merge gate теперь считает `.sh` examined: `examined()` спрашивает
`registry.hasLanguagePack("shell")`, а не «есть ли хоть одно правило на язык».
`packaging/publish.sh` чист: `set -euo pipefail` в первой строке, expansions
quoted, никаких `curl | bash`/`chmod 777`/`eval` и публикация идёт через
`npm publish` после проверок.

## Где shell НЕ измеряется

Quality gate (`quality-gate/coverage.ts`) — про домены, StackPack-корпуса и
профили. Языковой пак — это не домен и не StackPack: его измеряет precision
корпус (`audit precision`) и conformance, у которых для shell есть clean+defect
кейсы. Поэтому shell не добавлен в quality-gate scope — это была бы вторая,
менее строгая копия уже существующего измерения. Если правило когда-нибудь
понадобится в quality gate как scope, оно обязано прийти с clean+defect корпусом
или быть `unchecked`.

## Честные границы

- Нет taint-анализа: `eval "$VAR"`, где `VAR` пришёл из curl в другой строке, не
  ловится; ловится только скачивание в той же строке.
- `set -e` семантика не моделируется: правило №5 проверяет наличие директивы, а не
  то, что каждый шаг реально охраняется; скрипт с ручными `|| exit` без `set -e`
  получит warning.
- Многострочные команды с `\` не склеиваются: `rm -rf \\\n  $TARGET` не будет
  находкой. Осознанно: склейка усложняет матчер и повышает FP.
- Inline `run:` блоки в YAML (GitHub Actions) остаются за devops-доменом, а не за
  shell-паком.
- Правил пять. `dash`, `ksh` без соответствующего расширения и `sh`-файлы без
  расширения (например `./configure`) по-прежнему вне scope — это
  `unsupported-language` coverage, а не «clean».

## Тесты

- `test/nocowboy/audit/languages/shell.test.ts` — детекция по трём расширениям и
  `.shellcheckrc`; каждое правило падает на bad-фикстуре и молчит на clean;
  defect-фикстура триггерит только своё правило; комментарии/echo/quoted
  аргументы молчат; guarded expansions (`${VAR:?}`, `${VAR:-}`) молчат;
  evidence-инвариант; `packaging/publish.sh` и остальные 9 shell-скриптов
  репозитория чисты; precision-корпус даёт 5 blocking-строк с `false: 0`.
- `test/nocowboy/audit/languages/language-packs.test.ts`,
  `conformance.test.ts` — обновлены под пятый пак (shell) и бюджет 1–4k токенов.
- `test/nocowboy/audit/precision/corpus.test.ts` — 27 defect-кейсов, включая 5
  shell.

## Файлы

- `packages/opencode/src/nocowboy/audit/languages/shell/{rules,pack}.ts`
- `packages/opencode/src/nocowboy/audit/languages/{catalog,registry}.ts`
- `packages/opencode/src/nocowboy/audit/precision/{corpus.json,policy.ts}`
- `packages/opencode/test/nocowboy/audit/languages/shell.test.ts`
- `docs/features/audit-language-packs.md` — пак в общем списке
