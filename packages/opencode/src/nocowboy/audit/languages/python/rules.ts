/**
 * Python detectors.
 *
 * Each rule is a runnable matcher over source text. `mutable-default-argument`
 * scans the full (possibly multi-line) signature with a quote-aware bracket
 * scan; the rest are line or token patterns that are exact enough to run
 * without a type checker.
 */

import { findBalanced, matchAt, matchRegex, scanRegex } from "../matcher"
import type { LanguageRuleSpec, RuleMatch } from "../types"

const SCOPE = "**/*.{py,pyi}"
const SOURCE = "books/Python; Python language reference; OWASP Top 10; Bandit rule set"

const mutableDefaults = (source: string): RuleMatch[] => {
  const matches: RuleMatch[] = []
  for (const declaration of scanRegex(source, /\bdef\s+\w+\s*\(/g)) {
    const openIndex = declaration.index + declaration.text.length - 1
    const closeIndex = findBalanced(source, openIndex, "(", ")")
    if (closeIndex === -1) continue
    const signature = source.slice(openIndex + 1, closeIndex)
    if (!/(?:^|,)\s*\w+\s*=\s*(?:\[\s*\]|\{\s*\}|set\(\s*\)|dict\(\s*\))/.test(signature)) continue
    matches.push(matchAt(source, declaration.index, (snippet) => snippet))
  }
  return matches
}

export const PYTHON_RULES: readonly LanguageRuleSpec[] = [
  {
    id: "py-mutable-default-argument",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "mutable default argument is shared across calls",
    security: false,
    match: mutableDefaults,
    examples: {
      bad: [
        "class RequestCache:",
        "    def __init__(self):",
        "        self.entries = {}",
        "",
        "def remember(value, seen=[]):",
        "    seen.append(value)",
        "    return seen",
        "",
        "def index(cache={}):",
        "    cache['last'] = True",
        "    return cache",
        "",
        "first = remember('a')",
        "second = remember('b')",
        "assert second == ['a', 'b']  # hidden shared state",
      ].join("\n"),
      good: [
        "class RequestCache:",
        "    def __init__(self):",
        "        self.entries = {}",
        "",
        "def remember(value, seen=None):",
        "    seen = [] if seen is None else seen",
        "    seen.append(value)",
        "    return seen",
        "",
        "def index(cache=None):",
        "    cache = {} if cache is None else cache",
        "    cache['last'] = True",
        "    return cache",
        "",
        "first = remember('a')",
        "second = remember('b')",
        "assert second == ['b']",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "py-bare-except",
    version: "1.0.0",
    severity: "warning",
    detector: "deterministic",
    scope: SCOPE,
    message: "bare except catches everything, including SystemExit and KeyboardInterrupt",
    security: false,
    match: (source) => matchRegex(source, /^[ \t]*except\s*:/gm),
    examples: {
      bad: [
        "def load(path):",
        "    try:",
        "        with open(path) as handle:",
        "            return handle.read()",
        "    except:",
        "        return None",
        "",
        "def poll(url):",
        "    try:",
        "        return fetch(url)",
        "    except:",
        "        return {}",
      ].join("\n"),
      good: [
        "def load(path):",
        "    try:",
        "        with open(path) as handle:",
        "            return handle.read()",
        "    except OSError:",
        "        return None",
        "",
        "def poll(url):",
        "    try:",
        "        return fetch(url)",
        "    except (TimeoutError, ConnectionError):",
        "        return {}",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "py-dynamic-eval",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "eval/exec runs arbitrary code from string input",
    security: true,
    match: (source) => matchRegex(source, /\b(?:eval|exec)\s*\(/g),
    examples: {
      bad: [
        "def compute(expression):",
        "    return eval(expression)",
        "",
        "def configure(source):",
        "    namespace = {}",
        "    exec(source, namespace)",
        "    return namespace",
        "",
        "def handler(request):",
        "    return compute(request.args['expr'])",
      ].join("\n"),
      good: [
        "import json",
        "",
        "OPERATIONS = {",
        "    'add': lambda left, right: left + right,",
        "    'sub': lambda left, right: left - right,",
        "}",
        "",
        "def compute(expression):",
        "    return json.loads(expression)",
        "",
        "def handler(request):",
        "    name = request.args['op']",
        "    return OPERATIONS[name](1, 2)",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "py-pickle-load",
    version: "1.0.0",
    severity: "critical",
    detector: "deterministic",
    scope: SCOPE,
    message: "unpickling untrusted data can execute arbitrary code",
    security: true,
    match: (source) => matchRegex(source, /\b(?:pickle|cPickle)\.(?:load|loads)\s*\(/g),
    examples: {
      bad: [
        "import pickle",
        "",
        "class Session:",
        "    def restore(self, blob):",
        "        return pickle.loads(blob)",
        "",
        "def handle(request):",
        "    session = Session().restore(request.body)",
        "    return session.render()",
      ].join("\n"),
      good: [
        "import json",
        "",
        "class Session:",
        "    def restore(self, blob):",
        "        return json.loads(blob)",
        "",
        "def handle(request):",
        "    session = Session().restore(request.body)",
        "    return session['value']",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "py-subprocess-shell-true",
    version: "1.0.0",
    severity: "critical",
    detector: "deterministic",
    scope: SCOPE,
    message: "subprocess with shell=True interprets user input as shell syntax",
    security: true,
    match: (source) => matchRegex(source, /\bshell\s*=\s*True\b/g),
    examples: {
      bad: [
        "import subprocess",
        "",
        "def ping(host):",
        "    command = 'ping -c 1 ' + host",
        "    return subprocess.run(command, shell=True, capture_output=True)",
        "",
        "def convert(path):",
        "    return subprocess.run('convert ' + path, shell=True)",
      ].join("\n"),
      good: [
        "import subprocess",
        "",
        "def ping(host):",
        "    return subprocess.run(['ping', '-c', '1', host], shell=False, capture_output=True)",
        "",
        "def convert(path):",
        "    return subprocess.run(['convert', path], shell=False)",
      ].join("\n"),
    },
    source: SOURCE,
  },
  {
    id: "py-unsafe-yaml-load",
    version: "1.0.0",
    severity: "error",
    detector: "deterministic",
    scope: SCOPE,
    message: "yaml.load without SafeLoader can construct arbitrary Python objects",
    security: true,
    match: (source) => matchRegex(source, /\byaml\.load\s*\(/g),
    examples: {
      bad: [
        "import yaml",
        "",
        "def parse(text):",
        "    return yaml.load(text)",
        "",
        "def load_config(path):",
        "    with open(path) as handle:",
        "        return parse(handle.read())",
      ].join("\n"),
      good: [
        "import yaml",
        "",
        "def parse(text):",
        "    return yaml.safe_load(text)",
        "",
        "def load_config(path):",
        "    with open(path) as handle:",
        "        return parse(handle.read())",
      ].join("\n"),
    },
    source: SOURCE,
  },
]
