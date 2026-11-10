#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../packages/opencode"

VERSION=$(node -p "require('./package.json').version")
NAME=$(node -p "require('./package.json').name")

# Enforce the audit release budget against the version being published, passed
# explicitly. `audit:budget` alone is informational, and a check that falls back
# to a stale package.json version would silently pass. `set -euo pipefail`
# aborts publication here, before any build, when a detector is over target.
echo "=== Audit baseline budget (enforced) ==="
bun run --cwd ../.. audit:budget:enforce -- --release-version "$VERSION"
echo "Audit budget OK"

# Release quality gate: the audit itself must be measured before it can gate a
# release. Runs the deterministic semantic corpus and every implemented StackPack
# corpus, compares the result with scripts/audit-quality-baseline.json and
# aborts on a metric below target, a regression, or an unmeasured scope (exit 2).
# No model call is made, so this step is deterministic and cheap.
echo "=== Audit quality gate (enforced) ==="
bun run --cwd ../.. audit:quality-gate
echo "Audit quality gate OK"

# The build stamps its own version from packages/opencode/package.json. That file
# is the single source of truth: script/build.ts resolves the version itself and
# never reads NOCOWBOY_VERSION from the environment, so a stale value inherited
# from a running TUI can no longer leak into a freshly built binary.

# script/build.ts only stamps NOCOWBOY_BUILD_KIND='release', bundles the
# distribution archives and refreshes ~/.nocowboy/bin/nocowboy inside the
# `if (Script.release)` branch, which is gated on this variable. Without it
# `bun run release` silently produced a source build and the installed binary
# stayed on the previous version.
export NOCOWBOY_RELEASE=true

echo "=== NUTAUSIK typecheck + build ==="
bun run --cwd ../nutausik typecheck
bun run --cwd ../nutausik build
echo "NUTAUSIK OK"

echo "=== Typecheck ==="
bun run typecheck
echo "Typecheck OK"

echo "=== Audit release verification ==="
# Runs `audit verify` over the audit's confirmed findings *before* the report is
# generated, so the adversarial section is filled from real verdicts instead of
# silently saying "not run".
#
# The attestation file is version-keyed and discovered automatically:
#   docs/attestations/<version>/audit-confirmed.json
# The format is documented in docs/features/audit-release-verifier-wiring.md and
# scaffolded with `bun run audit:release-verify --print-template`.
#
# A missing file does not abort the release: the report marks every confirmed
# finding without a verdict explicitly (see the Adversarial verification
# section). Turn the gap into a hard stop with `--require-verdicts` on the
# verify command when a release line requires full coverage.
ROOT="$(cd ../.. && pwd)"
ATTESTATIONS="$ROOT/docs/attestations/${VERSION}/audit-confirmed.json"
if [[ -f "$ATTESTATIONS" ]]; then
  bun run --cwd ../.. audit:release-verify --version "$VERSION" --attestations "$ATTESTATIONS"
  REPORT_ATTESTATIONS=(--attestations "$ATTESTATIONS")
  echo "Audit verification OK"
else
  bun run --cwd ../.. audit:release-verify --version "$VERSION"
  REPORT_ATTESTATIONS=()
  echo "Audit verification: no attestation file; the report marks confirmed findings without a verdict"
fi

echo "=== Self-application audit report ==="
# Publishes docs/releases/<version>-audit.md: the audit run on NoCowboy itself.
# The enforced budget step above already aborted the release if the tracked
# baseline was over the target for this exact version, so a published report
# always reflects an accepted baseline. The report consumes the same attestation
# file the verification step just used; one release command fills the section.
bun run --cwd ../.. audit:release-report --version "$VERSION" "${REPORT_ATTESTATIONS[@]}"
echo "Audit report OK"

echo "=== Build ==="
bun run build
echo "Build OK"

echo ""
echo "Ready to publish ${NAME} v${VERSION}"
# A prerelease (1.0.0-alpha) must be published under its own dist-tag: npm
# refuses `publish` for a prerelease without --tag, and using the default
# `latest` would hand prerelease code to everyone running `npm i nocowboy-tui`.
if [[ "$VERSION" == *-* ]]; then
  NPM_TAG="${VERSION#*-}"
  NPM_TAG="${NPM_TAG%%.*}"
  echo "Run: cd $(pwd) && npm publish --access public --tag ${NPM_TAG}"
  echo "     (prerelease: install with \`npm i -g ${NAME}@${NPM_TAG}\`)"
else
  echo "Run: cd $(pwd) && npm publish --access public"
fi
echo ""
echo "Примечание: npm login должен быть выполнен заранее."
