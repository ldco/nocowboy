# 152-ФЗ legal compliance audit domain

> Part of the audit contract for v1.26.0. This is the human-readable counterpart
> of `packages/opencode/src/nocowboy/audit/legal/*` and
> `packages/opencode/test/nocowboy/audit/legal/*`.

## Description

A Russian personal-data (152-ФЗ) compliance domain that reads code,
configuration and documentation, signals risk, and says plainly that it is not
legal advice. It is not a linter for one article: the domain maps the checklist
onto deterministic checks, semantic data-flow classes and manual controls that
only a lawyer or DPO can attest.

The contract has three evidence levels:

| level | what it proves | where it lives |
|---|---|---|
| deterministic | a lexical/config fact: a pre-checked box, a PII-named value in a log call, a foreign tracker host, a disabled TLS option, a missing route/policy/TTL marker | `legal/{consent,protection,pii,subject,transparency}.ts` |
| semantic | a PII data-flow judgement: purpose, minimisation, cross-border necessity, processor boundary, retention enforcement | `legal/semantic.ts` injected into the existing semantic prompt |
| manual | an organisational fact: RKN notice, DPO order, DPAs, incident plan, MFA, destruction acts | `legal/catalog.ts` controls; `unchecked` until attested |

**Disclaimer (printed first in the report):**

> Compliance checklist, not legal advice. This section proves only what code,
> configuration and documentation show. It cannot establish a lawful basis, a
> valid Roskomnadzor notification, a signed DPA or a completed incident
> response. Organisational facts stay `unchecked` until a lawyer or DPO attests
> them with a witness, date and reference. A clean code/config section does not
> make the processing lawful under 152-ФЗ.

## Checklist → evidence

Every category names at least one check or one manual control; the test suite
refuses an empty category and an unresolvable id.

| category | articles | code/config checks | manual controls (attestation) |
|---|---|---|---|
| `consent` | 6, 9 | `legal/consent-prechecked`, `legal/consent-not-granular`, `legal/consent-withdrawal-missing` | `marketing-consent` |
| `minimisation` | 5 | — | `data-minimisation`, `purpose-limitation` |
| `localisation` | 18.1, 12 | `legal/non-ru-data-region`, `legal/cross-border-tracker` | `cross-border-notification`, `cloud-region-attestation` |
| `subject-rights` | 14, 20, 21 | `legal/subject-delete-missing`, `legal/subject-export-missing` | `rights-response-deadline`, `rights-identity-verification`, `rights-access-procedure` |
| `protection` | 19 | `legal/pii-in-logs`, `legal/tls-disabled` | `encryption-at-rest`, `backup-restore`, `pentest` |
| `organisational` | 6(3), 18.1, 22 | — | `dpo-appointment`, `roskomnadzor-notification`, `processing-registry`, `policy-approval`, `training` |
| `transparency` | 18.1 | `legal/privacy-policy-missing`, `legal/privacy-policy-incomplete` | `processors-list` |
| `incidents` | 19, 21 | — | `incident-plan`, `incident-notification`, `incident-investigation` |
| `marketing` | 9; 38-ФЗ 18 | `legal/marketing-opt-out-missing`, `legal/consent-not-granular` | — |
| `cookies` | 9, 12 | `legal/cookie-consent-missing`, `legal/cross-border-tracker` | `cookie-categories`, `cookie-third-parties` |
| `contracts` | 6(3), 12 | — | `dpa-processors` |
| `retention` | 5(7), 21 | `legal/retention-missing` | `destruction-acts`, `backup-deletion`, `retention-policy` |
| `access` | 19 | — | `access-least-privilege`, `admin-mfa`, `access-audit-logs` |
| `special-categories` | 10, 11 | `legal/special-category-consent-missing` | `biometric-consent`, `children-parental-consent`, `special-storage` |
| `employees` | ТК РФ 86–88; 152-ФЗ 5 | — | `employee-data-perimeter`, `employee-consent` |

### Rules

