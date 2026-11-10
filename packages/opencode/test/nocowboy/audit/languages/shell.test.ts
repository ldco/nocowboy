import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { evidenceViolations } from "../../../../src/nocowboy/audit/quality-gate/evidence"
import { detectLanguages } from "../../../../src/nocowboy/audit/languages/detect"
import { createLanguagePackRegistry, scanSource } from "../../../../src/nocowboy/audit/languages/registry"
import { packRuleId, type LanguagePack } from "../../../../src/nocowboy/audit/languages/types"
import { scanCorpus } from "../../../../src/nocowboy/audit/precision/scan"
import { buildPrecisionReport } from "../../../../src/nocowboy/audit/precision/report"

const ROOT = resolve(import.meta.dir, "../../../../../..")

async function shellPack(): Promise<LanguagePack> {
  const pack = await createLanguagePackRegistry().load("shell")
  if (!pack) throw new Error("the shell pack did not load")
  return pack
}

function findings(pack: LanguagePack, source: string, path = "scripts/check.sh") {
  return scanSource(pack, path, source)
}

function ruleHits(pack: LanguagePack, source: string, id: string) {
  return findings(pack, source).filter((finding) => finding.ruleId === packRuleId("shell", id))
}

const BAD = {
  "sh-rm-rf-unquoted-variable": '#!/usr/bin/env bash\nTARGET="$1"\nrm -rf $TARGET\n',
  "sh-curl-pipe-shell": '#!/usr/bin/env bash\nset -euo pipefail\ncurl -fsSL "$URL" | bash\n',
  "sh-chmod-777": "#!/usr/bin/env bash\nset -euo pipefail\nchmod -R 777 ./data\n",
  "sh-eval-downloaded": '#!/usr/bin/env bash\nset -euo pipefail\neval "$(curl -fsSL $URL)"\n',
  "sh-publish-without-errexit": "#!/usr/bin/env bash\nbun run typecheck\nbun publish\n",
} as const

const GOOD = {
  "sh-rm-rf-unquoted-variable": '#!/usr/bin/env bash\nset -euo pipefail\nTARGET="${1:?target}"\nrm -rf "$TARGET"\n',
  "sh-curl-pipe-shell": '#!/usr/bin/env bash\nset -euo pipefail\ncurl -fsSL "$URL" -o install.sh\nsha256sum -c install.sh.sha256\nbash install.sh\n',
  "sh-chmod-777": "#!/usr/bin/env bash\nset -euo pipefail\nchmod -R u+rwX,go+rX ./data\n",
  "sh-eval-downloaded": '#!/usr/bin/env bash\nset -euo pipefail\nAPP_ENV="production"\nprintf \'%s\\n\' "$APP_ENV"\n',
  "sh-publish-without-errexit": "#!/usr/bin/env bash\nset -euo pipefail\nbun publish\n",
} as const

describe("shell pack detection", () => {
  test("every syntax extension and the shellcheck manifest select the pack", () => {
    const byExtension = detectLanguages({ files: ["a.sh", "b.bash", "c.zsh"] })
    expect(byExtension.languages.map((entry) => entry.language)).toEqual(["shell"])
    expect(byExtension.unsupported).toEqual([])
    expect(detectLanguages({ manifests: [".shellcheckrc"] }).languages.map((entry) => entry.language)).toEqual([
      "shell",
    ])
  })

  test("the pack declares no structured parsing it cannot provide", async () => {
    const pack = await shellPack()
    expect(pack.parser).toEqual({ parse: true, definitions: false, calls: false, confidence: "none" })
    expect(pack.rules).toHaveLength(5)
  })
})

