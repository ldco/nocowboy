/**
 * Long-lived PHP worker runtimes: RoadRunner, FrankenPHP, Swoole, Laravel Octane.
 *
 * The four packs share the defect classes a worker model creates — the request
 * outlives the PHP request lifecycle:
 *
 *   - state leakage: request data stored in a static property or `$GLOBALS`,
 *     where the next request in the same process reads it;
 *   - blocking: a `sleep()` in a coroutine or worker thread stops every
 *     request that shares it instead of yielding;
 *   - missing graceful shutdown: a `while (true)` worker loop with no exit
 *     path, and a Swoole server with no signal/shutdown hook, cannot drain
 *     in-flight work before the process is replaced.
 *
 * Each runtime keeps its own pack, detection spec and corpus; the matcher is
 * built from one table so the three rules cannot drift between runtimes.
 *
 * Pure: source text in, matches out.
 */

import { matchAt, matchRegexInCode } from "../../languages/matcher"
import { blockBodies } from "../match"
import type {
  StackDetectionSpec,
  StackKind,
  StackPack,
  StackPromptRecipe,
  StackRule,
  StackRuleExamples,
  StackRuleMatch,
  StackCorpus,
} from "../types"

import FRANKENPHP_FIXTURES from "./fixtures/frankenphp.json"
import LARAVEL_OCTANE_FIXTURES from "./fixtures/laravel-octane.json"
import ROADRUNNER_FIXTURES from "./fixtures/roadrunner.json"
import SWOOLE_FIXTURES from "./fixtures/swoole.json"

const VERSION = "1.0.0"

/** Production worker code; tests, console commands and migrations are not workers. */
function isWorkerSource(path: string): boolean {
  return path.endsWith(".php") && !/(?:^|\/)(?:tests?|spec|migrations|seeders|Console)\//i.test(path)
}

