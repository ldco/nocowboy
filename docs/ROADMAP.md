# NoCowboy — Roadmap

> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).
> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.
> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.
> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.

<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->

## v1.26.0

- 🔵 Audit context engine
  > > Релиз v1.26.0. Цель: дать семантическому агенту реальный контекст кода, а не только метаданные графа.
  >
  > ## Контекст
  >
  > Сейчас `semantic/prompt.ts` прямо запрещает исходный код: модель видит только символы/рёбра/находки.
  > По такому входу нельзя найти логические баги — можно только догадываться. Это главный разрыв с Codex-ревью.
  >
  > ## Что делает
  >
  > - Собирает ограниченный контекст на подсистему: исходные сниппеты изменённой зоны, call chains, diff, релевантные тесты, типы, docs, конфиг.
  > - Framework-aware: границы server/client, route conventions, data-fetching паттерны, server-only модули, env/private-public — из StackPack, а не догадками.
  > - Бюджет токенов/байт на подсистему; детерминированный отбор (сначала изменённое, затем один hop, затем определения).
  > - Редакция секретов; никаких бинарников/deps/build output.
  > - Возвращает структуру, пригодную для промпта, и её хэш для кэша/воспроизводимости.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/semantic/slice.ts`, `prompt.ts`
  > - `packages/opencode/src/nocowboy/knowledge-graph/*`
  > - новый `packages/opencode/src/nocowboy/audit/context/*`
  > - тесты `test/nocowboy/audit/semantic/`
  >
  > ## AC
  >
  > - Для изменённой зоны контекст содержит реальные строки кода и call chain, не только символы.
  > - Бюджет соблюдается; усечение явное (truncated), не молчаливое.
  > - Секреты вырезаны; тест на это.
  > - Промпт не содержит содержимого файлов вне зоны; тест на границы.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-context-engine.md
  `verify:file docs/features/audit-context-engine.md`
  `verify:test packages/opencode/test/nocowboy/audit/context/context.test.ts`
- 🔵 Audit deps vulns
  > > Релиз v1.26.0. Зависимости — это supply chain, а не только «есть ли CVE».
  >
  > ## Контекст
  >
  > Аудита зависимостей нет. Нужны CVE, лицензии, SBOM, provenance/подписи, typosquatting, целостность lockfile,
  > транзитивные, неиспользуемые, peer, runtime vs dev, base images, pinned CI actions.
  >
  > ## Что делает
  >
  > - Парсит lockfile/manifest: npm/bun, pip/uv, go.mod, Cargo, composer, gem, NuGet, Maven/Gradle.
  > - Сверяет с advisory-снимком (offline) и опционально онлайн-базой; CVE/severity.
  > - Лицензии (запрещённые/несовместимые), outdated, unused, дубликаты, peer-конфликты.
  > - Supply chain: целостность lockfile, typosquatting, неподписанные/непроверенные источники, unpinned base images/actions.
  > - SBOM (CycloneDX/SPDX) как артефакт; baseline и отчёт.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/deps/*`
  > - парсеры lockfile, advisory snapshot, CLI, registry, baseline
  > - тесты с фикстурными lockfile
  >
  > ## AC
  >
  > - Известная уязвимая версия находится; чистый lockfile — без находок.
  > - Offline работает; онлайн опционален.
  > - Лицензии/SBOM/typosquatting/pinned actions проверяются.
  > - Отчёт: deps-секция с CVE/severity/evidence; тесты на offline и clean.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-deps-vulns.md
  `verify:file docs/features/audit-deps-vulns.md`
  `verify:test packages/opencode/test/nocowboy/audit/deps/offline-clean.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/deps/parsers.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/deps/checks.test.ts`
  `verify:test packages/opencode/test/nocowboy/audit/deps/report-baseline.test.ts`
- ⬜ Audit domain api db
  > > Релиз v1.26.0. API и БД — не только «роут без схемы»: это весь контракт и весь слой данных.
  >
  > ## Контекст
  >
  > Contract-правила частично покрывают routes/tools/schemas. Нет REST/gRPC/GraphQL/tRPC/WebSocket/webhooks,
  > версионирования, ошибок, пагинации, идемпотентности. Нет БД: миграции, индексы, N+1, транзакции, изоляция,
  > schema drift, backup/restore, retention. Нет ORM-специфики (Prisma/Drizzle/SQLAlchemy/GORM/ActiveRecord/EF).
  >
  > ## Что проверяем
  >
  > - **API-стили:** REST (статусы, ошибки, пагинация, фильтры, idempotency), gRPC (timeouts, retries, deadlines),
  >   GraphQL (depth, introspection, N+1, auth per field), tRPC, WebSocket (auth, backpressure), webhooks (signature, replay).
  > - **Контракт:** OpenAPI/схемы, backward compatibility, версионирование, content-type, CORS, лимиты, mass assignment.
  > - **БД:** деструктивные миграции, отсутствующие индексы, N+1, границы транзакций, уровень изоляции, schema drift,
  >   опасные запросы, raw SQL, connection pool, retention, backup/restore, soft delete.
  > - **ORM:** Prisma/Drizzle/SQLAlchemy/GORM/ActiveRecord/EF — N+1, eager/lazy, транзакции, миграции, raw escape hatches.
  > - **Совместимость:** breaking change в схеме/API, миграция без rollback, дрейф между кодом и БД.
  >
  > ## Как проверяем
  >
  > - Детерминированно: схема/миграции/индексы/контракты/пагинация/лимиты.
  > - Semantic: N+1 в реальных путях, границы транзакций, race, data flow, auth per field.
  > - Вручную: backup/restore drill, миграционный план — attestation.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/contract/*`
  > - новый `packages/opencode/src/nocowboy/audit/rules/database.ts`
  > - парсеры SQL/OpenAPI/ORM, тесты и фикстуры
  >
  > ## AC
  >
  > - Для каждого API-стиля и каждой поддерживаемой БД есть defect/clean кейсы.
  > - Ловятся: destructive migration, missing index, N+1, schema drift, breaking API change, отсутствие auth на поле/роуте.
  > - Blocking только при FP=0; отчёт с секциями api/db и evidence.
  > - Тесты на каждый класс; неподдержанная БД/стиль — unchecked.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-domain-api-db.md
  `verify:file docs/features/audit-domain-api-db.md`
  `verify:test packages/opencode/test/nocowboy/audit/api-db/api-db.test.ts`
- ⬜ Audit domain code quality
  > > Релиз v1.26.0. «Code best practices» — это домен, а не один линтер и не только god files.
  >
  > ## Контекст
  >
  > Сейчас есть typecheck, quality ratchet, dead code, duplication, god files (1.25). Нет системного code-quality:
  > архитектура, связность/связанность, обработка ошибок, конкурентность, утечки ресурсов, тесты, документация,
  > границы модулей, магические числа, API-дизайн. Язык/фреймворк добавляет свои best practices (см. stack packs).
  >
  > ## Что проверяем
  >
  > - **Структура:** god files/functions, сложность, дублирование, слои, направление зависимостей, связность/связанность, границы модулей.
  > - **Надёжность:** обработка ошибок, пустые catch, глотание исключений, ретраи, таймауты, конкурентность, гонки, утечки ресурсов/подписок/таймеров, graceful shutdown.
  > - **Типы и контракты:** strict, any/unknown, exhaustive switch, discriminated unions, nullable, API-дизайн.
  > - **Тесты:** покрытие критичных путей, негативные кейсы, flaky, тесты против сломанного кода, mutation survival (RENAR).
  > - **Документация:** README, ADR, публичные API, устаревшие комментарии.
  > - **Чистота:** мёртвый код, неиспользуемые зависимости, магические числа, конфиг, naming, форматирование.
  > - **Языковые best practices:** per-language (TS/Python/Go/Rust/Java/Kotlin/PHP/Ruby/C#) — в stack packs.
  >
  > ## Как проверяем
  >
  > - Детерминированно: размер/сложность/дублирование/линт/типы/мёртвый код/утечки по AST.
  > - Semantic: архитектурные смелы, error paths, конкурентность, качество тестов, границы.
  > - Вручную: архитектурный sign-off, ADR review — attestation.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/*` (structure/quality)
  > - `packages/opencode/src/nocowboy/audit/semantic/*`
  > - `packages/opencode/src/nocowboy/audit/precision/*` (corpus)
  > - `scripts/quality-ratchet.ts`
  >
  > ## AC
  >
  > - Каждая категория имеет проверку (детерминированную или semantic) и corpus-кейс.
  > - God files/functions, дублирование, пустые catch, утечки, flaky-тесты ловятся.
  > - Blocking только при FP=0; отчёт с code-quality-секцией.
  > - Тесты на категории; неподдержанный язык — unchecked.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-domain-code-quality.md
  `verify:file docs/features/audit-domain-code-quality.md`
  `verify:test packages/opencode/test/nocowboy/audit/code-quality/code-quality.test.ts`
- ⬜ Audit domain devops
  > > Релиз v1.26.0. DevOps — проектно-зависимый домен: не предполагаем стек, а детектируем инструменты.
  >
  > ## Контекст
  >
  > Dockerfile/CI — это только начало. В проекте могут быть nginx, traefik, Caddy, Envoy, HAProxy, Kubernetes/Helm,
  > Terraform/Ansible, systemd, Postgres/MySQL/Redis/Mongo, Kafka/RabbitMQ, Prometheus/Grafana/Loki, Vault, S3/MinIO,
  > Cloudflare и другое. Проверять «вообще DevOps» одним списком нельзя — нужен **реестр адаптеров**.
  >
  > ## Что делает
  >
  > - Детектирует инструменты по манифестам/файлам/конфигам.
  > - Для каждого найденного — адаптер с правилами и conformance-fixture:
  >   - **Контейнеры:** Dockerfile, compose, .dockerignore (root, latest, secrets, caps, healthcheck, multi-stage).
  >   - **Kubernetes/Helm/Kustomize:** securityContext, PodSecurity, resources, probes, network policies, secrets, RBAC, pull policy.
  >   - **Edge/proxy:** nginx, traefik, Caddy, Envoy, HAProxy — TLS, headers, rate limit, timeouts, upstreams, exposed admin, `client_max_body_size`, auth.
  >   - **IaC:** Terraform/Pulumi/Ansible/CloudFormation — state encryption, public resources, IAM, drift.
  >   - **CI/CD:** GitHub Actions, GitLab CI, Jenkins, Drone, Woodpecker — pinned actions, permissions, secrets, cache, artifacts, required checks.
  >   - **Runtime:** systemd/supervisor/cron — user, restart, limits.
  >   - **Данные:** Postgres/MySQL/Redis/Mongo/Kafka/RabbitMQ — auth, TLS, persistence, backups, exposure.
  >   - **Наблюдаемость:** Prometheus/Grafana/Loki/OTel — retention, PII, alerting.
  >   - **Секреты:** Vault/SOPS/SealedSecrets — rotation, access.
  >   - **Cloud/edge:** Cloudflare, S3/MinIO, CDN — public access, TLS, WAF.
  > - Инструмент без адаптера — **unchecked**, не clean.
  > - Детерминированные конфиг-правила + semantic-ревью топологии (SPOF, открытый admin, нет бэкапов, нет TLS между сервисами).
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/rules/devops.ts`
  > - реестр адаптеров `audit/infra/*` (по образцу language packs/conformance)
  > - `capability.ts` (scope), тесты и фикстуры good/bad на каждый адаптер
  >
  > ## AC
  >
  > - Минимум nginx, traefik, Docker, Kubernetes, CI покрыты адаптерами и фикстурами.
  > - Инструмент без адаптера явно unchecked; молчаливого clean нет.
  > - Evidence: `file:line`, `nginx -t` / `docker build` / `terraform validate` / конфиг-проверка.
  > - Отчёт: devops-секция по инструментам.
  > - Тест на детекцию, на clean-кейс и на unchecked.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-domain-devops.md
- ⬜ Audit domain legal fz152
  > > Релиз v1.26.0. Для российской системы соответствие 152-ФЗ — обязательный домен, а не «юридическая заметка».
  > > Аудит проверяет код/конфиг/доки и сигнализирует; он **не заменяет юриста и DPO**.
  >
  > ## Контекст
  >
  > Продукт российский, работает с персональными данными. Сейчас нет ни одного правила на 152-ФЗ: согласия,
  > локализация, права субъекта, уведомление РКН, поручения обработки, retention, PII в логах, кросс-бордер.
  > Это критично: нарушение — не баг, а риск штрафов/блокировки.
  >
  > ## Что проверяем (чеклист 152-ФЗ)
  >
  > - **Правовые основания и согласие (ст. 6, 9):** политика, согласие не pre-checked, гранулярность, отзыв, дети, специальные категории, биометрия.
  > - **Принципы и минимизация (ст. 5):** только необходимые данные, заявленная цель, сроки.
  > - **Локализация (ст. 18.1):** ПДн граждан РФ хранятся в РФ; БД/регион/облако/бэкапы; кросс-бордер (ст. 12) и уведомление.
  > - **Права субъекта:** доступ, уточнение, удаление, сроки ответа, верификация личности.
  > - **Меры защиты (ст. 19):** шифрование, доступ, аудит-логи, бэкапы, инциденты, уничтожение.
  > - **Организационное:** ответственный за обработку, уведомление РКН (ст. 22), реестр обработки, поручения обработки (ст. 6 ч.3), политики, обучение.
  > - **Прозрачность:** доступная политика, cookie/trackers, список обработчиков, контакты.
  > - **Инциденты:** детект, уведомление РКН в сроки, расследование, логи.
  > - **Маркетинг:** согласие на рекламу, opt-out, 38-ФЗ о рекламе.
  > - **Cookies/trackers:** согласие, категории, третьи стороны (кросс-бордер!), локализация.
  > - **Договоры:** DPA/поручения с вендорами, кросс-бордер.
  > - **Хранение/уничтожение:** сроки, акты, удаление из бэкапов.
  > - **Доступ:** least privilege, MFA админов, логи.
  > - **Спецкатегории/дети:** отдельное согласие, строгое хранение, родительское согласие.
  > - **Данные сотрудников:** отдельный контур.
  >
  > ## Как проверяем
  >
  > - **Детерминированно:** наличие политики/consent UI/cookie banner, export/delete endpoints, retention jobs, PII в логах, трекеры, регион БД, TLS, access control, audit logs, контакт DPO.
  > - **Semantic:** карта потоков ПДн, цель/минимизация, согласие, кросс-бордер, третьи стороны, retention, удаление из бэкапов, PII в аналитике.
  > - **Вручную (attestation):** уведомление РКН, приказ о DPO, реестр обработки, DPA/поручения, политики, пентест, план инцидентов, акты уничтожения — witness/дата.
  > - **Disclaimer:** это compliance-чеклист, не юридическое заключение; организационные факты без attestation = unchecked.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/legal/*`
  > - правила по коду/конфигу/докам + semantic-ревью потоков данных
  > - корпус `test/nocowboy/audit/precision/legal/` (clean/defect: pre-checked consent, нет delete, PII в логах, кросс-бордер трекер, нет retention)
  >
  > ## AC
  >
  > - Каждая категория чеклиста имеет проверку или явный manual attestation.
  > - Defect-кейсы ловятся (pre-checked consent, нет удаления, PII в логах, трекер за границу); clean-кейсы без FP.
  > - Находки ссылаются на статью 152-ФЗ и содержат evidence/file:line.
  > - Отчёт: legal-секция с разделением «код/конфиг» и «требует юриста/DPO».
  > - Организационные пункты без attestation — unchecked, не clean.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-domain-legal-fz152.md
- ⬜ Audit domain rise architecture
  > > Релиз v1.26.0. RISE + KISS — архитектурный контракт, применимый к ЛЮБОМУ ПО: вебу, CLI/TUI, MCP-сервису,
  > > библиотеке, десктопу, мобильному, данным/ML. PM4 — один из профилей, а не определение RISE.
  >
  > ## Контекст
  >
  > RISE родился в PuppetMaster4 (веб): S-столп там сформулирован через CSRF, cookies, CSP/HSTS, rate limit, egress ledger,
  > 152-ФЗ. Для веба это правильно, но как **универсальный** контракт харнесса это слишком узко: NoCowboy — это CLI/TUI
  > и MCP-сервис, а не сайт. Нужно переписать RISE в терминах свойств, а конкретику вынести в **профили артефакта**.
  >
  > ## Универсальные определения (tool-agnostic)
  >
  > - **R — Reliable:** детерминированность, fail-closed, восстановимость, идемпотентность, атомарность записей,
  >   отсутствие потери данных, наблюдаемость, ограниченные ресурсы, корректный shutdown/resume.
  > - **I — Intuitive / Lazy DX:** предсказуемость, обнаруживаемость, композируемость, низкое трение; один owner,
  >   config-as-data, канонические примитивы, ясные ошибки, документация, воспроизводимость.
  > - **S — Secure:** границы доверия, least privilege, secure-by-default, управление секретами, валидация входа
  >   на границах, кодирование выхода, authn/authz там, где применимо, защита данных, supply chain, аудит-логи,
  >   threat model. Web-специфика — не определение, а профиль.
  > - **E — Efficient:** измеряемые бюджеты, отсутствие лишней работы, эффективное использование CPU/памяти/сети/диска,
  >   производительность как гейт, без overengineering.
  > - **KISS:** native platform first, минимум зависимостей, никаких изобретённых абстракций; сущность допустима ⟺
  >   кормит RISE; DEFER ≠ excess.
  > - **Zero-BC:** удалять, а не мостить; никаких alias/bridge/legacy-путей.
  > - **SOLID честно:** SRP/ISP/DIP — да; OCP — сознательно нет (zero-BC); LSP — через контракты.
  >
  > ## Профили (инстанцирование RISE)
  >
  > - **Web** (PM4/SvelteKit/Next/Nuxt/Phoenix): CSRF, cookies, CSP/HSTS, CORS, XSS, rate limit, egress ledger, 152-ФЗ.
  > - **CLI/TUI** (NoCowboy): terminal escape injection, untrusted output, секреты в argv/logs/history, права конфигов,
  >   sandbox плагинов, сигналы, дочерние процессы, подпись обновлений.
  > - **Service/MCP** (NUTAUSIK): transport auth, schema инструментов, per-tool permissions, rate limit, sandbox,
  >   лимиты ресурсов, egress, prompt/tool injection, audit logs.
  > - **Library/SDK** (plugin/sdk): API surface, semver, направление зависимостей, отсутствие глобального состояния,
  >   error contracts, supply chain.
  > - **Desktop** (Tauri + Rust native GUI: egui/iced/slint/Dioxus/Leptos/gpui/relm4): capabilities/CSP/IPC/updater для webview; a11y, high-DPI, IME, платформенная интеграция, упаковка/подпись/нотаризация, лицензии — для native.
  > - **Mobile:** Capacitor/Flutter/React Native; secure storage (Keychain/Keystore), deep links, cert pinning, WebView/bridge, permissions, push, offline, store privacy/152-ФЗ.
  > - **Data/ML:** provenance, PII, supply chain моделей, prompt injection, eval/drift.
  > - **Embedded/OS:** memory safety, лимиты ресурсов, подписанные обновления.
  >
  > ## Что проверяем
  >
  > - Универсальные детерминированные проверки: размер файлов/функций, dependency direction, no `any`/suppressions/non-null,
  >   пустые catch, config-as-data, BC-alias, идемпотентность, необъявленные deps, layout/asset waste, дублирование.
  > - Профильные проверки: web (CSRF/CSP/cookies), CLI/TUI (escape injection/secrets), service/MCP (tool schema/permissions),
  >   library (semver/API), desktop (capabilities), data (PII/provenance).
  > - Semantic: архитектурные смелы, overengineering, границы, error paths, self-healing, DX.
  > - Вручную: architecture sign-off, ADR review, two-agent attestation — witness/дата.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/rules/architecture/*`
  > - `packages/opencode/src/nocowboy/audit/semantic/prompts/rise.md`
  > - `packages/opencode/src/nocowboy/audit/precision/corpus/rise/`
  > - профили: `audit/stacks/profiles/{web,cli,mcp,library,desktop,data}.ts`
  > - источник канона: PM4 `docs/architecture/pm4-pillars.md`, `docs/contributing/pm4-style-rules.md`
  >
  > ## AC
  >
  > - Каждый столп RISE и KISS имеет универсальные проверки и corpus-кейсы.
  > - Минимум два профиля реализованы: web (PM4) и CLI/TUI+MCP (NoCowboy); остальные — явные заготовки.
  > - PM4-правила A–G отображены на проверки; web-специфика не выдаётся за универсальную.
  > - Домен применяется к любому проекту; отчёт по столпам и профилю.
  > - Clean-кейсы без FP; «compliant» не выдаётся без проверки; тест на каждый столп и zero-BC.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-domain-rise-architecture.md
- ⬜ Audit domain security
  > > Релиз v1.26.0. Security — не шесть пунктов, а полная дисциплина. Список ниже — база, а не «всё».
  > > Это **web-профиль** универсального столпа Secure; CLI/TUI/MCP/desktop-проверки живут в `audit-domain-rise-architecture` и профилях.
  >
  > ## Контекст
  >
  > Сейчас security — это отдельные правила (secrets, unsafe html, eval, Python sinks). Этого мало: нет authn/authz,
  > session/JWT/OAuth, CSRF/CORS, SSRF, XXE, deserialization, file upload, business logic, API abuse, cloud/IAM,
  > supply chain, security headers, PII в логах, threat model. Опираемся на **OWASP ASVS 5.0**, OWASP Top 10,
  > CWE/SANS Top 25, NIST SSDF; для РФ — связка с `audit-domain-legal-fz152`.
  >
  > ## Что проверяем (чеклист домена)
  >
  > - **Authentication:** password policy, hashing (argon2/bcrypt/scrypt), MFA, lockout/credential stuffing, reset, email verify, session fixation.
  > - **Authorization:** RBAC/ABAC, IDOR/BOLA, tenant isolation, admin endpoints, object/function-level checks, privilege escalation.
  > - **Session & tokens:** cookie flags (HttpOnly/Secure/SameSite), CSRF, JWT (alg, exp, aud/iss, rotation), OAuth/OIDC (PKCE/state/redirect URI), refresh/revocation, logout.
  > - **Input/output:** SQLi/NoSQLi, command injection, SSTI, XSS (stored/reflected/DOM), sanitization, header/log/CSV injection, path traversal, file upload, XXE, insecure deserialization, prototype pollution.
  > - **SSRF/network:** allowlists, metadata endpoints (169.254.169.254), redirects, DNS rebinding, egress.
  > - **Crypto:** TLS/cert validation, weak algorithms, key management, CSPRNG, encryption at rest, secrets in code/env/logs, rotation.
  > - **API:** rate limiting, pagination limits, mass assignment, excessive data exposure, GraphQL depth/introspection, webhook signatures, idempotency, CORS, content-type, versioning.
  > - **Business logic:** race/TOCTOU, negative quantities, coupon abuse, workflow bypass, price manipulation, idempotency.
  > - **Files/media:** type/size/content, storage isolation, antivirus, image processing, zip bombs.
  > - **Cloud/infra:** IAM least privilege, public buckets, security groups, metadata, KMS/Vault, container security (root/caps/seccomp), SBOM, pinned deps, CI secrets.
  > - **Data protection:** PII в логах, encryption, retention, backup, deletion, masking, multi-tenancy.
  > - **Observability/incident:** audit logs, tamper-proof, alerting, error/stack leakage, debug endpoints.
  > - **Config:** security headers (CSP/HSTS/X-Frame-Options), debug mode, default creds, admin panels, CORS.
  > - **Threat model:** trust boundaries, STRIDE, attack surface, auth flows.
  >
  > ## Как проверяем
  >
  > - **Детерминированно:** secrets, опасные sinks, headers/cookies, debug, default creds, dependency CVEs, конфиги.
  > - **Semantic:** authz-логика, IDOR, business logic, SSRF, race, deserialization, data flow, threat model.
  > - **Вручную (attestation):** пентест, cloud IAM review, threat model sign-off — с witness/датой.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/rules/unsafe.ts`, `rules/contract.ts`
  > - `packages/opencode/src/nocowboy/audit/semantic/*`, `verify/*`
  > - корпус `packages/opencode/test/nocowboy/audit/precision/` (ASVS/CWE-кейсы)
  >
  > ## AC
  >
  > - Корпус покрывает ASVS-категории выше: defect-кейсы ловятся, clean-кейсы без FP.
  > - Находки несут ASVS/CWE id, severity, evidence, repro.
  > - Blocking только для правил с FP=0; остальное — hypothesis/manual.
  > - Отчёт: security-секция с покрытием по категориям и явными unchecked.
  > - Тест на каждую категорию; ни одна не «clean» без проверки.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-domain-security.md
- ⬜ Audit no cowboy profile
  > > Релиз v1.26.0. Догфудинг: NoCowboy пишется на NoCowboy. Значит аудит обязан знать стек самого харнесса.
  >
  > > Это **ProjectProfile**, а не StackPack: профиль — композиция паков + конвенции + нативные гейты.
  >
  > ## Контекст
  >
  > Мы уже догфудим: `audit full`/`release-report`/merge gate работают на самом NoCowboy. Но полного **профиля стека**
  > NoCowboy ещё нет: аудит видит TS-файлы, но не знает, что это Bun+Turbo monorepo, SolidJS TUI, Effect-сервис,
  > MCP-сервер на SQLite, tree-sitter/Qdrant индексация и OTel-телеметрия. Без профиля dogfooding остаётся частичным.
  >
  > ## Стек NoCowboy (факты из репозитория)
  >
  > - **Runtime/build:** Bun 1.3.14, TypeScript 5.8/7 native-preview, Turbo, workspace catalog.
  > - **TUI/UI:** SolidJS 1.9, `@opentui/core` + `@opentui/solid`, Kobalte, Tailwind 4, Vite 7, `@solidjs/router/meta`.
  > - **Core/opencode:** Effect 4 beta, AI SDK 6, Hono, MCP SDK, `@libsql/client`, OpenTelemetry, npm arborist, zod.
  > - **NUTAUSIK (MCP):** `@modelcontextprotocol/sdk`, SQLite (`bun:sqlite`, fallback `better-sqlite3`), commander, execa.
  > - **Indexing:** tree-sitter (`web-tree-sitter`, `tree-sitter-wasms`), Qdrant, Hono, chokidar, ignore, zod.
  > - **Plugin/SDK:** Effect, zod; **App:** SolidJS + Vite; **Telemetry:** stub/OTel.
  > - **Gates:** `bun turbo typecheck`, per-package `bun run test`, `scripts/quality-ratchet.ts`, `scripts/audit-ci.ts`,
  >   `scripts/verify-roadmap.ts --all`, `docs:check`, `perf:check`, husky pre-commit/pre-push/commit-msg.
  >
  > ## Что делает
  >
  > - **Detection:** `nocowboy.json`, `packages/opencode`, `packages/nutausik`, `packages/ui`, `bun.lock`, `turbo.json`.
  > - **Profile:** NoCowboy = набор артефактных профилей: CLI/TUI (`opencode`), MCP service (`nutausik`),
  >   library/SDK (`plugin`, `sdk/js`), web UI (`app`, `ui`), indexing (`indexing`), telemetry.
  > - **Rules:** Bun/TS best practices, SolidJS reactivity, Effect error/resource/layer contracts, MCP tool schema/permissions,
  >   SQLite migrations/transactions, tree-sitter/Qdrant resource limits, OTel PII/retention, CLI/TUI escape injection/secrets.
  > - **Native gates:** запускает существующие команды и парсит вывод; не переписывает их.
  > - **Dogfooding:** self-audit на NoCowboy входит в release acceptance; findings по самому харнессу — в общий отчёт.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/stacks/profiles/nocowboy.ts`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/*`
  > - `packages/opencode/src/nocowboy/audit/{workflow,release-report}.ts`
  >
  > ## AC
  >
  > - NoCowboy детектится; профиль активируется автоматически на собственном репозитории.
  > - Покрыты как минимум CLI/TUI, MCP service, library/SDK, web UI; каждый имеет bad/good кейсы.
  > - Нативные гейты запускаются и парсятся; провал = finding с evidence.
  > - Self-audit NoCowboy входит в `docs/audit/<date>-audit.md` и release acceptance.
  > - Clean-кейсы без FP; неподдержанный артефакт — unchecked, не clean.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-no-cowboy-profile.md
- ⬜ Audit puppetmaster profile
  > > Релиз v1.26.0. PuppetMaster4 — приоритет №1: поддержка из коробки, дёшево, без мёртвого MCP.
  >
  > > Это **ProjectProfile**, а не StackPack: профиль — композиция паков + конвенции + нативные гейты.
  >
  > ## Контекст
  >
  > PM4 — главный проект. Старый `puppetmaster` MCP — мёртвый shell (src удалён, dist остался), никогда не стартует;
  > его `compressedRules` дрейфовали от `AGENTS.md` и были удалены (`puppetmaster-mcp-no-rule-injection`).
  > При этом в PM4 уже есть **нативные, авторитетные гейты**: `pnpm run check`, `lint`, `validate:pm4`, `validate:ui`,
  > `validate:deps`, `test:security`, `test:budgets`. Их не надо переписывать — их надо запускать и парсить.
  >
  > ## Что делает
  >
  > - **Detection:** `src/project/pm.config.ts` или `src/lib/config/modules.ts`, `package.json.name === "puppetmaster-4"`,
  >   `svelte.config.js`, `drizzle.config.ts`, `ansible/`, Traefik/Docker-конфиги, `capacitor.config.ts`/`android/`/`ios/`.
  > - **Static rulebook, не MCP:** читает `docs/contributing/pm4-style-rules.md` (A–G) и `AGENTS.md` как skill;
  >   никакого кэша правил, никакого второго rulebook.
  > - **Native gates:** запускает проектные команды и превращает их вывод в findings; PM4 остаётся source of truth.
  > - **StackPacks:** SvelteKit 2 / Svelte 5 runes / Vite 7 / Tailwind 4, Node 26, SQLite/libSQL, Postgres (planned tier),
  >   Drizzle, Traefik labels, Docker, Ansible, **Capacitor** (opt-in mobile shell: `capacitor.config.ts`, `android/`, `ios/`).
  > - **Cheap:** ни одного лишнего процесса; профиль — это конфиг + вызовы существующих гейтов; MCP не нужен.
  > - **RISE:** связывает PM4-канон с `audit-domain-rise-architecture`.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/stacks/profiles/puppetmaster.ts`
  > - skill `.nocowboy/skills/puppetmaster/` (rulebook entrypoints)
  > - gate runner (`pnpm run …`) и parser
  > - `PuppetMaster4/.nocowboy/nocowboy.jsonc` (без MCP)
  >
  > ## AC
  >
  > - PM4 детектится по маркерам; профиль активируется автоматически.
  > - Нативные гейты запускаются и парсятся; провал гейта = finding с evidence.
  > - Rulebook A–G применяется; RISE-домен связан.
  > - Capacitor проверяется: appId/webDir, `server.androidScheme: https`, `allowMixedContent: false`, cookies/session/SW parity, plugin permissions, deep links, secure storage, store signing. Если native build не собран — `unchecked`, не clean.
  > - Ни одного MCP/daemon-процесса; PM4-конфиг без `puppetmaster`.
  > - Отчёт: PM4-секция, гейты, stack packs, RISE; тест на детекцию и на отсутствие MCP.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-puppetmaster-profile.md
- ⬜ Audit semantic corpus
  > > Релиз v1.26.0. Цель: измерить качество LLM-находок до того, как им доверять.
  >
  > ## Контекст
  >
  > Precision-корпус (31 кейс) существует только для детерминированных правил. LLM-находки идут в hypothesis
  > и проверяются verifier'ом, но их FP/FN не измерены. Без корпуса «LLM-ревью» — вера, а не инженерия.
  >
  > ## Что делает
  >
  > - Корпус по доменам: security (ASVS/CWE), legal (152-ФЗ: consent/retention/локализация/PII в логах), devops (infra-адаптеры), API/DB, code-quality, logic — clean-кейсы и defect-кейсы с известным багом.
  > - Корпус по StackPack: JS/TS-фреймворки (Next.js, SvelteKit, Nuxt, React, Express/Fastify/Nest/Hono/Koa) и Python/Go/Rust (FastAPI, net/http, Gin, Axum).
  > - Корпус по RISE/PM4: Reliable/Intuitive/Secure/Efficient/KISS + zero-BC кейсы; PM4-профиль проходит нативные гейты.
  > - Корпус по NoCowboy: CLI/TUI, MCP service, library/SDK, web UI, indexing, telemetry; self-audit харнесса.
  > - Прогоняет semantic-агент + verifier; считает FPSR/DER/ADR; сохраняет тренд.
  > - Гейт: домен/правило с FP > 0 не становится blocking; promotion только с corpus-доказательством.
  > - Регрессионный suite: новый промпт/модель не должен ухудшать метрики.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/precision/*`
  > - `packages/opencode/src/nocowboy/audit/metrics/*`
  > - фикстуры корпуса, `test/nocowboy/audit/precision/`
  >
  > ## AC
  >
  > - Корпус прогоняется одной командой; метрики сохраняются.
  > - Known FP fixture ловится; clean-кейсы не дают confirmed; legal/security/devops/API/DB корпуса присутствуют.
  > - FP > 0 блокирует promotion; тренд доступен.
  > - Тест на регресс метрик.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-semantic-corpus.md
- ⬜ Audit semantic live agent
  > > Релиз v1.26.0. Цель: семантический пасс запускается сам, без внешнего файла вердиктов.
  >
  > ## Контекст
  >
  > `audit full --semantic` требует `--semantic-output <file>` (`cli/cmd/audit.ts:327-335`). Production сам модель
  > не вызывает; `createAttestedSemanticAgent` читает файл. Нужен живой агент, который проходит по подсистемам
  > и возвращает структурированные claims.
  >
  > ## Что делает
  >
  > - Production `SemanticAgent` запускает сессию/агента с выбранной моделью, передаёт контекст из `audit-context-engine`.
  > - Валидирует ответ (`validateSemanticClaim`): claim, evidence, file:line, repro, confidence; невалидное — rejected.
  > - Ретраи/таймауты/стоимость; конфиг `audit.semantic` (модель, лимиты, бюджет).
  > - Внешний файл остаётся override для офлайн-прогонов и тестов.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/semantic/pipeline.ts`, `runner.ts`, `validator.ts`
  > - `packages/opencode/src/cli/cmd/audit.ts`
  > - конфиг `audit.semantic`, сессии агента
  > - тесты с fake + интеграционный прогон
  >
  > ## AC
  >
  > - `audit full --semantic` работает без `--semantic-output` и создаёт hypothesis-находки.
  > - Невалидный/пустой ответ → `unchecked`, не `clean`; агентская ошибка не роняет весь прогон.
  > - Стоимость/время записаны в отчёт.
  > - Тест: fake-агент → findings; таймаут → unchecked.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-semantic-live-agent.md
- ⬜ Audit semantic live verifier
  > > Релиз v1.26.0. Цель: adversarial-проверка запускается сама, другой агент и другая модель.
  >
  > ## Контекст
  >
  > `audit verify` требует `--attestations <file>` (`cli/cmd/audit.ts:571-575`); вердикты приходят извне.
  > Контракт verifier уже сильный: другой агент+модель, read-only, evidence + repro, откат при изменении дерева.
  > Не хватает живого запуска.
  >
  > ## Что делает
  >
  > - Verifier запускает отдельного агента (по умолчанию `reviewer` + другая модель) с read-only правами.
  > - Прогоняет repro/tests; confirmed требует evidence + успешный repro (или manual attestation с witness/timestamp).
  > - Rejected отделяется; precision считается.
  > - Attestation-файл остаётся входом для ручных/офлайн-проверок.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/verify/verifier.ts`, `repro.ts`
  > - `packages/opencode/src/cli/cmd/audit.ts`
  > - конфиг `audit.verify` (agent/model/permissions)
  >
  > ## AC
  >
  > - `audit verify` работает без `--attestations` и подтверждает/отклоняет hypothesis-находки.
  > - Без evidence/repro — не confirmed; таймаут/изменение дерева — не proof.
  > - Rejected не в основном отчёте; precision считается.
  > - Модель/агент verifier отличаются от detector; тест на это.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-semantic-live-verifier.md
- ⬜ Audit stack js ts frameworks
  > > Релиз v1.26.0. JS/TS-экосистема — первый набор StackPack'ов, framework-специфичный.
  >
  > ## Контекст
  >
  > JS/TS — самый вероятный стек в харнессе. Next.js, SvelteKit, Nuxt, React, Vue, Solid, Astro, Remix,
  > Express/Fastify/Nest/Hono/Koa, tRPC, Prisma/Drizzle, Vite/Bun — у каждого свои правила, которые нельзя
  > выразить общим language pack.
  >
  > ## Что проверяем (примеры framework-правил)
  >
  > - **Next.js:** server/client boundaries (`"use client"`), data fetching в Server Components, caching/revalidation,
  >   route handlers, middleware matcher, `NEXT_PUBLIC_` секреты, server actions без auth, `next/image`, metadata, ISR.
  > - **SvelteKit:** `+page.server.ts` vs `+page.ts`, `load`, form actions, `+server.ts`, hooks, `$lib/server` в клиенте,
  >   `$env/static/private`, prerender, адаптеры, CSRF.
  > - **Nuxt:** `useAsyncData`/`useFetch` SSR, `server/` routes, `runtimeConfig` private/public, `useState`, middleware,
  >   Nitro presets, route rules, islands, auth.
  > - **React:** hooks rules, keys, effect deps, memoization, suspense/error boundaries, a11y.
  > - **Vue:** reactivity, v-for keys, computed/watch, provide/inject, composition API.
  > - **Solid:** reactivity, stores, effects, SSR hydration.
  > - **Astro:** islands, client directives, zero-JS, content collections.
  > - **Remix:** loaders/actions, server-only, forms, error boundaries.
  > - **Servers:** Express/Fastify/Nest/Hono/Koa — middleware order, validation, error handler, auth guard, CORS, rate limit, DI.
  > - **Koa:** onion middleware order (next() ровно один раз, без двойного вызова), `ctx`/`ctx.state`, async middleware, error handling (`ctx.throw`/`app.on("error")`), koa-router, body limits, validation, auth, CORS, rate limit, context leakage.
  > - **tRPC/Prisma/Drizzle:** input validation, auth per procedure, N+1, transactions, migrations.
  > - **Vite/Bun:** env exposure, build config, SSR, bundling.
  >
  > ## Что делает
  >
  > - Детектирует конкретный фреймворк и применяет его StackPack: правила + semantic prompt + контекст + corpus.
  > - Framework-специфичный prompt спрашивает именно про эти границы/паттерны, а не общий «найди баги».
  > - Один репозиторий может содержать несколько стеков; каждый обрабатывается своим паком.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/stacks/*`
  > - `audit/rules/*` (framework rules), `audit/semantic/*` (prompts), `precision/*` (corpus)
  >
  > ## AC
  >
  > - Минимум Next.js, SvelteKit, Nuxt, React, Express/Fastify/Nest/Hono/Koa детектируются и имеют bad/good кейсы.
  > - Framework-правила ловят конкретные ошибки (напр. `NEXT_PUBLIC_` secret, `$lib/server` в клиенте, `runtimeConfig.public` secret).
  > - Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
  > - Отчёт: framework-секция с правилом и evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-stack-js-ts-frameworks.md
- ⬜ Audit stack packs
  > > Релиз v1.26.0. Архитектура, которая делает аудит framework-aware, а не только language-aware.
  >
  > ## Контекст
  >
  > Одного language pack мало: Next.js и SvelteKit — разные вещи, как и FastAPI и Starlette.
  > Нужен **StackPack** — пакет «язык + фреймворк(и) + runtime + tooling» с detection, правилами,
  > prompt, corpus и отчётом. Без этого аудит будет давать общие советы вместо framework-специфичных находок.
  >
  > ## Что делает
  >
  > - `StackPack` registry: `detection` (manifests, deps, config files, conventions), `language`, `frameworks`,
  >   `rules` (deterministic), `semantic` (prompt + contextRecipe), `corpus` (clean/defect), `report`.
  > - Detection: package.json deps + config (next.config, svelte.config, nuxt.config, vite.config, astro.config, remix.config),
  >   pyproject/go.mod/Cargo.toml/pom.xml/composer.json/Gemfile/.csproj, file conventions (`app/`, `pages/`, `+page.server.ts`, `server/`).
  > - Monorepo: несколько стеков в одном репо; детекция по пакетам.
  > - Conformance: пак без detection/bad-good fixtures/corpus/prompt не регистрируется.
  > - Неподдержанный фреймворк → `unchecked` с именем фреймворка; никогда не silent clean.
  >
  > ## Модель: ProjectProfile и StackPack (вместо «Tier 0/Tier 1»)
  >
  > Это **не уровни языков**. Здесь два разных объекта, и их нельзя смешивать:
  >
  > - **ProjectProfile** — конкретный наш проект: detection + какие StackPack'и он использует + конвенции + нативные гейты
  >   + quality bar. Профили: **PuppetMaster**, **NoCowboy**.
  > - **StackPack** — переиспользуемый пакет «язык + фреймворк + runtime/артефакт»: detection + rules + prompt + corpus
  >   + evidence. Примеры: SvelteKit, Next.js, FastAPI, Axum, Tauri, Capacitor, Flutter, React Native, Spring Boot.
  > - Один проект использует **много** StackPack'ов; один StackPack используется **многими** проектами. Пересечение по языку —
  >   норма: TypeScript есть и у PM4, и у NoCowboy, но паки и конвенции разные.
  >
  > ### ProjectProfile: PuppetMaster
  >
  > StackPacks: SvelteKit 2/Svelte 5 (web), Node 26 (runtime), Drizzle + SQLite/libSQL (data), Postgres (planned),
  > Capacitor (mobile shell), Traefik (edge), Docker (containers), Ansible (provisioning). Конвенции: PM4 rulebook A–G,
  > RISE, нативные гейты.
  >
  > ### ProjectProfile: NoCowboy
  >
  > StackPacks: Bun/TypeScript (runtime), SolidJS/OpenTUI (CLI/TUI), Effect (services), MCP SDK (service),
  > SQLite/libSQL (data), Hono (HTTP), tree-sitter/Qdrant (indexing), OTel (telemetry). Конвенции: RISE-профили,
  > нативные гейты.
  >
  > ### Default StackPack catalogue (наш базовый список)
  >
  > - **Web:** SvelteKit, Next.js, Nuxt, React, Vue, Solid, Astro, Remix, Express/Fastify/Nest/Hono/Koa, tRPC, Prisma/Drizzle.
  > - **Python:** FastAPI, SQLAlchemy/Pydantic.
  > - **Go:** net/http, Gin, Echo, Fiber, GORM.
  > - **Rust:** Axum, Actix, SQLx; GUI: egui/eframe, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs, winit/wgpu, Tauri (webview).
  > - **Desktop:** Tauri.
  > - **Mobile:** Capacitor, Flutter (Dart), React Native (TS/JS).
  > - **JVM:** Spring Boot, Ktor.
  > - **PHP:** Laravel, Symfony, Laravel Octane, RoadRunner, FrankenPHP, Swoole.
  > - **Ruby:** Rails.
  > - **.NET.**
  > - **Elixir/Phoenix.**
  >
  > ### Приоритет (не «tier»)
  >
  > - **P0 — must pass:** профили PuppetMaster и NoCowboy + паки, которые они используют.
  > - **P1 — default catalogue:** остальные паки из списка выше.
  > - **P2 — developer extension:** локальный пак в `.nocowboy/audit/stacks/<id>/` (detection/rules/prompt/corpus), conformance, ядро не меняется.
  >
  > Пак — переиспользуемый строительный блок; профиль — композиция. Неподдержанный пак — `unchecked`, не clean.
  >
  > ## Точки кода
  >
  > - новый `packages/opencode/src/nocowboy/audit/stacks/*` (registry, detect, conformance, types)
  > - связка с `languages/*`, `semantic/*`, `precision/*`
  > - тесты и фикстуры стеков
  >
  > ## AC
  >
  > - StackPack детектится по манифесту/конфигу/конвенциям; тест на Next.js, SvelteKit, Nuxt минимум.
  > - Пак без conformance не регистрируется; неподдержанный стек — unchecked.
  > - Framework-специфичные правила и prompt реально применяются.
  > - Монорепо с двумя стеками обрабатывается корректно.
  > - Базовая матрица зафиксирована; Tier 0 паки есть; Tier 2 расширение работает без правок ядра.
  > - Тест на детекцию, на unchecked и на загрузку Tier 2 пака.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-stack-packs.md
- ⬜ Audit stack python go rust
  > > Релиз v1.26.0. Python/Go/Rust StackPack'и: framework- и language-специфичные правила.
  >
  > ## Контекст
  >
  > Помимо JS/TS, харнесс и проекты используют Python, Go, Rust. У FastAPI, net/http/Gin/Echo/Fiber,
  > Axum/Actix — разные best practices и типичные дефекты.
  >
  > ## Что проверяем
  >
  > - **Python / FastAPI:** Pydantic response models, dependency injection, async vs sync, auth, status codes, OpenAPI, background tasks.
  > - **Python / SQLAlchemy/Pydantic:** sessions, transactions, N+1, validation, serialization.
  > - **Go / net/http:** context, timeouts, body limits, error handling, goroutine leaks, race, graceful shutdown.
  > - **Go / Gin/Echo/Fiber:** middleware order, binding/validation, error handling, auth, CORS, rate limit.
  > - **Go / GORM:** N+1, transactions, raw SQL, migrations.
  > - **Rust / Axum/Actix:** extractors, state, error handling, blocking в async, SQLx compile-time queries, panics/unwrap.
  > - **Rust GUI** — отдельный пак `audit-stack-rust-gui` (1.27): egui, iced, slint, Dioxus, Leptos, gpui, relm4/gtk-rs, winit/wgpu.
  > - **Language best practices:** typing/errors/context/ownership/async/resource management для каждого языка.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/audit/stacks/*`
  > - `audit/rules/*`, `audit/semantic/*`, `precision/*`
  >
  > ## AC
  >
  > - FastAPI, Go net/http/Gin, Rust Axum детектируются и имеют bad/good кейсы.
  > - Ловятся: FastAPI без response model, Go без timeout/context, Rust unwrap/blocking.
  > - Clean-кейсы без FP; неподдержанный фреймворк — unchecked.
  > - Отчёт: stack-секция с evidence.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/audit-stack-python-go-rust.md
- ⬜ Harness feature evidence report
  > > Релиз v1.26.0. Человеку нужен отчёт по фиче, а не чтение всего diff.
  >
  > ## Контекст
  >
  > `docs/features/<id>.md` сейчас генерируется из `roadmap.json` и содержит описание
  > плюс «File existence: not tracked». Это заглушка. После `harness-merge-proof`
  > появляется машиночитаемый proof; из него нужно сделать человеческий отчёт.
  >
  > ## Что делает
  >
  > - Генерирует `docs/features/<id>.md` из proof-артефакта:
  >   summary, изменённые файлы/diffstat, verify-команды и exit code, таблица AC,
  >   verdict reviewer'а, риски, rollback, явные unchecked-зоны.
  > - Детерминированно: дата из `--date` / commit date; одинаковые входы → одинаковые
  >   байты. JSON-сайдкар рядом.
  > - Переиспользует рендерер `audit/release-report.ts`; второго рендерера нет.
  > - Файл входит в `feature.verify` как `type: file`, поэтому audit #2 падает, если
  >   отчёт отсутствует или пуст.
  > - Без нового UI и без отдельного движка метрик.
  >
  > ## Точки кода
  >
  > - `scripts/generate-feature-docs.ts`, `scripts/generate-docs.ts`
  > - `packages/opencode/src/nocowboy/audit/release-report.ts` — общий renderer
  > - `packages/opencode/src/nocowboy/roadmap/verify.ts` — `type: file`
  > - новый `packages/opencode/src/nocowboy/roadmap/evidence-report.ts`
  > - тесты: `test/nocowboy/feature-evidence-report.test.ts`, `test/nocowboy/docs-gen.test.ts`
  >
  > ## AC
  >
  > - `docs/features/<id>.md` содержит все секции выше; плейсхолдеров нет.
  > - Отчёт строится из proof-артефакта, а не из `notes`.
  > - Одинаковые входы дают байт-идентичный отчёт; JSON-сайдкар создаётся.
  > - `feature.verify` содержит отчёт как `type: file`; audit #2 валит item без него.
  > - Рендерер переиспользован; дублирующего markdown-рендерера нет.
  > - `docs:check`, typecheck и тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-feature-evidence-report.md
- ⬜ Harness merge proof
  > > Релиз v1.26.0. Один proof-артефакт на item: ревью, verify и merge — в одном месте, с одним гейтом.
  >
  > ## Контекст
  >
  > 1.25.0 закрыл state-only merge: `merged` требует
  > `docs/attestations/merge-audits/<id>.json` и сверяет `head`/`tree`. Это доказывает,
  > что ветка легла в транк, но не что её одобрили и проверили.
  >
  > Остались три дыры:
  >
  > - `approve()`/`finishGate()` проверяют только наличие сессии reviewer'а, а не вердикт.
  >   REJECTED-reviewer оставляет сессию — item всё равно мержится.
  > - `finish()` запускает `input.verify` только если его явно передали, причём до rebase.
  >   Auto-finish передаёт `finish({root, id})` без verify. Item может смержиться без
  >   своих тестов.
  > - AC-evidence нигде не фиксируется: нельзя проверить, что каждый AC закрыт.
  >
  > Плодить три каталога (`reviews/`, `verifies/`, `merge-audits/`) не нужно. Один
  > артефакт уже есть — расширяем его.
  >
  > ## Что делает
  >
  > Расширяет `merge-artifact.ts` до версии 2: тот же путь
  > `docs/attestations/merge-audits/<id>.json`, три секции.
  >
  > ```json
  > {
  >   "version": 2,
  >   "feature": "<id>",
  >   "review": {
  >     "verdict": "APPROVED",
  >     "reviewer": { "agent": "reviewer", "model": "..." },
  >     "author": { "agent": "worker", "model": "..." },
  >     "reviewed_tree": "<tree sha>",
  >     "ac": [{ "id": "AC1", "status": "pass", "evidence": "..." }],
  >     "checks": [{ "id": "security", "status": "pass", "evidence": "..." }],
  >     "at": "..."
  >   },
  >   "verify": {
  >     "tree": "<tree sha>",
  >     "commands": [{ "cmd": "...", "exit": 0, "duration_ms": 1234 }],
  >     "at": "...",
  >     "source": "finish"
  >   },
  >   "merge": {
  >     "merged_sha": "...", "head": "...", "tree": "...",
  >     "checks": [{ "name": "tree-matches-branch", "ok": true }]
  >   }
  > }
  > ```
  >
  > Порядок:
  >
  > 1. Reviewer возвращает структурированный вердикт через tool `review_verdict`.
  >    Harness пишет секцию `review`; worker писать её не может. `reviewer.model`
  >    обязан отличаться от `author.model`.
  > 2. `finish()` делает `rebase` на текущий trunk, затем читает `feature.verify` и
  >    прогоняет его **один раз** на rebase-нутом дереве. Пишет секцию `verify`.
  >    Если runnable-директив нет — merge отклоняется.
  > 3. `finish()` делает `ff-merge`, запускает `evaluateMergeAudit`, пишет секцию `merge`.
  > 4. `markFeatureMerged`/`markFeatureDone` требуют все три секции; `reviewed_tree`
  >    и `verify.tree` должны совпадать с деревом merge. `audit #2` в history-режиме
  >    повторяет проверку для каждого реального merge.
  > 5. `approve()`/`finishGate()` требуют `verdict === "APPROVED"`, все AC
  >    `pass`/`n/a` с причиной и актуальный `reviewed_tree`. Self-review запрещён.
  >
  > Что **не** делать: не запускать полный `--all` на item, не добавлять новых агентов,
  > не создавать отдельные каталоги артефактов, не дублировать verify, если review уже
  > содержит результат для того же дерева.
  >
  > `checks[]` в review — минимальный доменный чеклист по изменённым путям
  > (security/data/ui/infra/deps), без отдельного движка. Новый dependency, schema или
  > публичный API добавляет в `checks` запись `architect_signoff` с alternatives/rollback.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/roadmap/merge-artifact.ts` — схема v2, проверка секций
  > - `packages/opencode/src/nocowboy/roadmap/task-worktree.ts` — `approve`, `finishGate`,
  >   `finish`: rebase → verify → merge → artifact
  > - `packages/opencode/src/nocowboy/roadmap/archive.ts` — `markFeatureMerged`/`markFeatureDone`
  > - `packages/opencode/src/nocowboy/roadmap/audit.ts` — history-проверка proof
  > - `packages/opencode/src/tool/` — `review_verdict` (только reviewer)
  > - `packages/opencode/src/agent/prompt/reviewer.ru.txt` / `reviewer.txt`
  > - `packages/opencode/src/session/prompt.ts` — auto-finish без ручного verify
  > - тесты: `test/nocowboy/task-worktree.test.ts`, `test/nocowboy/archive.test.ts`,
  >   `test/nocowboy/roadmap-audit*.test.ts`, `test/nocowboy/merge-artifact.test.ts`
  >
  > ## AC
  >
  > - REJECTED, отсутствующий, stale (`reviewed_tree` != текущее дерево) и self-review
  >   вердикты не проходят `approve`/`finishGate`; APPROVED с покрытыми AC проходит.
  > - `finish()` прогоняет verify после rebase и до ff-merge; красный/пустой verify
  >   блокирует merge и не трогает trunk.
  > - `verify.tree`, `review.reviewed_tree` и дерево merge совпадают; stale-артефакт
  >   отклоняется.
  > - `markFeatureMerged`/`markFeatureDone` и audit #2 отказывают без полного proof.
  > - Один verify-прогон на item: результат переиспользуется при совпадении дерева.
  > - Полный `--all` не запускается; timeout/cancel не оставляют merge.
  > - Worker не может писать proof-артефакт; reviewer может писать только секцию review.
  > - Типчек и тесты зелёные.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-merge-proof.md
- ⬜ Harness worker sandbox
  > > Релиз v1.26.0. Worktree изолирует файлы, но не execution. Worker не должен видеть прод.
  >
  > ## Контекст
  >
  > Roadmap-item выполняется в `git worktree`, но процесс наследует окружение хоста:
  > `DATABASE_URL`, `*_PROD_*`, cloud-креды и сеть. Это не sandbox. `/sandbox` есть,
  > но это ручная команда, не режим roadmap-прогона.
  >
  > ## Что делает
  >
  > - Вводит профиль worker'а для roadmap/autopilot:
  >   - env scrub: `*_PROD_*`, `DATABASE_URL`, `*_DATABASE_URL`, `AWS_*`, `GCP_*`,
  >     `AZURE_*`, `GOOGLE_APPLICATION_CREDENTIALS`, `KUBECONFIG`;
  >   - модельные ключи остаются — без них агент не работает;
  >   - network allowlist: package registry + явно разрешённые хосты, остальное deny;
  >   - optional Docker для item'ов с `risk: high`;
  >   - `/sandbox` становится режимом `worktree start`, а не отдельной командой.
  > - Профиль (`mode`, `network`, `env_scrubbed`) пишется в proof-артефакт.
  > - Если политику нельзя применить — fail closed для `risk: high`, warning для обычных.
  > - `off` — только human waiver с owner/reason/expires; audit #2 флагает waiver.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/nocowboy/permission/*` — env/network policy
  > - `packages/opencode/src/nocowboy/tool/worktree.ts`, `roadmap/task-worktree.ts`
  > - `packages/opencode/src/config/*` — схема `sandbox`
  > - `.nocowboy/command/sandbox.md`
  > - тесты: `test/nocowboy/worker-sandbox.test.ts`, `test/nocowboy/permission/*`
  >
  > ## AC
  >
  > - В окружении worker'а нет перечисленных prod/cloud переменных; тест с фейковым env.
  > - Network deny по умолчанию, allowlist — явный; тест на разрешённый/запрещённый хост.
  > - Docker-режим не даёт доступа к хосту, только worktree mount; ограничение задокументировано.
  > - `risk: high` без sandbox не мержится; профиль записан в proof.
  > - `/sandbox` — режим worktree start, не отдельный ручной путь.
  > - Typecheck/тесты зелёные.
  >
  > **Priority:** P2
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/harness-worker-sandbox.md
- ⬜ Prompt eval and token budget
  > > Релиз v1.26.0. Промпты влияют на качество кода и на токены; без eval это мнение, а не инженерия.
  >
  > ## Контекст
  >
  > В репозитории 16 model-specific промптов (`packages/opencode/src/session/prompt/*.txt`, 121 KB суммарно, включая
  > `nocowboy-ru.txt`), плюс правила `.nocowboy/rules/*`, `AGENTS.md`, tool prompts, MCP tool descriptions, skills.
  > Есть бюджеты (`budget.ts`: `max_cost_usd`/`max_tokens`), compaction/pruning, лимиты tool output и учёт токенов
  > (`session/llm.ts`). Но **нет eval-корпуса** (тесты промптов — контрактные/snapshot, не качество) и **нет явного
  > prompt caching** (`cache_control` в коде не найден; работает только автоматический кэш провайдера, если есть).
  >
  > ## Что делает
  >
  > - Инвентаризация промптов и карта композиции: system + rules + AGENTS + tool schemas + MCP descriptions + skills +
  >   memory + retrieved context + conversation + tool outputs. Замер доли каждого в токенах.
  > - Eval-корпус: задачи × модели × метрики (успех/тест, input/output токены, стоимость, wall time, ретраи,
  >   вмешательства человека, качество результата).
  > - Baseline текущих промптов; поиск token sinks; оптимизация: prompt caching (стабильный префикс), дедуп правил,
  >   progressive disclosure (длинные reference — в skills), model-specific варианты, дисциплина вывода,
  >   tool-output budgets, compaction.
  > - Гейт: изменение промпта не ухудшает успех и не увеличивает токены на успешную задачу сверх порога; результаты
  >   сохраняются.
  >
  > ## Точки кода
  >
  > - `packages/opencode/src/session/prompt/*.txt`, `session/system.ts`
  > - `.nocowboy/rules/*`, `AGENTS.md`, `packages/opencode/src/tool/*/prompt.ts`
  > - `packages/opencode/src/session/llm.ts`, `compaction.ts`, `packages/opencode/src/nocowboy/budget.ts`
  > - новый `scripts/prompt-eval/*`, corpus/fixtures
  >
  > ## AC
  >
  > - Есть baseline: успех + токены/стоимость на успешную задачу для текущих промптов.
  > - Явный prompt caching реализован/проверен (stable prefix); замер экономии.
  > - Eval запускается одной командой; результаты сохраняются.
  > - Изменение промпта проходит регресс-гейт (успех не хуже, токены не хуже порога).
  > - Есть измеримое улучшение (качество или токены) без деградации второго.
  >
  > **Priority:** P1
  >
  > **Version при импорте:** v1.26.0
  >
  > Source: docs/backlog/working/1.26.0/prompt-eval-and-token-budget.md

---
