# LanceDB → SQLite: завершение миграции векторного хранилища

Кодовая база больше не использует LanceDB. Векторы кодовой базы живут в обычном
SQLite рядом с проектом, а мёртвые модули LanceDB и связанная с ними обвязка удалены.
Qdrant остаётся поддержанным альтернативным (удалённым) хранилищем.

## Что удалено

| Удалено | Было |
|---|---|
| `packages/opencode/src/nocowboy/lancedb.ts` | `LanceDBRuntime.ensure()` — ленивая установка npm-пакета `@lancedb/lancedb` и установка `NOCOWBOY_LANCEDB_PATH` |
| `packages/nocowboy-indexing/src/indexing/vector-store/lancedb-vector-store.ts` | 746-строчная реализация `IVectorStore` поверх нативного LanceDB |
| `packages/nocowboy-indexing/src/indexing/vector-store/lancedb-loader.ts` | Динамический импорт `@lancedb/lancedb` |
| `lancedb-loader.test.ts`, `lancedb-vector-store.test.ts`, `lancedb-runtime.test.ts` | Тесты удалённой реализации |
| `@lancedb/lancedb` из `package.json` / `bun.lock` | ~15 МБ нативных бинарников на платформу |

Вместе с реализацией убраны все точки, которые её включали:

- `indexing.ts` больше не вызывает `LanceDBRuntime.ensure()` перед созданием воркера.
- `indexing-worker-client.ts` / `indexing-worker-protocol.ts` / `indexing-worker.ts` больше не
  передают `lancedbPath` через env.
- `cli/cmd/init.ts` пишет `indexing.vectorStore: "sqlite"`.
- `config/overlay.ts` больше не знает путь `indexing.lancedb.directory`.
- TUI-диалог индексации предлагает `SQLite (default)` и `Qdrant`; настройка директории LanceDB удалена.
- SDK-типы (`packages/sdk/openapi.json`, `packages/sdk/js/src/v2/gen/types.gen.ts`) и
  `script/build.ts` (esbuild externals) очищены от LanceDB.
- `DEFAULT_VECTOR_STORE` теперь `"sqlite"`, схема конфига принимает `"sqlite" | "qdrant"`.

## Где теперь лежат векторы

```
<project>/.nocowboy/vectors.db        # bun:sqlite, один файл на проект
```

Внутри — по таблице на embedding-профиль:

```
vectors_<sha256(provider + modelId + dimension)[0..16]>
vectors_<...>_meta                    # indexing_complete и служебные ключи
```

Модельная область важна: эмбеддинги разных моделей несравнимы. Раньше LanceDB
делал отдельную директорию на пару (workspace, model); теперь ту же изоляцию даёт
имя таблицы. При смене модели создаётся новая таблица, старые векторы не мешают
поиску, а кэш файлов (тоже model-scoped) заставляет переиндексировать файлы.

## Как обрабатываются старые данные

Данные не удаляются молча. Есть три явных пути:

1. **Старые векторы LanceDB.** После удаления читателя импортировать их нечем.
   На первом запуске воркер проверяет `<state>/indexing/lancedb` (старая
   `dbDirectory`) и, если SQLite-хранилище пусто, пишет в лог:

   > Legacy LanceDB vectors found in …/indexing/lancedb, but the SQLite store
   > …/.nocowboy/vectors.db is empty. LanceDB support was removed, so the index
   > will be rebuilt from source into SQLite. The old directory is left untouched;
   > delete it manually to reclaim disk space.

   Пустая таблица сама по себе заставляет `CodeIndexOrchestrator` очистить
   file-hash кэш и выполнить полный скан (`hasIndexedData() === false` →
   `clearCacheFile()` + full scan). То есть переиндексация происходит
   автоматически, а причина записана в лог. Старая директория **не удаляется**:
   это данные пользователя, и удалять их без спроса нельзя.

2. **Старая неcкопинговая таблица SQLite (`vectors`).** Промежуточная версия
   миграции писала все модели в одну таблицу `vectors`. `SqliteVectorStore`
   при инициализации модели-скоупной таблицы дропает её (и `vectors_meta`) и
   логирует `dropped legacy unscoped SQLite vector table; rebuilding it per
   embedding model`. Следующий скан — полный.

3. **Старый конфиг.** `indexing.vectorStore: "lancedb"` и блок
   `indexing.lancedb` больше не валят валидацию: `retireLanceDBConfig()`
   переписывает значение в `"sqlite"`, удаляет блок и пишет предупреждение.
   Пользовательский `indexing.lancedb.directory` (если был) игнорируется;
   такой каталог можно удалить вручную.

### Удаление старых векторов вручную

```bash
rm -rf ~/.local/share/nocowboy/state/indexing/lancedb   # Linux
# macOS: ~/Library/Application Support/nocowboy/state/indexing/lancedb
```

Это освобождает диск; на работу индекса не влияет.

## Про `data-migration*`: это не LanceDB

Reachability-анализ показал, что `data-migration.ts` **не** имеет отношения к
векторам. Это live-сервис, который один раз бэкфиллит `cost`/`tokens` сессий из
таблицы `messages` (для баз, импортированных из старого JSON-хранилища). Удалять
его вместе с LanceDB значило бы обнулить историческую статистику, поэтому модуль
не удалён, а переименован по фактической ответственности:

```
src/data-migration.ts      → src/storage/session-usage-backfill.ts
src/data-migration.sql.ts  → src/storage/session-usage-backfill.sql.ts
DataMigration.defaultLayer → SessionUsageBackfill.defaultLayer
```

Таблица в БД осталась с прежним именем `data_migration` — это сохраняет
идемпотентность уже завершённого бэкфилла и не требует схемной миграции.

## Тесты

- `packages/nocowboy-indexing/test/nocowboy/indexing/vector-store/sqlite-vector-store.test.ts` —
  инициализация, cosine-ранжирование, min score, префикс директории, удаление по
  файлам, `hasIndexedData`, модельная изоляция, дроп legacy-таблицы.
- `packages/nocowboy-indexing/test/nocowboy/indexing/sqlite-indexing-search.test.ts` —
  сквозной сценарий: сканер индексирует файлы в SQLite детерминированным
  эмбеддером, затем `CodeIndexSearchService` возвращает семантически
  ранжированные результаты и переиндексирует изменённый файл.
- `packages/opencode/test/nocowboy/lancedb-removal.test.ts` — в `src` нет
  `LanceDBRuntime`/`DataMigration`, конфиг по умолчанию `sqlite`, legacy-конфиг
  ретирится, детектор старых векторов даёт явную причину.
- `packages/opencode/test/nocowboy/indexing-worker.test.ts` — воркер создаёт
  `.nocowboy/vectors.db` и логирует clean-reindex notice при старых векторах.
