# Audit model policy

> v1.27.0. An audit is a run of agents, so quality, cost and 152-ФЗ compliance
> are model decisions. Before this change the audit read one per-agent model and
> nothing else: no per-domain detector, no independence rule, no egress rule, no
> run budget, no model identity in the report. This feature adds one policy that
> answers exactly those questions and makes every refusal an `unchecked` domain
> instead of a silent `clean`.

## Where the policy lives

| Concern | Module |
|---|---|
| Resolve roles from config + catalog | `packages/opencode/src/nocowboy/audit/policy/models.ts` |
| Read `audit.*` settings | `packages/opencode/src/nocowboy/audit/policy/settings.ts` |
| Model availability / vision | `packages/opencode/src/nocowboy/audit/policy/capability.ts` |
| Independence and vendor identity | `packages/opencode/src/nocowboy/audit/policy/model-identity.ts` |
| Egress / 152-ФЗ rule | `packages/opencode/src/nocowboy/audit/policy/egress.ts` |
| Model-boundary redaction (secrets + PII) | `packages/opencode/src/nocowboy/audit/policy/redaction.ts` |
| Spend ledger | `packages/opencode/src/nocowboy/audit/policy/budget.ts` |
| Live enforcement (router) | `packages/opencode/src/nocowboy/audit/policy/router.ts` |
| Report block | `packages/opencode/src/nocowboy/audit/policy/report.ts` |
| Production wiring (config + models.dev catalog) | `packages/opencode/src/nocowboy/audit/policy/live.ts` |

`index.ts` exports the pure modules. `live.ts` is imported only by the CLI
(`audit full`, `audit diff`) and the full-report runner, so a policy unit test
starts no provider and touches no network.

## Configuration

Everything the policy can vary is a config key; no model name is hardcoded in
the audit path.

| Key | Meaning |
|---|---|
| `audit.domains.<domain>.model` | detector/analyst model for one domain |
| `audit.domains.<domain>.specialist_model` | optional specialist; defaults to the detector |
| `audit.domains.<domain>.fallback_model` | model used only when the configured one is unavailable or cannot read the images the domain needs |
| `audit.domains.<domain>.agent` | agent whose model and options back the detector for this domain |
| `audit.semantic.model` / `.agent` | the shared detector when a domain does not name one |
| `audit.verify.model` / `.agent` | the independent verifier |
| `audit.report.model` / `.agent` | synthesis/report model; defaults to the detector |
| `audit.egress.regime` | `default` or `152-fz` |
| `audit.egress.allow_providers` / `deny_providers` / `domestic_providers` | provider, vendor and model names the egress rule matches |
| `audit.egress.redact` | redact before sending; forced on in `152-fz` |
| `audit.budget.run` / `.domain` / `.batch` / `.item` | `max_cost_usd`, `max_tokens`, `max_calls`, `wall_ms` per scope |
| `audit.budget.on_exceed` | `downgrade`, `abort` or `skip` |
| `audit.budget.downgrade_model` | model used by the `downgrade` behaviour |
| `hide_prompt_training_models` | refuse a model that may train on prompted code |

Schema: `packages/opencode/src/config/config.ts` (`AuditDomainSettingsSchema`,
`AuditEgressSettingsSchema`, `AuditBudgetSettingsSchema`).

## Effective defaults are config, not code

The effective model for a role is resolved by
`NoCowboyModelAuthority.resolve({ agent, effective, global })` — precedence
**project config > global config > built-in default**, and every value carries
its `source`. The policy never invents a model.

The only table that names a model by itself is
`NoCowboyModelAuthority.DEFAULTS` in
`packages/opencode/src/nocowboy/config/model-authority.ts`:

| Agent | Built-in default |
|---|---|
| `auto`, `worker`, `nocowboy` | `deepseek/deepseek-v4-flash` |
| `reviewer` | `moonshotai/kimi-k3` |
| `architect`, `planner` | `deepseek/deepseek-v4-pro` |

These values apply **only when neither the project nor the global config names a
model**, they are reported with `source: "default"`, and they are not the audit
policy. `packages/opencode/src/nocowboy/agent/index.ts` no longer carries a
per-agent model literal: it calls the same authority, so there is no second,
hidden default to mistake for a policy decision.

