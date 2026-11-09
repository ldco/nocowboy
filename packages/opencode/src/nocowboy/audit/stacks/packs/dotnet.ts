/**
 * .NET (ASP.NET Core) StackPack.
 *
 * The framework makes three mistakes cheap: querying a DbSet inside a loop
 * (EF Core N+1), exposing an `/admin` action with no `[Authorize]`, and hiding
 * a fire-and-forget call behind `async void` or a `.Result` wait. The rules read
 * one C# file and match the declaration that makes the defect, so evidence is
 * the call site rather than the project file.
 *
 * Pure: source text in, matches out.
 */

import { matchAt, matchRegex, matchRegexInCode } from "../../languages/matcher"
import { blockBodies, lineAt, lineText, whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"

import FIXTURES from "./fixtures/dotnet.json"

const VERSION = "1.0.0"

function isCsharp(path: string): boolean {
  return path.endsWith(".cs")
}

const LOOP = /\b(?:for|foreach|while)\s*\([^)]*\)\s*\{/g
const EF_QUERY =
  /\.\s*(?:Where|Find|FindAsync|Include|FirstOrDefaultAsync|FirstOrDefault|SingleOrDefaultAsync|SingleOrDefault|AnyAsync|CountAsync|ToListAsync)\s*\(/g

/**
 * A `DbContext`-shaped receiver (`_db`, `db`, `context`, `_context`, `ctx`,
 * `ApplicationDbContext`, `database`). `Where` and `FirstOrDefault` also exist
 * on LINQ-to-Objects, which never leaves the process: a query in a loop over an
 * in-memory collection is CPU work, not N+1, so the chain must be rooted at a
 * context before the rule claims a round trip.
 */
const DB_RECEIVER = /\b[\w$]*(?:db|context|ctx|database)[\w$]*\s*\./i
/** Statement delimiters that end the receiver expression. */
const RECEIVER_BOUNDARY = /[;{}=,(]/

/** The receiver expression that owns the call at `index`, from its boundary. */
function receiverBefore(source: string, index: number): string {
  let cursor = index - 1
  while (cursor >= 0) {
    const char = source[cursor]
    if (char === undefined || RECEIVER_BOUNDARY.test(char)) break
    cursor--
  }
  return source.slice(cursor + 1, index)
}

const ADMIN_ATTRIBUTE =
  /\[\s*(?:Http(?:Get|Post|Put|Patch|Delete)|Route)\s*\(\s*"(?:[^"]*\/)?admin(?:\/[^"]*)?"\s*\)\s*\]/g
const AUTHORIZE = /\[\s*Authorize\b/
const ASYNC_VOID = /\basync\s+void\s+\w+\s*\(/g
/**
 * Blocking on a task: a call result (`.Result`), the awaiter idiom, or
 * `task.Wait()`. A DTO property that happens to be named `Result` is read as
 * `response.Result`, not `SomethingAsync().Result`, so it is not a finding.
 */
const SYNC_OVER_ASYNC =
  /\)\s*\.\s*Result\b|\)\s*\.\s*GetAwaiter\s*\(\s*\)\s*\.\s*GetResult\s*\(\s*\)|\b[\w$]*[Tt]ask[\w$]*\s*\.\s*Wait\s*\(\s*\)/g

/** A DbSet query inside a loop: one round trip per iteration. */
function efNPlusOne(source: string): StackRuleMatch[] {
  const out: StackRuleMatch[] = []
  const seen = new Set<number>()
  for (const loop of blockBodies(source, LOOP)) {
    const pattern = new RegExp(EF_QUERY.source, "g")
    let match: RegExpExecArray | null
    while ((match = pattern.exec(loop.body)) !== null) {
      const index = loop.open + 1 + match.index
      if (!DB_RECEIVER.test(receiverBefore(source, index))) continue
      const line = lineAt(source, index)
      // One chain produces one finding: `_db.Items.Where(...).ToListAsync()`
      // matches twice, and the second match is the same round trip.
      if (seen.has(line)) continue
      seen.add(line)
      out.push({ line, evidence: lineText(source, index) })
    }
  }
  return out
}

const RULES: StackRule[] = [
  {
    id: "ef-n-plus-one",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: ".NET service or controller looping over entities",
    message: "A DbSet is queried inside a loop, issuing one round trip per iteration",
    match: whenPath(isCsharp, (file) => efNPlusOne(file.source)),
    examples: FIXTURES.examples["ef-n-plus-one"],
    rationale:
      "EF Core translates each query in the loop into its own round trip; the tracked parents make it N+1 and the connection pool turns it into latency, not throughput.",
    fix: "Load the children in one query (`Include`, a projection, or `Where(x => ids.Contains(x.ParentId))`) before the loop.",
    source: "EF Core documentation: efficient querying and eager loading",
  },
  {
    id: "admin-route-no-auth",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: ".NET controller action with an `/admin` route",
    message: "An `/admin` action has no `[Authorize]` in the controller file",
    match: whenPath(isCsharp, (file) =>
      AUTHORIZE.test(file.source) ? [] : matchRegex(file.source, ADMIN_ATTRIBUTE),
    ),
    examples: FIXTURES.examples["admin-route-no-auth"],
    rationale:
      "Without `[Authorize]` the action is anonymous by default; the `/admin` path is only a string in an attribute until an authorization policy rejects the caller.",
    fix: "Put `[Authorize(Roles = \"Admin\")]` on the controller or the action and enable it in the authorization pipeline.",
    source: "ASP.NET Core documentation: authorization and the `[Authorize]` attribute",
  },
  {
    id: "async-void",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: ".NET asynchronous method declaration",
    message: "An `async void` method cannot be awaited and its exceptions are unobservable",
    match: whenPath(isCsharp, (file) => matchRegexInCode(file.source, ASYNC_VOID)),
    examples: FIXTURES.examples["async-void"],
    rationale:
      "`async void` returns at the first await. The caller cannot wait for completion, and an exception raised after the first await is rethrown on the synchronization context, which terminates the process.",
    fix: "Return `Task` (or `ValueTask`) and await it; `async void` is only for event handlers.",
    source: "ASP.NET Core documentation: async programming and `async void`",
  },
  {
    id: "sync-over-async",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: ".NET source consuming a Task without await",
    message: "A Task is consumed with `.Result` or `.Wait()`, blocking the thread",
    match: whenPath(isCsharp, (file) => matchRegexInCode(file.source, SYNC_OVER_ASYNC)),
    examples: FIXTURES.examples["sync-over-async"],
    rationale:
      "Blocking on a Task burns a thread and can deadlock when the awaited continuation needs the captured synchronization context; it also hides the exception in an `AggregateException`.",
    fix: "Make the caller async and `await` the Task end to end.",
    source: "Microsoft documentation: async guidance, `Task.Result` and deadlocks",
  },
]

export const DOTNET_PACK: StackPack = {
  id: "dotnet",
  title: ".NET (ASP.NET Core)",
  language: "csharp",
  frameworks: ["Microsoft.AspNetCore.App"],
  priority: "P1",
  kind: "framework",
  detection: {
    dependencies: ["Microsoft.AspNetCore.App", "Microsoft.NET.Sdk.Web"],
    configFiles: [],
    conventions: [],
  },
  rules: RULES,
  semantic: {
    focus: [
      "EF Core access: queries in loops, tracking and eager loading",
      "authorization: `[Authorize]` on controllers and privileged actions",
      "async correctness: `async void`, blocking waits and `ConfigureAwait`",
      "middleware order: authentication, authorization and endpoint routing",
    ],
    idioms: [
      "`[Authorize]` is evaluated by the authorization middleware before the action",
      "a DbContext is scoped per request, a `static` one is not",
      "`async void` cannot be awaited by the caller",
    ],
    contextRecipe: [
      "the controller and its action attributes",
      "the service and its EF Core queries",
      "the DbContext configuration and tracking defaults",
      "the middleware pipeline in `Program.cs`",
    ],
  },
  corpus: FIXTURES.corpus,
  source: "ASP.NET Core and EF Core documentation: authorization, async guidance, efficient querying",
  version: VERSION,
}
