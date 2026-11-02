# MCP cross-origin redirect protection

Remote MCP-сервер, чей URL редиректит на **другой origin**, больше не подключается
молча. Подключение отклоняется ошибкой, которая называет финальный URL и просит
указать его в конфиге явно. Причина: HTTP/OAuth-редирект на чужой хост — классический
вектор перехвата токена. `fetch` по умолчанию следует редиректам, а на `301/302/303`
в ответ на POST ещё и молча меняет метод на GET — `Authorization` или OAuth-payload
могли уйти на хост, который пользователь не настраивал.

## Правило same-origin

Точное правило живёт в `isSameMcpOrigin` (`packages/opencode/src/mcp/redirect-guard.ts`):

1. **Hostname совпадает точно** (без учёта регистра). Поддомен — другой origin,
   послабления «same site» нет.
2. **Схема совпадает**, либо это апгрейд `http -> https`. Даунгрейд `https -> http`
   запрещён всегда.
3. **Эффективные порты совпадают.** Порты по умолчанию нормализуются: `:80` для
   http и `:443` для https. Для апгрейда разрешена пара по умолчанию
   (`http://host` -> `https://host`, 80 -> 443), а также явно одинаковый
   нестандартный порт (`http://host:8443` -> `https://host:8443`).

Следствия:

| Редирект | Результат |
|---|---|
| `https://mcp.example.com/a` -> `https://mcp.example.com/b` | разрешён (смена пути) |
| `http://mcp.example.com/a` -> `https://mcp.example.com/b` | разрешён (апгрейд + путь) |
| `http://host:8443/a` -> `https://host:8443/b` | разрешён (тот же явный порт) |
| `https://host/a` -> `http://host/a` | **отклонён** (даунгрейд) |
| `https://host:443/a` -> `https://host:8443/a` | **отклонён** (порт) |
| `https://mcp.example.com` -> `https://evil.example.com` | **отклонён** (host) |
| `https://mcp.example.com` -> `https://sub.mcp.example.com` | **отклонён** (host) |

## POST 301/302/303

`301/302/303` в ответ на POST **не** отдаются `fetch` — он бы превратил запрос в GET
и потерял тело. Guard обрабатывает редирект сам и **переиздаёт POST** с тем же
методом, телом и заголовками. Если тело невоспроизводимо (stream), подключение
отклоняется с ошибкой, а не отправляется урезанным.

Кросс-оригин `301/302/303/307/308` всегда отклоняется до отправки запроса на
целевой URL.

## Текст ошибки

Кросс-оригин редирект:

```
MCP server connection refused: <from> redirected to <to>, which is a different origin.
Cross-origin redirects are not followed because they can leak credentials or OAuth tokens.
Update the MCP server URL in your config to <to> explicitly if that host is intended.
```

Невоспроизводимое тело при POST-редиректе:

```
MCP server connection refused: <from> responded <status> to a POST and redirected to <to>,
but the request body cannot be replayed safely.
Update the MCP server URL in your config to <to> explicitly if that host is intended.
```

Ошибка — `McpRedirectError` с полями `reason` (`cross-origin` |
`method-not-replayable` | `too-many-redirects`), `from`, `to`, `status`.
`status` показывает `failed` с текстом ошибки, содержащим финальный URL.

## Где это подключено

- `packages/opencode/src/mcp/redirect-guard.ts` — `isSameMcpOrigin`,
  `McpRedirectError`, `createMcpRedirectFetch`.
- `packages/opencode/src/mcp/index.ts` — guard передаётся как `fetch` в
  `StreamableHTTPClientTransport` в обоих remote-путях: обычное подключение
  (`connectRemote`) и OAuth (`startAuth`). Через тот же `fetch` идут OAuth
  metadata/token-запросы.

## SSE probe

SDK открывает опциональный SSE-поток GET-запросом (сразу после
`notifications/initialized`). Он использует тот же guard: кросс-оригин редирект
пробы **не выполняется**, чужой origin не получает ни одного запроса, а ошибка
уходит в `onerror` транспорта. Основное POST-подключение при этом не рвётся, если
сам POST был same-origin — так же, как раньше вёл себя недоступный SSE endpoint.

## Тесты

`packages/opencode/test/mcp/redirect-guard.test.ts`:

- таблица `isSameMcpOrigin` — 11 кейсов, включая апгрейд, даунгрейд, порт и поддомен;
- прямой guard-тест: `302` на чужой origin -> `McpRedirectError`, чужой сервер
  получил 0 запросов, сообщение содержит финальный URL;
- прямой guard-тест: same-origin `302` -> POST переиздан с исходными телом и
  `Authorization`;
- реальный SDK-транспорт (в отдельном процессе, потому что соседние MCP-тесты
  ставят process-wide `mock.module`): mock-сервер с `302` на другой origin ->
  подключение отклонено, ошибка называет финальный URL; mock-сервер с
  `301/302/303` на тот же origin -> подключение успешно, все POST остались POST;
  SSE-probe с кросс-оригин `302` -> проба отклонена, чужой origin не получил запрос.

Все серверы — локальные `Bun.serve` на `127.0.0.1:0`, внешняя сеть не используется.

## Проверка

```
cd packages/opencode
bun test test/mcp/redirect-guard.test.ts
bun test test/mcp
bun run typecheck
```
