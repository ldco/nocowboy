/**
 * GORM StackPack.
 *
 * The database domain already owns the ORM-level defects (N+1, raw SQL built
 * with `fmt.Sprintf`, missing transaction). This pack adds the three GORM
 * lifecycle defects: a discarded `gorm.Open` error, a hard delete that bypasses
 * soft deletion through `Unscoped`, and schema migration running at process
 * start. Session context propagation stays in the semantic recipe.
 */

import { matchRegex } from "../../languages/matcher"
import { whenPath } from "../match"
import type { StackPack, StackRule, StackRuleMatch } from "../types"
import { isGoSource } from "./shared"

const VERSION = "1.0.0"
const SOURCE = "GORM documentation: opening a connection, soft delete, migration"

const OPEN_IGNORED = /\b[A-Za-z_]\w*\s*,\s*_\s*:=\s*gorm\.Open\s*\(/g
const UNSCOPED_WRITE = /\.\s*Unscoped\s*\(\s*\)\s*\.\s*(?:Delete|Update(?:s|Column)?)\s*\(/g
const AUTO_MIGRATE = /\.\s*AutoMigrate\s*\(/g

function openErrorIgnored(source: string): StackRuleMatch[] {
  return matchRegex(source, OPEN_IGNORED)
}

function unscopedWrite(source: string): StackRuleMatch[] {
  return matchRegex(source, UNSCOPED_WRITE)
}

function autoMigrateAtStartup(source: string): StackRuleMatch[] {
  return matchRegex(source, AUTO_MIGRATE)
}

const RULES: StackRule[] = [
  {
    id: "open-error-ignored",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "gorm.Open results",
    message: "A `gorm.Open` error is discarded",
    match: whenPath(isGoSource, (file) => openErrorIgnored(file.source)),
    examples: {
      path: "internal/db/gorm.go",
      bad: ["package db", "", 'import ("gorm.io/driver/postgres"; "gorm.io/gorm")', "", "func open(dsn string) *gorm.DB {", "    db, _ := gorm.Open(postgres.Open(dsn), &gorm.Config{})", "    return db", "}", ""].join("\n"),
      good: ["package db", "", 'import ("gorm.io/driver/postgres"; "gorm.io/gorm")', "", "func open(dsn string) (*gorm.DB, error) {", "    db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{})", "    if err != nil {", '        return nil, fmt.Errorf("open database: %w", err)', "    }", "    return db, nil", "}", ""].join("\n"),
    },
    rationale:
      "Discarding the open error leaves a nil `*gorm.DB` in service; the first query panics instead of the process reporting a misconfigured database.",
    fix: "Return the error with context and refuse to start.",
    source: SOURCE,
  },
  {
    id: "unscoped-delete",
    version: VERSION,
    severity: "error",
    detector: "deterministic",
    scope: "gorm Unscoped delete and update",
    message: "`Unscoped` bypasses GORM's soft-delete protection",
    match: whenPath(isGoSource, (file) => unscopedWrite(file.source)),
    examples: {
      path: "internal/db/users.go",
      bad: ["package repository", "", 'import "gorm.io/gorm"', "", "func (r *Repository) Delete(id uint) error {", "    return r.db.Unscoped().Delete(&User{}, id).Error", "}", ""].join("\n"),
      good: ["package repository", "", 'import "gorm.io/gorm"', "", "func (r *Repository) Delete(id uint) error {", "    return r.db.Delete(&User{}, id).Error", "}", ""].join("\n"),
    },
    rationale:
      "`Unscoped` issues a physical delete or update even on a model that declares `DeletedAt`, so data that the schema promises to retain is destroyed.",
    fix: "Drop `Unscoped` for application deletes; keep the hard delete in an explicit admin-only migration or purge job.",
    source: SOURCE,
  },
  {
    id: "auto-migrate-at-startup",
    version: VERSION,
    severity: "warning",
    detector: "deterministic",
    scope: "gorm AutoMigrate outside a migration",
    message: "GORM `AutoMigrate` runs schema changes at process start",
    match: whenPath(
      (path) => isGoSource(path) && !/(?:^|\/)migrations?\//.test(path),
      (file) => autoMigrateAtStartup(file.source),
    ),
    examples: {
      path: "cmd/api/main.go",
      bad: ["package main", "", 'import "gorm.io/gorm"', "", "func migrate(db *gorm.DB) error {", "    return db.AutoMigrate(&User{}, &Order{})", "}", ""].join("\n"),
      good: ["package main", "", 'import "gorm.io/gorm"', "", "func migrate(db *gorm.DB) error {", '    return db.Exec("SELECT 1").Error', "}", ""].join("\n"),
    },
    rationale:
      "`AutoMigrate` at startup makes every replica race to alter the schema, has no rollback and cannot be reviewed like a migration.",
    fix: "Run migrations as a separate deploy step with versioned files; keep startup to connection health.",
    source: SOURCE,
  },
]

export const GORM_PACK: StackPack = {
  id: "gorm",
  title: "GORM",
  language: "go",
  frameworks: ["gorm.io/gorm"],
  priority: "P1",
  kind: "library",
  detection: { dependencies: ["gorm.io/gorm"], configFiles: [], conventions: [] },
  rules: RULES,
  semantic: {
    focus: [
      "context propagation: every query built from the request context",
      "transaction boundaries: a write path whose error leaves no rollback",
      "N+1 access: a relation loaded per row instead of preloaded once",
      "raw SQL and `Unscoped` writes that bypass the model contract",
    ],
    idioms: [
      "`db.WithContext(ctx)` carries cancellation into the query",
      "`Preload` is the batched relation load; a loop of queries is N+1",
      "`Unscoped` is a deliberate hard delete, not a default",
    ],
    contextRecipe: [
      "the repository functions that build queries",
      "the handler that supplies the context",
      "the migration or startup path that changes schema",
    ],
  },
  corpus: {
    clean: [
      {
        id: "gorm-clean",
        files: [
          {
            path: "internal/db/users.go",
            source: [
              "package repository",
              "",
              'import ("context"; "gorm.io/gorm")',
              "",
              "func Open(dsn string) (*gorm.DB, error) {",
              "    return gorm.Open(postgres.Open(dsn), &gorm.Config{})",
              "}",
              "",
              "func (r *Repository) Delete(ctx context.Context, id uint) error {",
              "    return r.db.WithContext(ctx).Delete(&User{}, id).Error",
              "}",
              "",
            ].join("\n"),
          },
        ],
      },
    ],
    defect: [
      {
        id: "open-error-ignored",
        files: [
          {
            path: "internal/db/gorm.go",
            source: ["package db", "", 'import ("gorm.io/driver/postgres"; "gorm.io/gorm")', "", "func open(dsn string) *gorm.DB {", "    db, _ := gorm.Open(postgres.Open(dsn), &gorm.Config{})", "    return db", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "open-error-ignored", path: "internal/db/gorm.go" }],
      },
      {
        id: "unscoped-delete",
        files: [
          {
            path: "internal/db/users.go",
            source: ["package repository", "", 'import "gorm.io/gorm"', "", "func (r *Repository) Delete(id uint) error {", "    return r.db.Unscoped().Delete(&User{}, id).Error", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "unscoped-delete", path: "internal/db/users.go" }],
      },
      {
        id: "auto-migrate-at-startup",
        files: [
          {
            path: "cmd/api/main.go",
            source: ["package main", "", 'import "gorm.io/gorm"', "", "func migrate(db *gorm.DB) error {", "    return db.AutoMigrate(&User{}, &Order{})", "}", ""].join("\n"),
          },
        ],
        expected: [{ ruleId: "auto-migrate-at-startup", path: "cmd/api/main.go" }],
      },
    ],
  },
  source: SOURCE,
  version: VERSION,
}
