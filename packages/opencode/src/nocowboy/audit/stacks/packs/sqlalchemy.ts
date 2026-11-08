/**
 * SQLAlchemy StackPack.
 *
 * The database domain already audits the ORM-level defects (N+1, raw SQL,
 * missing transaction, migration rollback). This pack adds the three defects
 * that are specific to session and engine *lifecycle*: a module-level session,
 * an engine built inside a function, and the legacy `Query` API that SQLAlchemy
 * 2.0 replaced with `select()`. Session scope, serialization and validation
 * stay in the semantic recipe.
 */

import { matchRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { isPython } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "SQLAlchemy documentation: sessions, engine lifecycle, 2.0 select style"

const MODULE_SESSION = /^[A-Za-z_]\w*\s*=\s*(?:Async)?Session\s*\(/gm
const ENGINE_IN_CALL = /^[ \t]+[^#\n]*\bcreate(?:_async)?_engine\s*\(/gm
const QUERY_API = /\.\s*query\s*\(/g

function usesSqlalchemy(source: string): boolean {
  return /(?:^|\n)\s*(?:from|import)\s+sqlalchemy\b/.test(source)
}

function moduleLevelSession(source: string): StackRuleMatch[] {
  return matchRegex(source, MODULE_SESSION)
}

function enginePerCall(source: string): StackRuleMatch[] {
  if (!usesSqlalchemy(source)) return []
  return matchRegex(source, ENGINE_IN_CALL)
}

function legacyQueryApi(source: string): StackRuleMatch[] {
  if (!usesSqlalchemy(source)) return []
  return matchRegex(source, QUERY_API)
}

const RULES: StackRule[] = [
  {
    id: "module-level-session",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "sqlalchemy module scope",
    message: "A SQLAlchemy Session is created at module scope and shared by every request",
    match: whenPath(isPython, (file) => moduleLevelSession(file.source)),
    examples: {
      path: "app/repository.py",
      bad: [
        "from sqlalchemy import create_engine",
        "from sqlalchemy.orm import Session",
        "",
        'engine = create_engine("postgresql://localhost/app")',
        "session = Session(bind=engine)",
        "",
      ].join("\n"),
      good: [
        "from sqlalchemy import create_engine",
        "from sqlalchemy.orm import sessionmaker",
        "",
        'engine = create_engine("postgresql://localhost/app")',
        "SessionLocal = sessionmaker(bind=engine)",
        "",
      ].join("\n"),
    },
    rationale:
      "A module-level Session keeps one identity map and one connection for the process lifetime, leaking objects between requests and never returning the connection to the pool.",
    fix: "Create a `sessionmaker` once and open a short-lived session per request, for example through a FastAPI dependency.",
    source: SOURCE,
  },
  {
    id: "engine-per-call",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sqlalchemy engine construction inside a function",
    message: "A SQLAlchemy engine is built inside a function instead of once per process",
    match: whenPath(isPython, (file) => enginePerCall(file.source)),
    examples: {
      path: "app/repository.py",
      bad: [
        "from sqlalchemy import create_engine",
        "",
        "def build_repository() -> Repository:",
        '    engine = create_engine("postgresql://localhost/app")',
        "    return Repository(engine)",
        "",
      ].join("\n"),
      good: [
        "from sqlalchemy import create_engine",
        "",
        'engine = create_engine("postgresql://localhost/app", pool_pre_ping=True)',
        "",
        "def build_repository() -> Repository:",
        "    return Repository(engine)",
        "",
      ].join("\n"),
    },
    rationale:
      "Each `create_engine` call owns a connection pool; building it inside a request path creates a pool per call and exhausts the database's connection limit.",
    fix: "Construct the engine once at module scope and inject it; dispose it on shutdown.",
    source: SOURCE,
  },
  {
    id: "legacy-query-api",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "sqlalchemy 2.0 select style",
    message: "The legacy `Session.query()` API is used instead of a `select()` statement",
    match: whenPath(isPython, (file) => legacyQueryApi(file.source)),
    examples: {
      path: "app/repository.py",
      bad: [
        "from sqlalchemy.orm import Session",
        "",
        "def list_users(session: Session) -> list[User]:",
        "    return session.query(User).all()",
        "",
      ].join("\n"),
      good: [
        "from sqlalchemy import select",
        "from sqlalchemy.orm import Session",
        "",
        "def list_users(session: Session) -> list[User]:",
        "    return list(session.scalars(select(User)))",
        "",
      ].join("\n"),
    },
    rationale:
      "`Session.query()` is the pre-2.0 API: it hides statement construction and is not accepted by async sessions, so it blocks the migration to SQLAlchemy 2.0.",
    fix: "Build a `select()` statement and execute it with `session.scalars(...)` or `session.execute(...)`.",
    source: SOURCE,
  },
]

export const SQLALCHEMY_PACK: StackPack = {
  id: "sqlalchemy",
  title: "SQLAlchemy",
  language: "python",
  frameworks: ["SQLAlchemy", "sqlalchemy"],
  priority: "P1",
  kind: "library",
  detection: { dependencies: ["SQLAlchemy", "sqlalchemy"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "session scope: a session opened per request and closed on every exit path",
      "transactions: a write path that commits without a rollback branch",
      "serialization: ORM objects returned past session close, triggering lazy loads",
    ],
    idioms: [
      "`sessionmaker` builds sessions; the engine is a process singleton",
      "`select()` statements replace the legacy `Query` API",
      "a Pydantic response model is the serialization boundary, not the ORM object",
    ],
    contextRecipe: [
      "the repository or service module that owns the session",
      "the dependency or factory that opens and closes it",
      "the Pydantic models the session objects are serialized into",
    ],
  },
  corpus: {
    clean: [
      {
        id: "session-per-request-clean",
        files: [
          {
            path: "app/repository.py",
            source: [
              "from sqlalchemy import create_engine, select",
              "from sqlalchemy.orm import Session, sessionmaker",
              "",
              'engine = create_engine("postgresql://localhost/app")',
              "SessionLocal = sessionmaker(bind=engine)",
              "",
              "def get_user(session: Session, user_id: int) -> User | None:",
              "    return session.scalars(select(User).where(User.id == user_id)).one_or_none()",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "module-level-session",
        files: [
          {
            path: "app/repository.py",
            source: [
              "from sqlalchemy import create_engine",
              "from sqlalchemy.orm import Session",
              "",
              'engine = create_engine("postgresql://localhost/app")',
              "session = Session(bind=engine)",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "module-level-session", path: "app/repository.py" }],
      },
      {
        id: "engine-per-call",
        files: [
          {
            path: "app/repository.py",
            source: [
              "from sqlalchemy import create_engine",
              "",
              "def build_repository() -> Repository:",
              '    engine = create_engine("postgresql://localhost/app")',
              "    return Repository(engine)",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "engine-per-call", path: "app/repository.py" }],
      },
      {
        id: "legacy-query-api",
        files: [
          {
            path: "app/repository.py",
            source: [
              "from sqlalchemy.orm import Session",
              "",
              "def list_users(session: Session) -> list[User]:",
              "    return session.query(User).all()",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "legacy-query-api", path: "app/repository.py" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
