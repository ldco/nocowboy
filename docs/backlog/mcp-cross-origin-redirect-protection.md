# MCP cross-origin redirect protection

Remote MCP-сервер, чей URL редиректит на другой origin (или отвечает 301/302/303 на POST),
должен отклоняться с внятной ошибкой, а не подключаться. Заимствовано из Kilo Code v7.8.18
(MCP SDK TS 1.32.1 — блок cross-origin redirects, HTTP/OAuth).

Зачем: безопасность — OAuth/HTTP-редиректы на чужой origin это классический вектор
перехвата токена. Актуально и для 152-ФЗ-позиции: не пускаем данные на непреднамеренный хост.

## Что делает
- Блокировать remote MCP, чей URL редиректит на другой origin (HTTP/OAuth redirect).
- При `301/302/303` на POST — не подключаться, показать ошибку с финальным URL и просьбой указать его явно.
- SSE-probe изолировать от чужих redirects (как в jetbrains-релизе Kilo).

## Точки кода
- `packages/opencode/src/mcp/` — клиенты MCP, подключение remote-серверов.
- `npm` — `@modelcontextprotocol/sdk` (обновить/проверить версию с redirect-блоком).

## AC
- Remote MCP с cross-origin redirect не подключается; ошибка называет финальный URL.
- Redirect на тот же origin — работает как раньше.
- Тест: mock-сервер с 302 на другой origin → отказ; 302 на тот же origin → ок.