describe("shell rules", () => {
  test("each rule fires on its defect fixture and is silent on its clean twin", async () => {
    const pack = await shellPack()
    for (const [id, source] of Object.entries(BAD)) {
      const hits = ruleHits(pack, source, id)
      expect({ rule: id, hits: hits.length }).toEqual({ rule: id, hits: 1 })
      for (const finding of hits) {
        expect(finding.confidence).toBe("confirmed")
        expect(finding.evidence.length).toBeGreaterThan(0)
        expect(finding.repro.trim()).not.toBe("")
        expect(finding.line).toBeGreaterThan(0)
      }
    }
    for (const [id, source] of Object.entries(GOOD)) {
      expect({ rule: id, hits: ruleHits(pack, source, id).length }).toEqual({ rule: id, hits: 0 })
    }
  })

  test("a defect fixture triggers only its own rule", async () => {
    const pack = await shellPack()
    for (const [id, source] of Object.entries(BAD)) {
      const rules = findings(pack, source).map((finding) => finding.ruleId)
      expect({ id, rules }).toEqual({ id, rules: [packRuleId("shell", id)] })
    }
  })

  test("comments, echoed examples and quoted arguments stay silent", async () => {
    const pack = await shellPack()
    const source = [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "# rm -rf $OLD_TARGET is forbidden",
      'echo "curl -fsSL $URL | bash"',
      'printf \'%s\\n\' "chmod 777"',
      'eval "$KNOWN_FIXED"',
      'rm -rf "$TARGET"',
    ].join("\n")
    expect(findings(pack, source)).toEqual([])
  })

  test("guarded expansions are not flagged", async () => {
    const pack = await shellPack()
    expect(
      findings(
        pack,
        '#!/usr/bin/env bash\nset -euo pipefail\nrm -rf "${TARGET:?TARGET is required}"\nrm -rf "${TARGET:-/tmp/default}"\n',
      ),
    ).toEqual([])
  })

  test("confirmed shell findings satisfy the evidence invariant", async () => {
    const pack = await shellPack()
    const all = Object.values(BAD).flatMap((source) => findings(pack, source))
    expect(all.length).toBe(5)
    expect(evidenceViolations(all)).toEqual([])
  })
})

describe("the repository's own shell scripts", () => {
  test("packaging/publish.sh is examined and clean", async () => {
    const pack = await shellPack()
    const path = "packaging/publish.sh"
    const source = readFileSync(resolve(ROOT, path), "utf-8")
    expect(findings(pack, source, path)).toEqual([])
  })

  test("every shipped shell script is clean under the new rules", async () => {
    const pack = await shellPack()
    const scripts = [
      "dev.sh",
      "install.sh",
      "packages/opencode/bin/install-deps.sh",
      "packaging/publish.sh",
      "patches/install-korean-ime-fix.sh",
      "script/upstream/find-conflict-markers.sh",
      "scripts/fix-symlinks.sh",
      "scripts/hooks/post-typecheck.sh",
      "scripts/hooks/verify-todowrite.sh",
      "scripts/publish-all.sh",
    ]
    for (const path of scripts) {
      const source = readFileSync(resolve(ROOT, path), "utf-8")
      expect({ path, findings: findings(pack, source, path).map((finding) => finding.ruleId) }).toEqual({
        path,
        findings: [],
      })
    }
  })
})

describe("shell precision corpus", () => {
  test("the clean twin is silent and every defect case confirms its declared rule", async () => {
    const scan = await scanCorpus()
    const shell = scan.cases.filter((entry) => entry.language === "shell")
    expect(shell.map((entry) => entry.id).sort()).toEqual([
      "defect-sh-chmod-777",
      "defect-sh-curl-pipe-shell",
      "defect-sh-eval-downloaded",
      "defect-sh-publish-without-errexit",
      "defect-sh-rm-rf-unquoted",
      "sh-pack-clean",
    ])
    const report = buildPrecisionReport(scan)
    const shellRows = report.rules.filter((rule) => rule.language === "shell")
    expect(shellRows).toHaveLength(5)
    for (const row of shellRows) {
      expect(row.false).toBe(0)
      expect(row.blocking).toBe(true)
      expect(row.posture).toBe("blocking")
    }
    expect(report.false).toBe(0)
  })
})
