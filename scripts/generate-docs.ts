#!/usr/bin/env bun
/**
 * generate-docs.ts — Генерирует ROADMAP.md и CHANGELOG.md из roadmap.json.
 *
 * Бэклог — это папка `docs/backlog/`, человеческий вход; roadmap.json — план,
 * который из него вырастает. Генерация бэклога из плана переворачивала
 * направление и затирала идеи, написанные человеком.
 *
 * Запуск: bun run scripts/generate-docs.ts
 * Проверка (не пишет): bun run scripts/generate-docs.ts --check
 *
 * `--check` сравнивает файлы на диске с тем, что сгенерировал бы генератор, и
 * возвращает 1 при рассинхроне — для pre-push/CI и любых гейтов. Обычный запуск
 * пишет файлы; pre-commit вызывает его и затем `git add`, чтобы свежие доки
 * попадали в коммит, а не оставались в рабочем дереве.
 *
 * ROADMAP.md и CHANGELOG.md вручную не редактируют: их источник — docs/roadmap.json.
 * `docs/backlog/**` — исключение: это вход, генератор его не трогает.
 */

import { readFileSync, writeFileSync, existsSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { checkKnownIssuesVersion } from "./lib/version-sync";
import { writeFeatureReports } from "../packages/opencode/src/nocowboy/roadmap/evidence-report";
import {
  type VerifyDef,
  type Feature,
  type Version,
  type RoadmapData,
  type FeatureStatus,
  loadRoadmapPair,
  sortVersions,
  validateRoadmap,
} from "./lib/roadmap-types";

const ROOT = join(import.meta.dir, "..");
const OUTPUT_DIR = join(ROOT, "docs");

/** Present in every generated file; its absence means the file was edited by hand. */
const GENERATED_MARKER = "AUTO-GENERATED from docs/roadmap.json";

/** Non-terminal states ROADMAP.md renders — every one is "planned" in the summary. */
const ACTIVE_STATUSES: FeatureStatus[] = ["planned", "in_progress", "in_review", "merged", "blocked"];

/**
 * Write a generated file, backing up a hand-edited one first.
 * The pre-commit hook runs this on every commit, so a manual edit must never be
 * silently destroyed.
 */
/**
 * `## v1.21.0 — prose`. A release imported by tag only has no prose yet: print
 * the bare tag instead of an em dash followed by nothing (or a tool-written
 * placeholder such as "Imported from the backlog").
 */
function versionHeading(ver: { tag: string; description?: string; date?: string }, withDate = false): string {
  const prose = typeof ver.description === "string" && ver.description.trim().length > 0 ? ` — ${ver.description}` : "";
  return `## ${ver.tag}${prose}${withDate && ver.date ? ` (${ver.date})` : ""}`;
}

function writeGenerated(name: string, content: string): void {
  const path = join(OUTPUT_DIR, name);
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf-8");
    if (!existing.includes(GENERATED_MARKER)) {
      const backupName = name.replace(/\.md$/, ".backup.md");
      copyFileSync(path, join(OUTPUT_DIR, backupName));
      console.log(`⚠️  ${name} had manual edits — backed up to ${backupName}`);
    }
  }
  writeFileSync(path, content, "utf-8");
}

/**
 * Quote a multi-line notes block for the generated roadmap.
 *
 * Imported backlog ideas are ordinary markdown: they contain `## AC`,
 * `## Точки кода`, tables. Emitting them after a single `> ` prefix leaked
 * those headings into the document outline — one import turned a 5-section
 * roadmap into a 51-section one and buried every version heading. Prefixing
 * every line keeps the text inside the feature's blockquote.
 */
function quoteBlock(text: string): string[] {
  return text.split("\n").map(line => (line.trim() === "" ? "  >" : `  > ${line}`));
}

function formatVerify(d: VerifyDef): string {
  switch (d.type) {
    case "file": return `\`verify:file ${d.path}\``;
    case "grep": return `\`verify:grep ${d.path ?? ""} ${d.pattern ?? ""}\``;
    case "test": return `\`verify:test ${d.path}\``;
    case "typecheck": return "`verify:typecheck`";
    case "cmd": return `\`verify:cmd ${d.command ?? d.path ?? ""}\``;
    case "agent": return "`verify:agent`";
    default: return "";
  }
}