This repository ships its matrix in `nocowboy.json` under `audit` — that block is
the effective default here, and changing it is a config edit, not a code edit.

## Resolved roles

| Role | Chain |
|---|---|
| detector | `audit.domains.<d>.model` → `audit.semantic.model` → authority for `audit.domains.<d>.agent` / `audit.semantic.agent` / `reviewer` |
| specialist | `audit.domains.<d>.specialist_model` → the detector |
| verifier | `audit.verify.model` → authority for `audit.verify.agent` / `reviewer` |
| report | `audit.report.model` → the detector |

`audit.domains` keys are validated against `AUDIT_DOMAINS`
(`audit/routing/domains.ts`); an unknown key is a blocking policy problem, not a
silently ignored setting. A value that is not `provider/model` is a problem too.

## Hard rules

1. **Detector and verifier are independent.** For every runnable domain the
   verifier must differ from both the detector and the specialist, in model *and*
   in vendor. The role a domain actually runs (`effective`, the specialist)
   counts: a verifier that shares the specialist's model or vendor verifies its
   own findings, so it is refused. Vendor identity is aggregator-aware: `openrouter/qwen/...` is Qwen,
   not OpenRouter, so a detector on `deepseek/...` and a verifier on
   `openrouter/deepseek/...` are refused. A violation makes the verifier
   `unavailable`; `audit verify` refuses the run instead of recording a
   non-independent verdict.
2. **Visual audit needs vision.** `ui-ux` and `design` must resolve to an
   image-capable model (`modalities.input` containing `image`, or an explicit
   `attachment: true`). A text-only model — `deepseek/deepseek-v4-pro` in
   particular — is refused and the domain is `unchecked`.
3. **Unavailable is unchecked.** A model missing from the catalog, a vision
   mismatch, a denied egress target or an exhausted budget never produces a
   clean cell. It produces an `unchecked` domain with the reason, and the reason
   names the key that would fix it.
4. **Fallback only when configured.** A fallback happens only through
   `fallback_model`, it is recorded as `from → to` with the reason, and it must
   itself satisfy vision and egress.

## Egress and 152-ФЗ

- `regime: "default"` — any provider unless denied; the allowlist narrows.
- `regime: "152-fz"` — only providers/vendors listed in `domestic_providers` may
  receive audit context. Anything else is foreign egress and is refused, both at
  resolve time and in the router.
- A 152-ФЗ regime with an empty `domestic_providers` is a blocking policy
  problem: otherwise every provider would silently be treated as foreign, which
  hides a configuration mistake.
- `hide_prompt_training_models: true` refuses a model the catalog marks as
  training on prompts.
- Redaction runs before the prompt leaves the process — always in the 152-ФЗ
  regime, by default otherwise. It removes provider tokens, credential
  assignments, `.env` secret lines, literal secret values the sandbox knows, and
  PII (e-mail, Russian-format phone numbers, card numbers). Redaction is
  deterministic, so the prompt hash stays comparable between runs. The verifier
  prompt is redacted at the same boundary.
- A literal value is collected only from a variable whose *name segment* is a
  secret word (`API_KEY`, `TOKEN`, `PASSWORD`, …) and only when it is at least 8
  characters. `TOKENIZERS_PARALLELISM=false` or `KEYBOARD_LAYOUT=us` are not
  secrets: replacing their values would corrupt every prompt that contains the
  word `false`. Token *shapes* are still redacted by the pattern matcher
  regardless of the variable name.

## Budget

Limits exist at four scopes: the whole run, one domain, one batch (a routed
cell) and one item (one model call). Exhaustion is explicit:

- `skip` — the call is refused, the cell is `unchecked`;
- `abort` — the call and every following call are refused;
- `downgrade` — the next call runs on `downgrade_model`; if that model is
  unusable, or cannot read images for a vision domain, the call is refused.

An invalid limit (negative, `on_exceed: downgrade` without
`downgrade_model`) is a blocking policy problem; limits are never clamped. The
legacy `audit.semantic.max_cost_usd` / `max_tokens` fold into the run scope.