const WORKER_LOOP = /while\s*\(\s*(?:true|1)\s*\)\s*\{/g
const LOOP_EXIT = /\b(?:break|return|exit|die|throw)\b|\bStopPayload\b/
const SHUTDOWN =
  /\bSIGTERM\b|\bSIGINT\b|\bpcntl_(?:signal|async_signals)\b|\bWorkerStop\b|\bWorkerExit\b|on\s*\(\s*['"](?:shutdown|workerstop|workerexit)['"]|\bshutdown\s*\(|\bgraceful(?:Shutdown|Stop|Reload)?\b/i

const REQUEST_STATE =
  /(?:\bself::\$\w+|\bstatic::\$\w+|\$GLOBALS\[[^\]]*\]|\bstatic\s+\$\w+)\s*=\s*\$(?:request|session|user|auth|currentUser)\b/g

const BLOCKING = /(?<!->)(?<!::)(?<!function )\b(?:sleep|usleep|time_nanosleep|time_sleep_until)\s*\(/g

interface WorkerRuntime {
  id: string
  title: string
  frameworks: readonly string[]
  kind: StackKind
  detection: StackDetectionSpec
  /** One sentence about how many requests share one process. */
  workerModel: string
  /** A server bootstrap that owns a shutdown hook; absent for pure worker code. */
  server?: RegExp
  /** Rule scopes, byte-identical to the catalogue rows. */
  scopes: { stateLeak: string; blocking: string; shutdown: string }
  prompt: StackPromptRecipe
  examples: Record<string, StackRuleExamples>
  corpus: StackCorpus
  source: string
}

/** A worker loop that cannot terminate, and a server with no shutdown hook. */
function missingGracefulShutdown(source: string, server: RegExp | undefined): StackRuleMatch[] {
  if (SHUTDOWN.test(source)) return []
  const out: StackRuleMatch[] = []
  for (const loop of blockBodies(source, WORKER_LOOP)) {
    if (LOOP_EXIT.test(loop.body)) continue
    out.push(matchAt(source, loop.start))
  }
  if (server) {
    const boot = server.exec(source)
    if (boot) out.push(matchAt(source, boot.index))
  }
  return out
}

function workerRules(runtime: WorkerRuntime): StackRule[] {
  return [
    {
      id: "worker-state-leak",
      version: VERSION,
      severity: "error",
      detector: "deterministic",
      scope: runtime.scopes.stateLeak,
      message: "Request-scoped data is stored in static or global storage that survives the request",
      match: (file) => (isWorkerSource(file.path) ? matchRegexInCode(file.source, REQUEST_STATE) : []),
      examples: runtime.examples["worker-state-leak"],
      rationale: `${runtime.workerModel}, so a static property or \`$GLOBALS\` entry written for one request is read by the next one — the classic tenant/user leak that only appears under load.`,
      fix: "Keep request data in a per-request object passed as an argument; reset or scope any shared service in the runtime's request lifecycle hook.",
      source: runtime.source,
    },
    {
      id: "blocking-in-worker",
      version: VERSION,
      severity: "warning",
      detector: "deterministic",
      scope: runtime.scopes.blocking,
      message: "A blocking sleep call runs on a worker that other requests share",
      match: (file) => (isWorkerSource(file.path) ? matchRegexInCode(file.source, BLOCKING) : []),
      examples: runtime.examples["blocking-in-worker"],
      rationale: `A sleep holds the coroutine or thread instead of yielding it; ${runtime.workerModel.toLowerCase()}, so the wait is paid by unrelated requests.`,
      fix: "Use the runtime's timer/queue primitive (Swoole timer, RoadRunner jobs, a queue worker) instead of sleeping inline.",
      source: runtime.source,
    },
    {
      id: "missing-graceful-shutdown",
      version: VERSION,
      severity: "error",
      detector: "deterministic",
      scope: runtime.scopes.shutdown,
      message: "A long-lived worker has no exit path or shutdown hook",
      match: (file) => (isWorkerSource(file.path) ? missingGracefulShutdown(file.source, runtime.server) : []),
      examples: runtime.examples["missing-graceful-shutdown"],
      rationale: `${runtime.workerModel}; without a stop signal the process is killed and in-flight work is lost, and a \`while (true)\` loop with no break can never drain.`,
      fix: "Drive the loop from a stop flag (or `waitPayload()` returning null) and register the runtime's shutdown/signal hook to flip it.",
      source: runtime.source,
    },
  ]
}

function workerPack(runtime: WorkerRuntime): StackPack {
  return {
    id: runtime.id,
    title: runtime.title,
    language: "php",
    frameworks: runtime.frameworks,
    priority: "P1",
    kind: runtime.kind,
    detection: runtime.detection,
    rules: workerRules(runtime),
    semantic: runtime.prompt,
    corpus: runtime.corpus,
    source: runtime.source,
    version: VERSION,
  }
}

const RUNTIMES: readonly WorkerRuntime[] = [
  {
    id: "roadrunner",
    title: "RoadRunner",
    frameworks: ["spiral/roadrunner-worker", "spiral/roadrunner-http"],
    kind: "runtime",
    detection: {
      dependencies: ["spiral/roadrunner-worker", "spiral/roadrunner-http", "spiral/roadrunner", "spiral/roadrunner-cli"],
      configFiles: [".rr.yaml", "rr.yaml"],
      conventions: [],
    },
    workerModel: "RoadRunner keeps one PHP worker process alive across many requests",
    prompt: {
      focus: [
        "worker lifecycle: `waitPayload` loop, `StopPayload` handling and `endure` mode",
        "request isolation: static/global state, PSR-7 request objects reused across requests",
        "blocking calls inside a worker: sleep, file and network I/O",
        "PSR-7/PSR-15 middleware: error responses and body handling",
      ],
      idioms: [
        "`Worker::create()` is called once per process",
        "`waitPayload()` returns null when the server stops the worker",
        "`.rr.yaml` owns pools, timeouts and graceful shutdown",
      ],
      contextRecipe: [
        "the worker entrypoint and its loop",
        "the HTTP handler and PSR-15 middleware chain",
        "`.rr.yaml` pool and script configuration",
      ],
    },
    examples: ROADRUNNER_FIXTURES.examples,
    corpus: ROADRUNNER_FIXTURES.corpus,
    scopes: {
      stateLeak: "RoadRunner worker source storing request state in static/global storage",
      blocking: "RoadRunner worker source calling a blocking sleep",
      shutdown: "RoadRunner worker entry point",
    },
    source: "RoadRunner documentation: worker lifecycle, HTTP workers, graceful shutdown",
  },
  {
    id: "frankenphp",
    title: "FrankenPHP",
    frameworks: ["dunglas/frankenphp"],
    kind: "runtime",
    detection: {
      dependencies: ["dunglas/frankenphp", "dunglas/frankenphp-symfony"],
      configFiles: ["Caddyfile.frankenphp"],
      conventions: ["(?:^|/)frankenphp-worker\\.php$"],
    },
    workerModel: "FrankenPHP worker mode reuses one thread for many requests",
    prompt: {
      focus: [
        "worker mode: the `frankenphp_handle_request` loop and its termination",
        "request isolation: static state, superglobals and per-request reset",
        "blocking calls inside the worker thread",
        "Caddy directives: TLS, HTTP/3, early hints and Mercure",
      ],
      idioms: [
        "`frankenphp_handle_request` returns false when the server is stopping",
        "worker mode is enabled by a Caddyfile `php_server { worker }` directive",
        "the worker script must handle its own request reset",
      ],
      contextRecipe: [
        "the worker script and its request loop",
        "the Caddyfile worker and TLS configuration",
        "the application bootstrap that the worker requires once",
      ],
    },
    examples: FRANKENPHP_FIXTURES.examples,
    corpus: FRANKENPHP_FIXTURES.corpus,
    scopes: {
      stateLeak: "FrankenPHP worker source storing request state in static/global storage",
      blocking: "FrankenPHP worker source calling a blocking sleep",
      shutdown: "FrankenPHP worker entry point",
    },
    source: "FrankenPHP documentation: worker mode, Caddy auto-HTTPS, graceful reload",
  },
  {
    id: "swoole",
    title: "Swoole",
    frameworks: ["ext-swoole", "openswoole/core"],
    kind: "runtime",
    detection: {
      dependencies: ["ext-swoole", "openswoole/core", "swoole/swoole"],
      configFiles: [],
      conventions: ["(?:^|/)swoole[^/]*\\.php$"],
    },
    workerModel: "Swoole coroutines share one worker process and its static state",
    server: /\bnew\s+\\?(?:Swoole|OpenSwoole)(?:\\\w+)*\\Server\s*\(/,
    prompt: {
      focus: [
        "coroutines: blocking calls, connection pools and channel usage",
        "worker lifecycle: `on('WorkerStop')`, signals and `shutdown()`",
        "request isolation: static properties and coroutine-local context",
        "server configuration: worker count, max request and timeouts",
      ],
      idioms: [
        "`sleep()` blocks the whole worker unless runtime hooks rewrite it",
        "`on('Shutdown')` is where in-flight work is drained",
        "`$server->shutdown()` stops the server from inside a signal handler",
      ],
      contextRecipe: [
        "the server bootstrap and its event handlers",
        "the request handler and the coroutines it starts",
        "the connection pool and its lifecycle",
      ],
    },
    examples: SWOOLE_FIXTURES.examples,
    corpus: SWOOLE_FIXTURES.corpus,
    scopes: {
      stateLeak: "Swoole worker source storing request state in static/global storage",
      blocking: "Swoole worker source calling a blocking sleep",
      shutdown: "Swoole server bootstrap",
    },
    source: "Swoole documentation: coroutine servers, worker lifecycle, signals",
  },
  {
    id: "laravel-octane",
    title: "Laravel Octane",
    frameworks: ["laravel/octane"],
    kind: "framework",
    detection: {
      dependencies: ["laravel/octane"],
      configFiles: ["config/octane.php"],
      conventions: ["(?:^|/)octane-worker\\.php$"],
    },
    workerModel: "Laravel Octane resolves singletons once per worker and reuses them for every request",
    prompt: {
      focus: [
        "state leakage: singletons and static properties holding user, tenant or request data",
        "request isolation: `Octane::tick`, flush listeners and per-request resets",
        "worker lifecycle: `octane:reload`, graceful shutdown and max requests",
        "configuration: `config:cache`, queues and file uploads under workers",
      ],
      idioms: [
        "a singleton in the container lives for the whole worker",
        "`config/octane.php` declares the warm, flush and tick lists",
        "`octane:reload` asks workers to finish the current request and exit",
      ],
      contextRecipe: [
        "the Octane worker bootstrap and its loop",
        "the singleton service providers and their state",
        "`config/octane.php` warm/flush/tick configuration",
      ],
    },
    examples: LARAVEL_OCTANE_FIXTURES.examples,
    corpus: LARAVEL_OCTANE_FIXTURES.corpus,
    scopes: {
      stateLeak: "Laravel Octane worker source storing request state in static/global storage",
      blocking: "Laravel Octane worker source calling a blocking sleep",
      shutdown: "Laravel Octane worker entry point",
    },
    source: "Laravel Octane documentation: worker lifecycle, request isolation, state leakage",
  },
]

/** One runtime row by id; a table edit that drops an export fails at load. */
function runtime(id: string): WorkerRuntime {
  const found = RUNTIMES.find((entry) => entry.id === id)
  if (!found) throw new Error(`worker runtime ${id} is missing from the table`)
  return found
}

export const ROADRUNNER_PACK: StackPack = workerPack(runtime("roadrunner"))
export const FRANKENPHP_PACK: StackPack = workerPack(runtime("frankenphp"))
export const SWOOLE_PACK: StackPack = workerPack(runtime("swoole"))
export const LARAVEL_OCTANE_PACK: StackPack = workerPack(runtime("laravel-octane"))