function loadData(): { active: RoadmapData; merged: RoadmapData } {
  let pair;
  try {
    pair = loadRoadmapPair(ROOT);
  } catch (error: any) {
    console.error(`roadmap.json not found or unreadable: ${error?.message ?? error}`);
    process.exit(1);
  }

  // Validate the merged view: a finished feature must still reference a real
  // version and its verify directives must still be runnable.
  const errors = validateRoadmap(pair.merged);
  if (errors.length > 0) {
    console.error("❌ Roadmap validation errors:");
    for (const err of errors) {
      console.error(`   ${err}`);
    }
    process.exit(1);
  }

  // Sort versions by tag order (v0.6.1, v0.7.0, ..., v0.10.0, v1.0.0)
  const active = { ...pair.active, versions: sortVersions(pair.active.versions) };
  const merged = { ...pair.merged, versions: sortVersions(pair.merged.versions) };
  return { active, merged };
}

export function generateRoadmap(data: RoadmapData): string {
  const lines: string[] = [];
  lines.push("# NoCowboy — Roadmap\n");
  lines.push("> **Только планируемое.** Что уже сделано → [CHANGELOG.md](CHANGELOG.md). Идеи на будущее → [backlog/](backlog/) (папка человека, не генератор).");
  lines.push("> **Версионирование:** x.y.z — z только для багфиксов. Роадмап планирует x.y.0.");
  lines.push("> **Единственный источник:** `docs/roadmap.json`. `.md` файлы генерируются автоматически.");
  lines.push("> **Правило:** DONE-пункт обязан иметь verify-директивы. Если регрессия ломает verify — DONE недействителен.");
  lines.push("");
  lines.push("<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->");
  lines.push("");

  const renderFeature = (feat: Feature): string[] => {
    const out: string[] = [];
    const prefix =
      feat.status === "blocked" ? "🚫" : feat.status === "in_review" || feat.status === "merged" ? "🔵" : "⬜";
    out.push(`- ${prefix} ${feat.title}`);
    if (feat.notes) {
      out.push(...quoteBlock(feat.notes));
    }
    if (feat.blocker) {
      out.push(...quoteBlock(`**Блокер:** ${feat.blocker}`));
    }
    if (feat.subfeatures) {
      for (const sub of feat.subfeatures) {
        out.push(`  - ${sub}`);
      }
    }
    if (feat.verify && feat.verify.length > 0) {
      for (const d of feat.verify) {
        out.push(`  ${formatVerify(d)}`);
      }
    }
    return out;
  };
  const activeVersions = data.versions.filter(v => {
    const features = data.features.filter(f => f.version === v.tag && ACTIVE_STATUSES.includes(f.status as FeatureStatus));
    return features.length > 0;
  });

  for (const ver of activeVersions) {
    const features = data.features.filter(f => f.version === ver.tag && ACTIVE_STATUSES.includes(f.status as FeatureStatus));
    if (features.length === 0) continue;

    lines.push(versionHeading(ver));
    lines.push("");

    for (const feat of features) {
      lines.push(...renderFeature(feat));
    }
    lines.push("");
    lines.push("---");
    lines.push("");
  }

  // Imported backlog items carry no version: attributing them to a release
  // would be an invention. They stay visible here until a human schedules them.
  const unscheduled = data.features.filter(f => !f.version && ACTIVE_STATUSES.includes(f.status as FeatureStatus));
  if (unscheduled.length > 0) {
    lines.push("## Unscheduled — imported from the backlog");
    lines.push("");
    for (const feat of unscheduled) {
      lines.push(...renderFeature(feat));
    }
    lines.push("");
  }

  return lines.join("\n");
}

function generateChangelog(data: RoadmapData): string {
  const lines: string[] = [];
  lines.push("# NoCowboy — Changelog\n");
  lines.push("<!-- AUTO-GENERATED from docs/roadmap.json. Do not edit manually. -->");
  lines.push("");

  const doneFeatures = data.features.filter(f => f.status === "done");

  for (const ver of data.versions) {
    const features = doneFeatures.filter(f => f.version === ver.tag);
    if (features.length === 0) {
      // A release with a description is a real release even when it carries no
      // roadmap items (hotfix / infrastructure). Without a section here the
      // version gate cannot see the release and fails every such build.
      const described = typeof ver.description === "string" && ver.description.trim().length > 0;
      if (described) {
        lines.push(versionHeading(ver, true));
        lines.push("");
        lines.push("_No roadmap items in this release._");
        lines.push("");
        lines.push("---");
        lines.push("");
      }
      continue;
    }

    lines.push(versionHeading(ver, true));
    lines.push("");

    // Group by changelog section
    const sections = new Map<string, Feature[]>();
    for (const feat of features) {
      const section = feat.changelog ?? "General";
      if (!sections.has(section)) sections.set(section, []);
      sections.get(section)!.push(feat);
    }

    for (const [section, sectionFeats] of sections) {
      if (section !== "General") {
        lines.push(`### ${section}`);
        lines.push("");
      }
      for (const feat of sectionFeats) {
        lines.push(`- **DONE** ${feat.title}`);
        if (feat.verify && feat.verify.length > 0) {
          for (const d of feat.verify) {
            lines.push(`  ${formatVerify(d)}`);
          }
        }
      }
      lines.push("");
    }
  }

  return lines.join("\n");
}

