/**
 * FastAPI StackPack.
 *
 * FastAPI is a typed HTTP framework: the path operation decorator is where the
 * response contract lives, and the `async def`/`def` split decides which thread
 * the handler blocks. The deterministic rules prove the four boundaries that a
 * text-level audit can prove without importing the app: a route that declares
 * no response model, a blocking call inside an async handler, the deprecated
 * `on_event` hooks, and a wildcard origin combined with credentials. Dependency
 * injection, auth and background-task semantics stay in the semantic recipe.
 */

import { findBalanced, matchAt, matchRegex, scanRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { isPython } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "FastAPI documentation: response models, dependencies, lifespan and CORS"

const ROUTE_DECORATOR = /@\s*[A-Za-z_][\w.]*\s*\.\s*(?:get|post|put|patch|delete|options|head)\s*\(/g
const ON_EVENT = /@\s*[A-Za-z_][\w.]*\s*\.\s*on_event\s*\(/g
const ORIGINS_WILDCARD = /allow_origins\s*=\s*\[\s*["']\*["']\s*\]/g
const BLOCKING_CALL = /\b(?:requests\.|time\.sleep\s*\()/
const OFFLOADED = /\b(?:to_thread|run_in_executor|anyio)\b/

interface RouteSite {
  decoratorIndex: number
  decorator: string
  name: string
  isAsync: boolean
  annotation: string
  bodyStart: number
  bodyEnd: number
}

/** End of an indented block that starts at `start` and belongs to `indent`. */
function blockEnd(source: string, start: number, indent: number): number {
  let cursor = start
  while (cursor < source.length) {
    const newline = source.indexOf("\n", cursor)
    const end = newline === -1 ? source.length : newline
    const line = source.slice(cursor, end)
    if (line.trim() !== "") {
      const leading = line.length - line.trimStart().length
      if (leading <= indent) return cursor
    }
    if (newline === -1) return source.length
    cursor = newline + 1
  }
  return source.length
}

/** Every route decorator plus the `def` it decorates. */
function routeSites(source: string): RouteSite[] {
  const sites: RouteSite[] = []
  for (const decorator of scanRegex(source, ROUTE_DECORATOR)) {
    const open = decorator.index + decorator.text.length - 1
    const close = findBalanced(source, open, "(", ")")
    if (close === -1) continue
    const rest = source.slice(close + 1, close + 4001)
    const header = /\n[ \t]*(async[ \t]+)?def[ \t]+([A-Za-z_]\w*)[ \t]*\(/.exec(rest)
    if (!header || header.index === undefined || !header[2]) continue
    const definition = close + 1 + header.index
    const defLine = definition + 1
    const indent = /^[ \t]*/.exec(source.slice(defLine))?.[0].length ?? 0
    const paren = source.indexOf("(", definition)
    const headerClose = findBalanced(source, paren, "(", ")")
    if (headerClose === -1) continue
    const colon = source.indexOf(":", headerClose)
    if (colon === -1) continue
    const afterParams = source.slice(headerClose + 1, colon)
    const arrow = afterParams.indexOf("->")
    const bodyStart = source.indexOf("\n", colon) + 1
    sites.push({
      decoratorIndex: decorator.index,
      decorator: source.slice(decorator.index, close + 1),
      name: header[2],
      isAsync: Boolean(header[1]),
      annotation: arrow === -1 ? "" : afterParams.slice(arrow + 2).trim(),
      bodyStart,
      bodyEnd: blockEnd(source, bodyStart, indent),
    })
  }
  return sites
}

/** A return annotation that names a response schema rather than a bare container. */
function hasTypedAnnotation(annotation: string): boolean {
  if (!annotation) return false
  if (
    /^(?:None|Any|dict|list|tuple|set|str|int|float|bool|bytes|Response|JSONResponse|StreamingResponse|FileResponse|RedirectResponse|HTMLResponse|PlainTextResponse)$/.test(
      annotation,
    )
  ) {
    return false
  }
  const stripped = annotation.replace(/\b(?:Any|Dict|List|Sequence|Iterable|Optional|Union|Tuple|Set|Mapping)\b/g, "")
  return /[A-Z][A-Za-z0-9_]*/.test(stripped)
}

function missingResponseModel(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const site of routeSites(source)) {
    if (/response_model\s*=/.test(site.decorator)) continue
    if (/response_class\s*=/.test(site.decorator)) continue
    if (/status_code\s*=\s*(?:status\.)?(?:HTTP_204_NO_CONTENT|204)\b/.test(site.decorator)) continue
    if (hasTypedAnnotation(site.annotation)) continue
    const body = source.slice(site.bodyStart, site.bodyEnd)
    if (/\b(?:StreamingResponse|FileResponse|RedirectResponse)\s*\(/.test(body)) continue
    matches.push(matchAt(source, site.decoratorIndex, () => `route ${site.name} declares no response model`))
  }
  return matches
}

function blockingCallsInAsync(source: string): StackRuleMatch[] {
  const matches: StackRuleMatch[] = []
  for (const site of routeSites(source)) {
    if (!site.isAsync) continue
    const body = source.slice(site.bodyStart, site.bodyEnd)
    let offset = 0
    for (const line of body.split("\n")) {
      if (BLOCKING_CALL.test(line) && !OFFLOADED.test(line)) {
        matches.push(matchAt(source, site.bodyStart + offset, (snippet) => `${snippet} (blocks the event loop)`))
      }
      offset += line.length + 1
    }
  }
  return matches
}

function fastapiCors(source: string): StackRuleMatch[] {
  if (!/CORSMiddleware/.test(source) || !/allow_credentials\s*=\s*True/.test(source)) return []
  return matchRegex(source, ORIGINS_WILDCARD)
}

const RULES: StackRule[] = [
  {
    id: "route-without-response-model",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "fastapi path operation decorators",
    message: "A FastAPI path operation declares no response model",
    match: whenPath(isPython, (file) => missingResponseModel(file.source)),
    examples: {
      path: "app/main.py",
      bad: [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        '@app.get("/users")',
        "async def list_users():",
        '    return [{"id": 1}]',
        "",
      ].join("\n"),
      good: [
        "from fastapi import FastAPI",
        "from pydantic import BaseModel",
        "",
        "app = FastAPI()",
        "",
        "class UserOut(BaseModel):",
        "    id: int",
        "",
        '@app.get("/users", response_model=list[UserOut])',
        "async def list_users() -> list[UserOut]:",
        "    return [UserOut(id=1)]",
        "",
      ].join("\n"),
    },
    rationale:
      "Without a response model FastAPI generates no response schema, so the OpenAPI contract is empty and undeclared fields leak straight to the client.",
    fix: "Declare `response_model=` or annotate the return type with the Pydantic model the route actually returns.",
    source: SOURCE,
  },
  {
    id: "blocking-call-in-async",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "fastapi async path operations",
    message: "An async path operation performs a blocking call",
    match: whenPath(isPython, (file) => blockingCallsInAsync(file.source)),
    examples: {
      path: "app/proxy.py",
      bad: [
        "import requests",
        "from fastapi import FastAPI",
        "from pydantic import BaseModel",
        "",
        "app = FastAPI()",
        "",
        "class ProxyOut(BaseModel):",
        "    body: str",
        "",
        '@app.get("/proxy", response_model=ProxyOut)',
        "async def proxy() -> ProxyOut:",
        '    response = requests.get("https://example.com/data")',
        "    return ProxyOut(body=response.text)",
        "",
      ].join("\n"),
      good: [
        "import httpx",
        "from fastapi import FastAPI",
        "from pydantic import BaseModel",
        "",
        "app = FastAPI()",
        "client = httpx.AsyncClient()",
        "",
        "class ProxyOut(BaseModel):",
        "    body: str",
        "",
        '@app.get("/proxy", response_model=ProxyOut)',
        "async def proxy() -> ProxyOut:",
        '    response = await client.get("https://example.com/data")',
        "    return ProxyOut(body=response.text)",
        "",
      ].join("\n"),
    },
    rationale:
      "An `async def` handler runs on the event loop; a synchronous HTTP client or `time.sleep` pins that loop and serializes every other request behind it.",
    fix: "Use an async client, or offload the blocking call with `asyncio.to_thread`/`run_in_executor`.",
    source: SOURCE,
  },
  {
    id: "deprecated-on-event",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "fastapi application and router events",
    message: "FastAPI `on_event` hooks are deprecated in favour of the lifespan context",
    match: whenPath(isPython, (file) => matchRegex(file.source, ON_EVENT)),
    examples: {
      path: "app/main.py",
      bad: [
        "from fastapi import FastAPI",
        "",
        "app = FastAPI()",
        "",
        '@app.on_event("startup")',
        "async def open_pool() -> None:",
        "    await pool.open()",
        "",
      ].join("\n"),
      good: [
        "from contextlib import asynccontextmanager",
        "from fastapi import FastAPI",
        "",
        "@asynccontextmanager",
        "async def lifespan(app: FastAPI):",
        "    await pool.open()",
        "    yield",
        "    await pool.close()",
        "",
        "app = FastAPI(lifespan=lifespan)",
        "",
      ].join("\n"),
    },
    rationale:
      "Application and router events are deprecated and do not compose: startup and shutdown are a single lifespan with an explicit scope.",
    fix: "Move start/stop into an `asynccontextmanager` lifespan passed to `FastAPI(lifespan=...)`.",
    source: SOURCE,
  },
  {
    id: "cors-wildcard-credentials",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "fastapi CORSMiddleware configuration",
    message: "A wildcard CORS origin is combined with credentials",
    match: whenPath(isPython, (file) => fastapiCors(file.source)),
    examples: {
      path: "app/main.py",
      bad: [
        "from fastapi import FastAPI",
        "from fastapi.middleware.cors import CORSMiddleware",
        "",
        "app = FastAPI()",
        "app.add_middleware(",
        "    CORSMiddleware,",
        '    allow_origins=["*"],',
        "    allow_credentials=True,",
        ')',
        "",
      ].join("\n"),
      good: [
        "from fastapi import FastAPI",
        "from fastapi.middleware.cors import CORSMiddleware",
        "",
        "app = FastAPI()",
        "app.add_middleware(",
        "    CORSMiddleware,",
        '    allow_origins=["https://app.example.com"],',
        "    allow_credentials=True,",
        ')',
        "",
      ].join("\n"),
    },
    rationale:
      "With credentials the browser sends cookies, and a wildcard origin lets any site read an authenticated response; the middleware cannot satisfy both safely.",
    fix: "List the exact origins that may call the API with credentials.",
    source: SOURCE,
  },
]

export const FASTAPI_PACK: StackPack = {
  id: "fastapi",
  title: "FastAPI",
  language: "python",
  frameworks: ["fastapi"],
  priority: "P1",
  kind: "framework",
  detection: { dependencies: ["fastapi"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "path operations that declare no response model or return a bare dict",
      "dependency injection: auth and database sessions reached through `Depends` rather than module globals",
      "blocking work inside `async def` handlers, and sync handlers declared where async is required",
      "background tasks that outlive the request without their own error handling",
    ],
    idioms: [
      "`response_model` is the OpenAPI response contract, not an optional annotation",
      "`Depends` is the test seam for auth and database access",
      "the status code belongs on the decorator, not on a hand-built `JSONResponse`",
    ],
    contextRecipe: [
      "the router module and its path operation decorators",
      "the `Depends` callables the route resolves",
      "the Pydantic models the route accepts and returns",
    ],
  },
  corpus: {
    clean: [
      {
        id: "typed-router-clean",
        files: [
          {
            path: "app/main.py",
            source: [
              "from fastapi import Depends, FastAPI",
              "from pydantic import BaseModel",
              "",
              "app = FastAPI()",
              "",
              "class UserOut(BaseModel):",
              "    id: int",
              "",
              "class UserCreate(BaseModel):",
              "    name: str",
              "",
              "def current_user() -> UserOut:",
              "    return UserOut(id=1)",
              "",
              '@app.get("/users", response_model=list[UserOut])',
              "async def list_users(user: UserOut = Depends(current_user)) -> list[UserOut]:",
              "    return [user]",
              "",
              '@app.post("/users", response_model=UserOut, status_code=201)',
              "async def create_user(payload: UserCreate) -> UserOut:",
              "    return UserOut(id=2)",
              "",
              '@app.delete("/users/{user_id}", status_code=204)',
              "async def delete_user(user_id: int) -> None:",
              "    return None",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "route-without-response-model",
        files: [
          {
            path: "app/main.py",
            source: [
              "from fastapi import FastAPI",
              "",
              "app = FastAPI()",
              "",
              '@app.get("/users")',
              "async def list_users():",
              '    return [{"id": 1}]',
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "route-without-response-model", path: "app/main.py" }],
      },
      {
        id: "blocking-call-in-async",
        files: [
          {
            path: "app/proxy.py",
            source: [
              "import requests",
              "from fastapi import FastAPI",
              "from pydantic import BaseModel",
              "",
              "app = FastAPI()",
              "",
              "class ProxyOut(BaseModel):",
              "    body: str",
              "",
              '@app.get("/proxy", response_model=ProxyOut)',
              "async def proxy() -> ProxyOut:",
              '    response = requests.get("https://example.com/data")',
              "    return ProxyOut(body=response.text)",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "blocking-call-in-async", path: "app/proxy.py" }],
      },
      {
        id: "deprecated-on-event",
        files: [
          {
            path: "app/main.py",
            source: [
              "from fastapi import FastAPI",
              "",
              "app = FastAPI()",
              "",
              '@app.on_event("startup")',
              "async def open_pool() -> None:",
              "    await pool.open()",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "deprecated-on-event", path: "app/main.py" }],
      },
      {
        id: "cors-wildcard-credentials",
        files: [
          {
            path: "app/main.py",
            source: [
              "from fastapi import FastAPI",
              "from fastapi.middleware.cors import CORSMiddleware",
              "",
              "app = FastAPI()",
              "app.add_middleware(",
              "    CORSMiddleware,",
              '    allow_origins=["*"],',
              "    allow_credentials=True,",
              ")",
              "",
            ].join("\n"),
          },
        ],
        expected: [{ ruleId: "cors-wildcard-credentials", path: "app/main.py" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
