# Audit scope: non-code assets

> Part of the audit contract for v1.25.0. Human-readable counterpart of
> `packages/opencode/src/nocowboy/audit/rules/assets/`.

## Problem

`NON_CODE_EXTENSIONS` (`capability.ts`) deliberately excludes css, html, json,
md, yaml and sql from the symbol-graph scope: tree-sitter has no definitions or
call edges for them, so a graph rule that expected symbols would produce noise.
The side effect was a blind spot by construction — a "full audit" could not see
a hardcoded colour, a root container, a broken documentation link or a
destructive migration. This feature adds a separate, deterministic asset scope.

No LLM is involved. Every detector is a source transform over text, and every
finding is a `hypothesis`: the pattern is proven, the intent is not. Style
observations are `info` (report-only); other asset findings are `warning` and
tracked by the `assets` baseline. None of them can block a merge.

## Types and detectors

| Type | Match | Detectors |
|---|---|---|
| `docker` | `Dockerfile`, `Dockerfile.*`, `*.dockerfile` | base image not pinned; container runs as root |
| `compose` | `docker-compose*.yml/yaml`, `compose.yml/yaml` | privileged service; host network; Docker socket mount; unpinned image |
| `ci` | `.github/workflows/**` | missing `permissions:`; `write-all` |
| `kubernetes` | `k8s/**`, `kubernetes/**` (YAML) | privileged; run-as-root; host namespaces; unpinned image |
| `helm` | `charts/**`, `helm/**` (YAML) | same workload detectors as Kubernetes |
| `nginx` | `nginx.conf`, `*.nginx.conf`, `nginx/**` | TLS absent; security headers absent; rate limit absent; exposed admin/metrics |
| `traefik` | `traefik.{yml,yaml,toml}`, `traefik/**` | same proxy detectors |
| `caddy` | `Caddyfile`, `caddy/**` | same proxy detectors |
| `envoy` | `envoy.{yaml,yml,json}`, `envoy/**` | same proxy detectors |
| `haproxy` | `haproxy.cfg`, `haproxy/**` | same proxy detectors |
| `terraform` | `*.tf`, `*.tfvars` | open `0.0.0.0/0` ingress; plaintext secret; privileged mode |
| `ansible` | `ansible.cfg`, `playbook*.yml/yaml`, `ansible/**`, `roles/**` | same infrastructure detectors |
| `systemd` | `*.service`, `*.timer`, `*.socket`, `*.mount` | runs as root; missing hardening |
| `observability` | prometheus/grafana/loki/otel/tempo/jaeger/vector/datadog configs | exposed admin endpoint |
| `sql` | `*.sql` | destructive statement; missing FK index; table without primary key |
| `manifest` | next/svelte/nuxt/vite/astro/remix config, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `composer.json`, `Gemfile`, `*.csproj`, `build.gradle` | unpinned dependency |
| `css` | `*.css`, `*.scss`, `*.sass`, `*.less` | hardcoded colour; magic spacing; `!important`; hardcoded z-index; unused selector; unused token; undefined token |
| `html` | `*.html`, `*.htm` | missing `lang`; `<img>` without alt; control without label; empty interactive element; inline handler |
| `json` | `*.json`, `*.jsonc`, `*.json5` | secret; duplicate key; package script piping a download into a shell |
| `yaml` | `*.yml`, `*.yaml` | secret; duplicate key |
| `toml` | `*.toml` | secret; duplicate key |
| `markdown` | `*.md`, `*.markdown`, `*.mdx` | broken relative link; stale backticked repository path (resolved against the tracked file set, the repo root and every workspace package root) |

Framework manifests are also returned as `stackSignals` (`nextjs`, `svelte`,
`nuxt`, `vite`, `astro`, `remix`, `python`, `go`, `rust`, `java`, `php`,
`ruby`, `dotnet`) for StackPack selection in 1.26. See
`audit/rules/assets/stack.ts`.

## Unchecked is never clean

Every candidate asset lands in exactly one place:

- a **type** with a detector → `checked` (findings may be zero);
- a type whose files could not be read → `unchecked` with `too-large` or
  `unreadable`;