function main(): number {
  const { active, merged } = loadData();
  console.log(`Loaded ${merged.features.length} features across ${merged.versions.length} versions (${active.features.length} active)`);

  // ROADMAP shows the active plan; CHANGELOG is the merged history.
  const roadmap = generateRoadmap(active);
  const changelog = generateChangelog(merged);

  // The version claimed by a current-state doc must equal the package version.
  // Source of truth is the code; a docs-only edit can never move the release.
  // Checked in BOTH modes on purpose: pre-commit runs this script WITHOUT
  // --check, so a release bump that forgets known-issues.md used to land and
  // only fail at `git push` (version-sync sees package 1.20.0, doc 1.19.1).
  const version = checkKnownIssuesVersion(ROOT);
  if (version.error) {
    console.error(`❌ ${version.error}`);
    console.error(`   Update the "Текущая версия" line in docs/known-issues.md.`);
    return 1;
  }

  // ── --check: verify the committed docs match roadmap.json, do not write ──
  if (process.argv.includes("--check")) {
    const generated: [string, string][] = [
      ["ROADMAP.md", roadmap],
      ["CHANGELOG.md", changelog],
    ];
    const stale = generated
      .filter(([name, content]) => {
        const path = join(OUTPUT_DIR, name);
        return !existsSync(path) || readFileSync(path, "utf-8") !== content;
      })
      .map(([name]) => name);
    if (stale.length > 0) {
      console.error(`❌ Generated docs are out of sync with docs/roadmap.json: ${stale.join(", ")}`);
      console.error(`   Regenerate and stage them:  bun run scripts/generate-docs.ts`);
      return 1;
    }
    console.log(`✅ Generated docs are in sync with docs/roadmap.json`);
    console.log(`✅ known-issues.md version matches packages/opencode/package.json (${version.actual})`);
    return 0;
  }

  writeGenerated("ROADMAP.md", roadmap);
  writeGenerated("CHANGELOG.md", changelog);

  // Feature pages with a complete merge proof are derived artifacts too: rebuild
  // them from the proof, so a reader gets the evidence instead of a stale page.
  // Items without a usable proof (including version-1 history) are left as-is.
  // Only complete proofs are rebuilt here: the automatic commit hook must not
  // rewrite the whole feature archive from version-1 history. An explicit
  // `generate-feature-docs` run writes the marked INCOMPLETE pages for those.
  const featureReports = writeFeatureReports(
    ROOT,
    merged.features.filter(f => f.status === "done"),
  );
  if (featureReports.written.length > 0) {
    console.log(`  docs/features — ${featureReports.written.length} report(s) rebuilt from complete merge proofs`);
  }
  if (featureReports.incomplete.length > 0) {
    console.log(`  docs/features — ${featureReports.incomplete.length} item(s) with an incomplete proof kept their current page`);
  }

  const stats = {
    roadmap: roadmap.split("\n").length,
    changelog: changelog.split("\n").length,
    done: merged.features.filter(f => f.status === "done").length,
    // Every non-terminal state ROADMAP.md renders must be in this number.
    // Leaving `blocked` out made the console report 0 planned while the file
    // listed blocked items — the same silent undercount as the sidebar ghost.
    planned: active.features.filter(f => ACTIVE_STATUSES.includes(f.status as FeatureStatus)).length,
  };

  console.log(`\nGenerated:`);
  console.log(`  ROADMAP.md   — ${stats.roadmap} lines (${stats.planned} planned)`);
  console.log(`  CHANGELOG.md — ${stats.changelog} lines (${stats.done} done)`);

  return 0;
}

if (import.meta.main) process.exit(main());