| rule | article | detector | blocking |
|---|---|---|---|
| `legal/consent-prechecked` | 152-ФЗ ст. 9 ч. 1 | deterministic | yes (clean-corpus FP=0) |
| `legal/consent-not-granular` | 152-ФЗ ст. 9 ч. 1 | deterministic | no |
| `legal/consent-withdrawal-missing` | 152-ФЗ ст. 9 ч. 2 | deterministic | no |
| `legal/pii-in-logs` | 152-ФЗ ст. 19 ч. 1 | deterministic | yes (clean-corpus FP=0) |
| `legal/subject-delete-missing` | 152-ФЗ ст. 14 ч. 1, ст. 20 ч. 1, ст. 21 | deterministic | no |
| `legal/subject-export-missing` | 152-ФЗ ст. 14 ч. 1, ст. 20 ч. 1 | deterministic | no |
| `legal/non-ru-data-region` | 152-ФЗ ст. 18.1 ч. 1 | deterministic | no |
| `legal/cross-border-tracker` | 152-ФЗ ст. 12 ч. 1, ст. 18.1 ч. 1 | deterministic | yes (clean-corpus FP=0) |
| `legal/cookie-consent-missing` | 152-ФЗ ст. 9 ч. 1 | deterministic | no |
| `legal/retention-missing` | 152-ФЗ ст. 5 ч. 7, ст. 21 | deterministic | no |
| `legal/tls-disabled` | 152-ФЗ ст. 19 ч. 1 | deterministic | no (hypothesis: the option is proved, the PII path is not) |
| `legal/privacy-policy-missing` | 152-ФЗ ст. 18.1 ч. 2 | deterministic | no |
| `legal/privacy-policy-incomplete` | 152-ФЗ ст. 18.1 ч. 2, ст. 22 | deterministic | no |
| `legal/marketing-opt-out-missing` | 152-ФЗ ст. 9 ч. 1; 38-ФЗ ст. 18 | deterministic | no |
| `legal/special-category-consent-missing` | 152-ФЗ ст. 10 ч. 1 | deterministic | no |
| `legal/pii-flow-review` | 152-ФЗ ст. 5, 6, 9, 12, 18.1 | semantic | no |

`blocking` here is a **domain** posture: the rule is silent on this domain's
clean corpus (proven by the test suite). Promotion to the shared merge gate is a
separate precision-policy decision; no `precision/policy.ts` entry was added, so
the shared gate posture is unchanged.

Three rules are blocking-eligible, and each is a literal fact: a rendered
`checked`/`defaultChecked` attribute, a PII-named value passed to a log call, a
known foreign tracker URL. Everything else is a hypothesis: absence of a route,
a policy or a retention marker in the audited tree is a signal, not proof, and
a TLS opt-out proves only the option, not that the path carries personal data.

## Report section

`renderLegalSection` emits `## Legal (152-ФЗ)` into the release/full report
(`release-report.ts`), split by construction:

- `### Code/config (proved from code, config and docs)` — findings with the
  152-ФЗ article, severity, confidence and `file:line` evidence. A check that
  found no matching file is named as `not exercised`, never counted as clean.
- `### Requires lawyer/DPO (attestation, never auto-clean)` — every manual
  control with `[unchecked]` and the reason, or `[checked]` with
  `witness / date / reference`. Rejected (incomplete/unknown) attestations are
  listed separately and never counted.

The pass is off by default in `runAuditWorkflow` (`legal: true` enables it) so a
merge gate does not pay for a report-only scan; the full and release report
paths enable it.

## Acceptance criteria → evidence

