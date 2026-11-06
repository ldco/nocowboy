/**
 * Python pack.
 *
 * Tree-sitter parses Python, but the structured AST adapter exposes
 * definitions/calls only for TS/JS, so the pack reports `parse: true` with
 * `confidence: none` and its rules are text-level detectors. Honest coverage:
 * a Python file is audited, but graph rules do not claim call edges for it.
 */

import { annotateRules, type LanguagePack } from "../types"
import { PYTHON_RULES } from "./rules"

const NOTES = {
  "py-mutable-default-argument": {
    rationale: "A default list, dict or set is evaluated once at definition time, so state leaks between calls and between requests in a server process.",
    fix: "Default to None and allocate the container inside the function body.",
  },
  "py-bare-except": {
    rationale: "A bare except also catches SystemExit and KeyboardInterrupt, turning a deliberate shutdown into a silent retry loop.",
    fix: "Catch the narrow exception that the operation actually raises and let unexpected errors propagate.",
  },
  "py-dynamic-eval": {
    rationale: "eval and exec execute arbitrary Python from strings, so any value that reaches them becomes code execution with the process privileges.",
    fix: "Use a parser or an allowlisted dispatch table; never pass request data to eval/exec.",
  },
  "py-pickle-load": {
    rationale: "The pickle format can construct arbitrary objects during unpickling, which is equivalent to running attacker-supplied code.",
    fix: "Use a data-only format such as JSON or a schema-validated message, and never unpickle a network payload.",
  },
  "py-subprocess-shell-true": {
    rationale: "shell=True hands the command line to a shell, so metacharacters in a variable become command injection.",
    fix: "Pass an argument list with shell=False and validate each argument at the trust boundary.",
  },
  "py-unsafe-yaml-load": {
    rationale: "yaml.load without a safe loader can instantiate arbitrary Python objects through YAML tags.",
    fix: "Use yaml.safe_load, or pass SafeLoader explicitly when options are required.",
  },
} as const

export const pythonPack: LanguagePack = {
  language: "python",
  title: "Python",
  detection: {
    extensions: ["py", "pyi"],
    manifests: ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "Pipfile.lock"],
  },
  parser: { parse: true, definitions: false, calls: false, confidence: "none" },
  security: [
    {
      rule: "py-dynamic-eval",
      threat: "arbitrary code execution with the server process privileges",
      control: "parse data or dispatch through an allowlist of callables",
    },
    {
      rule: "py-pickle-load",
      threat: "remote code execution through object construction during unpickling",
      control: "use JSON or a schema-validated message format for untrusted payloads",
    },
    {
      rule: "py-subprocess-shell-true",
      threat: "command injection through shell metacharacters in a variable",
      control: "pass an argument list with shell=False and validate at the boundary",
    },
    {
      rule: "py-unsafe-yaml-load",
      threat: "object construction through YAML tags in an untrusted document",
      control: "use yaml.safe_load or an explicit SafeLoader",
    },
  ],
  rules: annotateRules(PYTHON_RULES, NOTES),
  idioms: [
    "mutable default arguments shared between calls",
    "bare except swallowing control-flow exceptions",
    "eval/exec on untrusted strings",
    "pickle deserialization of untrusted blobs",
    "subprocess calls with shell=True",
    "yaml.load without SafeLoader",
    "late binding closures over loop variables",
    "import-time side effects that break test isolation",
    "silent exception fallbacks that turn a failure into empty data",
  ],
  testConventions: [
    "pytest-style fixtures under `test/` or `tests/`",
    "one assertion per behaviour; parametrize table-driven cases",
    "temporary paths via tmp_path",
    "assert on exceptions with pytest.raises, not bare try/except",
    "a bad/good source pair per detector is required",
    "prefer plain functions for pure logic; reserve classes for stateful services",
    "mypy or pyright runs in CI and is part of the review gate",
  ],
  source: "books/25-black-hat-python.md; books/28-owasp-top-10.md; Python language reference; Bandit rule set",
  version: "1.0.0",
}