- an extension no type claims → `unchecked` with `no-detector`;
- a deliberately excluded class → `unchecked` with `generated` (bundled
  `*.min|gen|generated` assets), `fixture` (test fixture trees) or `backlog`
  (the human `docs/backlog` staging area, which moves on import).

The current tree contains 1230 SVG files and no SVG detector, 132 fixture
assets and 99 backlog documents, so a real run reports all three as unchecked
zones with file counts. It does not report any of them as clean. The same
mechanism covers any future asset class: add the extension to
`ASSET_CANDIDATE_EXTENSIONS`, and until a type/detector exists it is visible as
`unchecked`.

CSS tokens are resolved against CSS declarations, inline styles,
`setProperty` calls and quoted string literals in source
(`KEYBOARD_INSET_VAR = "--nb-keyboard-inset"`). Vendor properties supplied at
runtime (`--kb-*` from Kobalte) are treated as externally provided, not
undefined.

## Baseline and budget

Asset findings belong to a dedicated detector family:

- baseline file: `scripts/audit-assets-baseline.json`;
- `nocowboy audit baseline --assets` manages it;
- `--check` compares all five families; the workflow scan filters asset rule
  ids so the workflow entry count cannot change;
- the release budget has an `assets` detector, starting at its own 1.25.0 count
  (the same precedent as `structure`).

Current counts on the release tree:

| Metric | Value |
|---|---|
| candidate asset files | 2,260 |
| asset types | 22 |
| raw findings | 1,016 |
| warning findings (baseline eligible) | 663 → 547 unique entries |
| info observations (report-only) | 353 |
| unchecked assets | 1,230 SVG (no detector), 132 fixtures, 99 backlog docs |
| asset scan duration | ~1.0 s |
| full audit duration | ~45–48 s |

## Integration

`runAuditWorkflow` merges asset findings into the common result, so the full
report renders them under `hypothesis` and the unchecked SVG zone under
`unchecked`. `renderWorkflowText` also prints a compact asset line:

```
assets: 2260 file(s) across 22 type(s) — 9 checked, 13 empty, 0 not fully checked, 1016 finding(s), 1032ms
  unchecked assets: backlog×99 (backlog), fixture×132 (fixture), svg×1230 (no-detector)
  stack signals: rust, vite
```

Path existence for Markdown is resolved against `git ls-files`, not
`existsSync`. Untracked/gitignored runtime artifacts (`.nocowboy/audit/*`,
generated caches) therefore cannot satisfy a link or turn a baseline entry into
`fixed`; only the tracked tree decides. References also resolve against every
workspace package root (`packages/*`), so docs can write package-relative
`src/…`/`test/…` paths. Outside a git work tree (unit-test fixtures) the
detector falls back to the filesystem.

The source-file cache is untouched: the asset pass is cheap, deterministic and
runs on every full/diff invocation, so a cached source scan cannot hide a
changed stylesheet or Dockerfile.

Structure note: the small `gateOptions()` extraction in `scripts/audit-ci.ts`
exists only to keep `main()` under the structure thresholds (80 lines,
complexity 15). It is a required part of this change, not unrelated
refactoring.

## Tests

- `packages/opencode/test/nocowboy/audit/assets/assets-scope.test.ts` enumerates every type,
  proves its detector is registered, asserts the bad/good fixtures exist,
  classifies representative infra paths (nginx/traefik/k8s/terraform/…),
  proves an unclaimed extension is `unchecked` rather than clean, and proves
  generated/fixture/backlog assets are recorded as unchecked.
- `packages/opencode/test/nocowboy/audit/assets/assets-detectors.test.ts` runs every type against
  its bad fixture (every declared detector must fire) and its good fixture (no
  findings), plus config-drift scanners, package-relative markdown resolution
  (bad/good pair), runtime-path references, vendor/string-literal CSS tokens,
  stack signals, workflow integration and the repository-wide timing bound.

Fixtures live under
`packages/opencode/test/nocowboy/audit/assets/fixtures/<type>/{bad,good}`. They
are not detector targets — the repository-wide run counts them as `unchecked`
fixture assets, so they neither disappear nor pollute the deployed-tree
findings.