| AC | Evidence |
|---|---|
| 1. Every category has a check or a manual attestation | `LEGAL_CATEGORIES` requires non-empty `checks + manual` and `articles`; `legal.test.ts` asserts it and resolves every rule/control/corpus id. |
| 2. Defect cases detected, clean cases no false positives | `test/nocowboy/audit/precision/legal/fixtures.ts`: 14 clean + 16 defect cases; the suite asserts zero findings on every clean case and **exact** rule equality on every defect case (`legal-consent-defect` → pre-checked + granularity + withdrawal; `legal-rights-defect` → delete/export; `legal-localisation-defect` → cross-border tracker + cookie gate + region; `legal-retention-defect`; `legal-policy-*-defect`; `legal-marketing-defect`; `legal-special-defect`; `legal-tls-defect`; `legal-json-archive-clean` stays silent on roadmap prose, `legal-tls-regex-clean` stays silent on a regex literal and its evidence string, `legal-json-tls-defect` fires on a real JSON key/value, `legal-tls-regex-option-defect` still fires after a regex literal, `legal-single-line-consent-defect` fires on single-line JSX, `legal-single-line-consent-clean` and `legal-single-line-jsx-clean` stay silent, `legal-single-line-tracker-defect` finds a tracker after `</div>`, `legal-quoted-url-tls-defect` fires on a quoted DSN). |
| 3. Findings cite the article and carry `file:line` evidence | Every finding is built by `legalFinding`, which prefixes the message with `[<article>]` and puts `${path}:${line}` first in `evidence`; the suite asserts both on every defect finding. `legalRule(ruleId).article` is part of the catalog contract. |
| 4. Report split code/config vs requires-lawyer/DPO | `renderLegalSection` renders both headings and the disclaimer first; `legal.test.ts` asserts the headings, an article, `file:line`, `[unchecked]` and the semantic note. `release-report.test.ts` requires `## Legal (152-ФЗ)` in the full artifact. |
| 5. Organisational items without attestation are `unchecked` | `buildControls` returns `unchecked` with `no attestation: witness, date and reference are required` when absent; the suite asserts all 34 controls unchecked by default, checks that `dpo-appointment` flips to `checked` with a valid attestation, and that missing/non-string fields, malformed and impossible dates, future dates, unknown ids and duplicates are rejected and stay unchecked; `parseLegalAttestations`/`parseLegalAttestationText` are tested at the trust boundary and the CLI flag is tested end to end. |

## Manual / unchecked list

Without attestations the report marks all 34 controls `unchecked`. The
organisational and incident ones (the ones a code scan can never prove) are:

- `dpo-appointment`, `roskomnadzor-notification`, `processing-registry`,
  `policy-approval`, `training` (organisational, ст. 18.1/22);
- `incident-plan`, `incident-notification`, `incident-investigation`
  (ст. 19/21);
- `dpa-processors` (ст. 6(3));
- `encryption-at-rest`, `backup-restore`, `pentest` (ст. 19);
- `access-least-privilege`, `admin-mfa`, `access-audit-logs` (ст. 19);
- `rights-response-deadline`, `rights-identity-verification`,
  `rights-access-procedure` (ст. 14/20);
- `destruction-acts`, `backup-deletion`, `retention-policy` (ст. 5(7)/21);
- `data-minimisation`, `purpose-limitation` (ст. 5);
- `cross-border-notification`, `cloud-region-attestation` (ст. 12/18.1);
- `biometric-consent`, `children-parental-consent`, `special-storage`
  (ст. 10/11);
- `employee-data-perimeter`, `employee-consent` (ТК РФ 86–88);
- `marketing-consent` (ст. 9; 38-ФЗ 18);
- `cookie-categories`, `cookie-third-parties` (ст. 9/18.1);
- `processors-list` (ст. 18.1).

An attestation is `{ controlId, witness, date: YYYY-MM-DD, reference }`; an
empty witness, a non-ISO/invalid date, an empty reference, an unknown control id
and a duplicate are rejected (`rejectedAttestations`) and do not count.

## Real-tree result (pinned)

Running `runLegalAudit(<repo root>)` on this tree produces exactly two
findings. The test pins the **exact set** as `rule id + path`, so drift cannot
pass:

| rule | path | confidence |
|---|---|---|
| `legal/privacy-policy-incomplete` | `PRIVACY.md` | hypothesis |
| `legal/tls-disabled` | `packages/opencode/src/nocowboy/provider/port.ts` | hypothesis |

- Blocking rules (`legal/consent-prechecked`, `legal/pii-in-logs`,
  `legal/cross-border-tracker`) report **zero** findings — the proof the task
  requires before a rule may gate.
- `legal/privacy-policy-missing` reports **zero** findings: `PRIVACY.md` is
  recognised as the policy document. The completeness rule flags the two
  clauses that are genuinely absent from it (a contact and a
  responsible-person/DPO clause). That is a signal, not a baseline entry.
- The second finding is the documented opt-in `insecureTLS` branch; TLS
  disablement is hypothesis-only because the option does not prove the path
  carries personal data.
- A TLS match wholly inside a string is prose: roadmap archive notes and a
  detector's own evidence text. The exception is a quoted connection string
  (`postgres://…?sslmode=disable`), which is a real value. A JSON key/value
  (`"rejectUnauthorized": false`) leaves the string before the value, and an
  unquoted env `sslmode=disable` is never inside one.
