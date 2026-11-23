# Background work must be visible in the TUI

## Контекст

2026-11-23: агент запустил `pnpm run check` через shell `&`. Процесс не появился ни в
sidebar, ни в списке `background_process` — пользователь узнал о нагрузке только по
тормозам машины и по OOM-киллу тестового прогона. Правило
`.nocowboy/rules/long-run-output.md` требует `background_process` для долгих прогонов, но
ничто не мешает обойти его через `&`, `nohup`, `setsid`, `disown`, `systemd-run`,
`Start-Process` или скрипт-обёртку.

Требование человека, дословно: «у нас не может ничего идти на фоне без того, чтобы это
отображалось в TUI! это надо закрепить!»

## Что делает

1. Bash-тул отказывает на фоновые паттерны: завершающий `&`/`&!`, `nohup`, `disown`,
   `setsid`, `systemd-run … --scope`, `Start-Process`. Отказ называет альтернативу —
   `background_process` — и печатает номер правила.
2. Отказ не ложно-срабатывает на `&` внутри кавычек, heredoc, regex или `&&`
   (`echo "a && b"`, `grep '&' file`, `sed 's/a&b/c/'`).
3. `background_process` остаётся единственным транспортом долгоживущего процесса и
   регистрирует его в sidebar (id, команда, статус) — это уже есть, тест это фиксирует.
4. Процесс, появившийся вне TUI (наследие прошлой сессии, внешний сервис, ручной запуск),
   показывается в том же sidebar-списке как `untracked` с pid, командой и kill-действием.
5. Отказ и предупреждение содержат подсказку-пример правильного вызова, чтобы агент не
   искал обход.

## Точки кода

- `packages/opencode/src/tool/bash.ts` — валидация команды перед исполнением
- `packages/opencode/src/nocowboy/background/` — реестр и sidebar-рендер
- `.nocowboy/rules/long-run-output.md` — явный запрет обходить учёт
- `packages/opencode/test/nocowboy/background-visibility.test.ts` — новый тест

## AC

- [ ] `bash` с `sleep 30 &`, `nohup cmd`, `setsid cmd`, `disown`, `Start-Process` даёт
      отказ, в тексте которого есть `background_process`.
- [ ] `&&`, `&` в кавычках/heredoc/regex отказом не считаются (5 негативных кейсов в тесте).
- [ ] Каждый процесс `background_process` виден в sidebar — тест на реестр.
- [ ] Процесс вне TUI отрисован как `untracked` с pid и kill-действием — тест на рендер.
- [ ] Отказ не блокирует прерывание уже запущенного процесса.
- [ ] `bun test packages/opencode/test/nocowboy/background-visibility.test.ts` зелёный;
      `bun run typecheck` чистый.

**Priority:** P1

**Version при импорте:** v1.28.0

## Проверка

```bash
bun test packages/opencode/test/nocowboy/background-visibility.test.ts
bun run typecheck
```

## Связь

Дополняет `long-run-output.md`: там — как запускать долгий прогон, здесь — запрет обходить
учёт. Не трогает `background_process` API (он уже корректен).