## Report

`audit full` renders a **Model policy** block inside the agent section:

- data regime and the egress rule in force, the budget rule and the call limits
  (`max_tokens`, timeout, retries; temperature is not overridden by the audit
  pass);
- the verifier identity, or `unavailable` with the reason;
- one row per domain: provider, model, catalog version, vendor, image
  capability, calls, tokens, cost, elapsed time, prompt hash, slice hash,
  requirement hash, redaction count and status (`ok` / `unchecked: <reason>`);
- every fallback in force (`from → to`);
- every blocking policy problem.

The router records those values from the actual run, and the policy identity is
part of the semantic cache identity, so a cached answer cannot be replayed under
a different model matrix.

## Model matrix (documented proposal, not code)

| Role | Model | Why |
|---|---|---|
| detector | `deepseek/deepseek-flash` | cheap, image-capable, enough for a bounded slice |
| high-risk domain override | `deepseek/deepseek-v4-pro` | reasoning; must be paired with a different-vendor verifier |
| ui-ux / design specialist | `moonshotai/kimi-k3` | vision (`text,image,video`), different vendor from the verifier |
| verifier | `openrouter/qwen/qwen3.8-flash` | different vendor from a DeepSeek detector |
| report/synthesis | `deepseek/deepseek-flash` | default detector |

This table is documentation. The runnable values are the `audit` block in
`nocowboy.json`; changing the matrix is a config change. The rows are chosen so
that the verifier (`qwen`) shares no model and no vendor with any detector or
specialist (`deepseek`, `moonshotai`); `model-policy.test.ts` resolves the
shipped `nocowboy.json` against the catalog to keep it that way.

## Failure behaviour

| Situation | Result |
|---|---|
| configured model absent from the catalog | `fallback_model` if configured, otherwise `unchecked` with `model-unavailable` |
| vision domain on a text-only model | `unchecked` with `vision-required` |
| verifier same model or vendor as a detector | verifier `unavailable`; `audit verify` exits non-zero |
| provider denied by egress / 152-ФЗ | `unchecked` with `egress-denied` |
| budget exhausted | `unchecked` (or the whole run aborted, per `on_exceed`) |
| invalid `audit.*` value | policy `problems` non-empty; the CLI refuses to start |
| redaction | a prompt that reached the model never contained the removed bytes; the count is in the report |

## Tests

- `packages/opencode/test/nocowboy/audit/policy/model-policy.test.ts` — role
  resolution, config precedence, `default` source for built-in defaults, vision
  refusal, verifier independence (model and vendor, aggregator included),
  fallback, budget problems, cache identity, router dispatch, budget exhaustion,
  report identity/hashes/cost, and the shipped `nocowboy.json` matrix resolving
  to a valid policy.
- `packages/opencode/test/nocowboy/audit/policy/egress.test.ts` — allow/deny,
  152-ФЗ foreign refusal, domestic and aggregator identity, prompt-training
  refusal, secret and PII redaction (with a literal secret), no false-positive
  literal collection (`TOKENIZERS_PARALLELISM=false`), single-counted
  redaction, router refusal and report regime.
- `packages/opencode/test/nocowboy/audit/verify/cli.test.ts` — `audit verify`
  exits non-zero when the policy has no independent verifier.
- `packages/opencode/test/nocowboy/audit/full-report.test.ts` — `audit full`
  refuses to start the agent when the policy has blocking problems.

Commands:

```
cd packages/opencode
bun test test/nocowboy/audit/policy/model-policy.test.ts
bun test test/nocowboy/audit/policy/egress.test.ts
bun run typecheck
bun test test/nocowboy/audit/
```

## Boundaries

- Temperature is not set by the audit pass; the selected agent's own options
  apply. The report records the limits the audit does enforce rather than a
  temperature it does not choose.
- The item budget is keyed by `(domain, batch)`; a call that does not pass a
  distinct item id shares one item bucket.
- Independence is checked between the verifier and the resolved detector /
  specialist models. Two different *instances* of the same model are not
  independent and are refused.