- Regex literals are masked before matching, with `<`/`>` deliberately absent
  from the start-token set so `</tag>` in single-line JSX is a closing tag, not
  a regex. An adapter's own `/^\s*insecureSkipVerify\s*:\s*true\s*$/im` is not
  an insecure setting; the defect corpus proves a real option on the next line
  still fires.
- The tracker rule requires a tracker URL (`https://…`), the region rule a
  quoted region on a data-store line or path, and the policy rule a
  documentation file with a policy path or heading.

Neither finding was added to `scripts/audit-baseline*.json`.

## Attestation input

Attestations are supplied as JSON, either an array or `{ "attestations": [...] }`:

```json
[
  {
    "controlId": "dpo-appointment",
    "witness": "Ivan Petrov, DPO",
    "date": "2026-11-01",
    "reference": "order #42"
  }
]
```

Production paths:

```bash
nocowboy audit release-report --legal-attestations docs/legal/attestations.json
nocowboy audit full --report --legal-attestations docs/legal/attestations.json
```

The report API accepts the same list through
`runLegalAudit(root, { attestations })` and the workflow through
`runAuditWorkflow({ legal: true, legalAttestations })`. `parseLegalAttestations`
and `parseLegalAttestationText` are the trust-boundary validators; the report
rejects (and lists) an attestation with a missing/non-string field, a malformed
or impossible date (`2026-02-30`), a future date, an unknown control id or a
duplicate, and that control stays `unchecked`.

## Semantic share

`SEMANTIC_LEGAL_CLASSES` (`legal/semantic.ts`) adds the PII data-flow classes
the rules cannot prove: `pii-data-flow`, `purpose-limitation`,
`consent-validity`, `cross-border-transfer`, `processor-relationship`,
`retention-and-deletion`, `marketing-consent`. Its section is injected into the
existing semantic prompt (`## Legal (152-ФЗ) focus`). The existing adversarial
verifier still forces `confidence: "hypothesis"` until evidence confirms a
claim, so a semantic legal claim can never silently become confirmed.

## How to run

```bash
cd packages/opencode
bun run typecheck
bun run script/test-runner.ts nocowboy/audit
```

Real-tree findings (from the worktree root):

```bash
cd packages/opencode
bun -e 'import { runLegalAudit } from "./src/nocowboy/audit/legal/scanner"; const r = runLegalAudit("../.."); for (const f of r.findings) console.log(f.ruleId, f.path + ":" + f.line)'
```

Focused suite (corpus lives under the precision conventions):

```bash
cd packages/opencode
bun run script/test-runner.ts audit/precision/legal
```

## Files

- `packages/opencode/src/nocowboy/audit/legal/catalog.ts` — rules, categories, manual controls, disclaimer
- `packages/opencode/src/nocowboy/audit/legal/patterns.ts` — masking, line/call primitives, finding builder
- `packages/opencode/src/nocowboy/audit/legal/consent.ts` — consent and cookie-gate checks
- `packages/opencode/src/nocowboy/audit/legal/pii.ts` — PII in logs, special-category consent
- `packages/opencode/src/nocowboy/audit/legal/protection.ts` — trackers, foreign region, TLS
- `packages/opencode/src/nocowboy/audit/legal/subject.ts` — subject delete/export, retention
- `packages/opencode/src/nocowboy/audit/legal/transparency.ts` — policy, marketing opt-out
- `packages/opencode/src/nocowboy/audit/legal/scanner.ts` — `analyzeLegalFiles`, `runLegalAudit`, controls
- `packages/opencode/src/nocowboy/audit/legal/report.ts` — `## Legal (152-ФЗ)` section
- `packages/opencode/src/nocowboy/audit/legal/semantic.ts` — semantic classes and prompt section
- `packages/opencode/src/nocowboy/audit/legal/index.ts` — barrel
- `packages/opencode/src/nocowboy/audit/{registry,workflow,release-report,full-report}.ts` — registration and report wiring
- `packages/opencode/src/nocowboy/audit/semantic/prompt.ts` — semantic section injection
- `packages/opencode/test/nocowboy/audit/precision/legal/{legal.test.ts,fixtures.ts}` — corpus and AC proofs
