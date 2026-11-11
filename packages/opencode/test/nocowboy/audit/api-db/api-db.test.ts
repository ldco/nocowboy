import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  API_RULES,
  API_STYLES,
  analyzeApiFiles,
  renderApiSection,
  runApiAudit,
} from "@/nocowboy/audit/contract/api"
import { DATABASE_RULES, renderDatabaseSection, runDatabaseAudit } from "@/nocowboy/audit/rules/database"
import { auditSql, finalSqlSchema, maskSql } from "@/nocowboy/audit/contract/db/sql"
import { breakingChanges, checkOpenApiSpec, parseOpenApi } from "@/nocowboy/audit/contract/api/openapi"
import { parseGraphql } from "@/nocowboy/audit/contract/api/graphql"
import { scanRealtime } from "@/nocowboy/audit/contract/api/realtime"
import { coreRegistry } from "@/nocowboy/audit/registry"
import { rawSqlFindings } from "@/nocowboy/audit/contract/db/common"

const repositoryRoot = resolve(import.meta.dir, "../../../../../..")
const fixtures = join(import.meta.dir, "fixtures")

/** API styles with the rules their bad fixture must trip. */
const API_CASES: Record<(typeof API_STYLES)[number], readonly string[]> = {
  rest: [
    "api/unversioned",
    "api/openapi-missing-schema",
    "api/content-type",
    "api/mass-assignment",
    "api/rest-missing-pagination",
    "api/rest-missing-idempotency",
    "api/rest-error-shape",
    "api/route-without-auth",
    "api/cors-wildcard-credentials",
  ],
  graphql: [
    "api/graphql-field-without-auth",
    "api/graphql-no-depth-limit",
    "api/graphql-introspection-enabled",
  ],
  grpc: ["api/grpc-missing-deadline", "api/grpc-missing-retry"],
  trpc: ["api/trpc-mutation-without-auth", "api/trpc-input-missing-schema"],
  websocket: ["api/websocket-unauthenticated", "api/websocket-no-backpressure"],
  webhooks: ["api/webhook-unverified", "api/webhook-replay"],
}

/** Supported database adapters with the rules their bad fixture must trip. */
const DB_CASES: Record<string, readonly string[]> = {
  sql: [
    "db/destructive-migration",
    "db/missing-index",
    "db/migration-without-transaction",
    "db/weak-isolation",
    "db/raw-sql",
  ],
  prisma: ["db/n-plus-one", "db/raw-sql", "db/missing-index", "db/migration-without-transaction"],
  drizzle: ["db/n-plus-one", "db/raw-sql", "db/missing-index", "db/migration-without-transaction"],
  sqlalchemy: [
    "db/n-plus-one",
    "db/raw-sql",
    "db/missing-transaction",
    "db/missing-index",
    "db/migration-without-rollback",
  ],
  gorm: ["db/n-plus-one", "db/raw-sql", "db/missing-transaction"],
  activerecord: ["db/n-plus-one", "db/raw-sql", "db/migration-without-rollback"],
  ef: [
    "db/n-plus-one",
    "db/raw-sql",
    "db/missing-transaction",
    "db/missing-index",
    "db/migration-without-rollback",
  ],
}

/**
 * Clean fixture per blocking-eligible rule. A rule may block only when it
 * produces nothing here; the test asserts every eligible rule has an entry and
 * every entry is clean.
 */
const CLEAN_PROOF: Readonly<Record<string, readonly string[]>> = {
  "api/openapi-missing-schema": ["api/rest/good"],
  "api/breaking-change": ["api/breaking/good"],
  "api/graphql-field-without-auth": ["api/graphql/good"],
  "api/route-without-auth": ["api/rest/good"],
  "api/webhook-unverified": ["api/webhooks/good"],
  "db/destructive-migration": ["db/sql/good"],
  "db/missing-index": ["db/sql/good", "db/prisma/good", "db/drizzle/good", "db/sqlalchemy/good", "db/ef/good"],
  "db/weak-isolation": ["db/sql/good"],
  "db/raw-sql": ["db/sql/good", "db/prisma/good", "db/drizzle/good", "db/sqlalchemy/good", "db/gorm/good", "db/activerecord/good", "db/ef/good"],
  "db/schema-drift": ["db/drift/good"],
  "db/missing-transaction": ["db/prisma/good", "db/drizzle/good", "db/sqlalchemy/good", "db/gorm/good", "db/ef/good"],
  "db/migration-without-rollback": ["db/sqlalchemy/good", "db/activerecord/good", "db/ef/good"],
  "db/unbounded-connection-pool": ["db/pool/good"],
}

function fixture(...parts: string[]): string {
  return join(fixtures, ...parts)
}

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nocowboy-api-db-"))
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, content)
  }
  return root
}

function analysisFor(relative: string) {
  return relative.startsWith("api/") ? runApiAudit(fixture(relative)) : runDatabaseAudit(fixture(relative))
}

describe("API styles: defect and clean cases", () => {
  for (const style of API_STYLES) {
    test(`${style}: the bad fixture trips every declared rule and the good fixture is clean`, () => {
      const bad = runApiAudit(fixture("api", style, "bad"))
      const seen = new Set(bad.findings.map((finding) => finding.ruleId))
      for (const ruleId of API_CASES[style]) expect({ style, ruleId, seen: seen.has(ruleId) }).toEqual({ style, ruleId, seen: true })
      expect(bad.styles.find((entry) => entry.id === style)?.status).toBe("checked")
      expect(bad.findings.every((finding) => finding.confidence === "hypothesis")).toBe(true)

      const good = runApiAudit(fixture("api", style, "good"))
      expect(good.findings).toEqual([])
      expect(good.styles.find((entry) => entry.id === style)?.status).toBe("checked")
    })
  }
})

describe("database adapters: defect and clean cases", () => {
  for (const [adapter, rules] of Object.entries(DB_CASES)) {
    test(`${adapter}: the bad fixture trips every declared rule and the good fixture is clean`, () => {
      const bad = runDatabaseAudit(fixture("db", adapter, "bad"))
      const seen = new Set(bad.findings.map((finding) => finding.ruleId))
      for (const ruleId of rules) expect({ adapter, ruleId, seen: seen.has(ruleId) }).toEqual({ adapter, ruleId, seen: true })
      expect(bad.engines.find((entry) => entry.id === adapter)?.status).toBe("checked")

      const good = runDatabaseAudit(fixture("db", adapter, "good"))
      expect(good.findings).toEqual([])
      expect(good.engines.find((entry) => entry.id === adapter)?.status).toBe("checked")
    })
  }
})

describe("required defect classes", () => {
  test("destructive migration is detected and a quoted DROP cannot produce it", () => {
    const bad = auditSql([
      { path: "migrations/001.sql", source: "DROP TABLE users;\n" },
    ])
    expect(bad.findings.map((finding) => finding.ruleId)).toContain("db/destructive-migration")

    const safe = auditSql([
      {
        path: "migrations/002.sql",
        source: "-- DROP TABLE users;\nINSERT INTO logs(message) VALUES ('DROP TABLE users');\n",
      },
    ])
    expect(safe.findings.map((finding) => finding.ruleId)).not.toContain("db/destructive-migration")
  })

  test("missing foreign-key index is detected only when no leading index exists", () => {
    const bad = auditSql([
      {
        path: "migrations/001.sql",
        source: "CREATE TABLE orgs (id INTEGER PRIMARY KEY);\nCREATE TABLE users (id INTEGER PRIMARY KEY, org_id INTEGER REFERENCES orgs(id));\n",
      },
    ])
    expect(bad.findings.map((finding) => finding.ruleId)).toContain("db/missing-index")

    const good = auditSql([
      {
        path: "migrations/001.sql",
        source:
          "BEGIN;\nCREATE TABLE orgs (id INTEGER PRIMARY KEY);\nCREATE TABLE users (id INTEGER PRIMARY KEY, org_id INTEGER REFERENCES orgs(id));\nCREATE INDEX idx_users_org ON users (org_id);\nCOMMIT;\n",
      },
    ])
    expect(good.findings).toEqual([])
  })

  test("N+1 is detected for every supported ORM", () => {
    for (const adapter of ["prisma", "drizzle", "sqlalchemy", "gorm", "activerecord", "ef"]) {
      const bad = runDatabaseAudit(fixture("db", adapter, "bad"))
      expect({ adapter, nPlusOne: bad.findings.some((finding) => finding.ruleId === "db/n-plus-one") }).toEqual({
        adapter,
        nPlusOne: true,
      })
    }
  })

  test("schema drift reports a missing table and column drift with model evidence", () => {
    const bad = runDatabaseAudit(fixture("db", "drift", "bad"))
    const drift = bad.findings.filter((finding) => finding.ruleId === "db/schema-drift")
    const schemaSource = readFileSync(fixture("db", "drift", "bad", "schema.prisma"), "utf-8")
    const auditLogLine = schemaSource.split("\n").indexOf("model AuditLog {") + 1

    const missingTable = drift.find((finding) => finding.message.includes("no matching database table"))
    expect(missingTable?.path).toBe("schema.prisma")
    expect(missingTable?.line).toBe(auditLogLine)

    const columnDrift = drift.find((finding) => finding.message.includes("email"))
    expect(columnDrift?.path).toBe("schema.prisma")
    expect(columnDrift?.line).toBe(schemaSource.split("\n").indexOf("model User {") + 1)

    const good = runDatabaseAudit(fixture("db", "drift", "good"))
    expect(good.findings).toEqual([])
  })

  test("inline DDL from a sibling store counts as the table's schema", () => {
    const root = project({
      "schema.ts":
        'import { sqliteTable, text } from "drizzle-orm/sqlite-core"\nexport const users = sqliteTable("users", { id: text("id").primaryKey() })\nexport const chunks = sqliteTable("chunk", { id: text("id").primaryKey() })\n',
      "storage.ts": 'const ddl = `CREATE TABLE IF NOT EXISTS chunk (id TEXT PRIMARY KEY);`\n',
      "migrations/001.sql": "CREATE TABLE users (id TEXT PRIMARY KEY);\n",
    })
    const result = runDatabaseAudit(root)
    expect(result.findings.filter((finding) => finding.ruleId === "db/schema-drift")).toEqual([])
  })

  test("a breaking OpenAPI change is detected; a compatible change is not", () => {
    const bad = runApiAudit(fixture("api", "breaking", "bad"))
    const messages = bad.findings.filter((finding) => finding.ruleId === "api/breaking-change").map((finding) => finding.message)
    expect(messages.some((message) => message.includes("was removed"))).toBe(true)
    expect(messages.some((message) => message.includes("changed type"))).toBe(true)
    expect(messages.some((message) => message.includes("endpoint"))).toBe(true)

    const good = runApiAudit(fixture("api", "breaking", "good"))
    expect(good.findings).toEqual([])
  })

  test("a GraphQL resolver loop is caught by the shared N+1 rule", () => {
    const root = project({
      "schema.graphql": "type Query { users: [User!]! }\ntype User { id: ID! }\n",
      "resolver.ts":
        'declare const prisma: { user: { findMany(args: unknown): Promise<unknown> } }\nexport function resolve(ids: string[]) {\n  for (const id of ids) {\n    const rows = prisma.user.findMany({ where: { id } })\n    console.log(rows)\n  }\n}\n',
    })
    const result = runDatabaseAudit(root)
    expect(result.findings.map((finding) => finding.ruleId)).toContain("db/n-plus-one")
  })

  test("hard delete of a soft-deleted table is detected", () => {
    const root = project({
      "migrations/001.sql": "BEGIN;\nCREATE TABLE users (id INTEGER PRIMARY KEY, deleted_at TEXT);\nCOMMIT;\n",
      "src/cleanup.sql": "DELETE FROM users;\n",
    })
    const result = runDatabaseAudit(root)
    expect(result.findings.map((finding) => finding.ruleId)).toContain("db/hard-delete-with-soft-delete")
  })

  test("Drizzle sql template parameter binding is not a raw-SQL finding", () => {
    const safe = rawSqlFindings(
      [{ path: "repo.ts", source: "const q = sql`SELECT * FROM users WHERE id = ${id}`" }],
      "drizzle",
      "typescript",
    )
    expect(safe).toEqual([])
    const unsafe = rawSqlFindings(
      [{ path: "repo.ts", source: "const q = sql.raw(`SELECT * FROM users WHERE id = ${id}`)" }],
      "drizzle",
      "typescript",
    )
    expect(unsafe.map((finding) => finding.ruleId)).toContain("db/raw-sql")
  })

  test("heuristic N+1 is reported but is not a blocking rule", () => {
    const bad = runDatabaseAudit(fixture("db", "prisma", "bad"))
    expect(bad.findings.some((finding) => finding.ruleId === "db/n-plus-one")).toBe(true)
    expect(bad.blocking ?? []).not.toContain("db/n-plus-one")
  })

  test("a rename rebuild migration leaves only the renamed table", () => {
    const schema = finalSqlSchema([
      {
        path: "migrations/001.sql",
        source:
          "CREATE TABLE `__new_users` (`id` TEXT PRIMARY KEY);\nDROP TABLE `users`;\nALTER TABLE `__new_users` RENAME TO `users`;\n",
      },
    ])
    expect([...schema.tables.keys()]).toEqual(["users"])
  })

  test("an unbounded connection pool is detected and a bounded one is clean", () => {
    const bad = runDatabaseAudit(fixture("db", "pool", "bad"))
    expect(bad.findings.map((finding) => finding.ruleId)).toContain("db/unbounded-connection-pool")
    const good = runDatabaseAudit(fixture("db", "pool", "good"))
    expect(good.findings).toEqual([])
  })

  test("missing auth is detected on a REST route and on a GraphQL field", () => {
    const rest = runApiAudit(fixture("api", "rest", "bad"))
    expect(rest.findings.some((finding) => finding.ruleId === "api/route-without-auth")).toBe(true)
    const graphql = runApiAudit(fixture("api", "graphql", "bad"))
    expect(graphql.findings.some((finding) => finding.ruleId === "api/graphql-field-without-auth")).toBe(true)
  })
})

describe("unsupported surfaces are unchecked, never silently passed", () => {
  test("a detected ORM with no adapter is reported unchecked", () => {
    const root = project({
      "src/data.ts": 'import { DataSource } from "typeorm"\nexport const ds = new DataSource({})\n',
    })
    const result = runDatabaseAudit(root)
    expect(result.unsupported.map((entry) => entry.id)).toContain("typeorm")
    expect(result.coverage.unsupported.map((entry) => entry.id)).toContain("typeorm")
    expect(result.coverage.entries.some((entry) => entry.id === "typeorm")).toBe(false)
  })

  test("a detected API style with no adapter is reported unchecked", () => {
    const root = project({
      "service.wsdl": '<!-- WSDL -->\n<definitions name="SoapService"></definitions>\n',
    })
    const result = runApiAudit(root)
    expect(result.unsupported.map((entry) => entry.id)).toContain("soap")
    expect(result.styles.some((entry) => entry.id === "soap")).toBe(false)
  })

  test("an unparseable OpenAPI spec marks the REST style unchecked with the reason", () => {
    const root = project({ "openapi.yaml": "openapi: 3.0.3\npaths: [unclosed\n" })
    const result = runApiAudit(root)
    const rest = result.styles.find((entry) => entry.id === "rest")
    expect(rest?.status).toBe("unchecked")
    expect(rest?.reason).toContain("unparseable spec")
    expect(result.specs.failed).toBe(1)
  })
})

describe("self-application and evidence anchoring", () => {
  test("the audit's own sources do not produce webhook findings", () => {
    const auditRoot = resolve(import.meta.dir, "../../../../src/nocowboy/audit")
    const result = runApiAudit(auditRoot)
    expect(result.findings.filter((finding) => finding.ruleId.startsWith("api/webhook"))).toEqual([])
  })

  test("rule-id strings and decoy files cannot create webhook or schema-drift findings", () => {
    const root = project({
      "config.ts": 'export const RULE = "api/webhook-unverified"\nexport const OTHER = "db/schema-drift"\n',
      ".vscode/launch.json": '{"configurations":[{"name":"User"}]}\n',
      "docs/spike.ts": 'export const model = "User"\n',
    })
    const api = runApiAudit(root)
    const db = runDatabaseAudit(root)
    expect(api.findings.filter((finding) => finding.ruleId.startsWith("api/webhook"))).toEqual([])
    expect(db.findings.filter((finding) => finding.ruleId === "db/schema-drift")).toEqual([])
  })

  test("a webhook route in the second file is found regardless of file order", () => {
    const header = Array.from({ length: 20 }, (_, index) => `const value${index} = ${index}`).join("\n")
    const first = {
      path: "a.ts",
      source: `declare const app: { post(path: string, handler: () => void): void }\n${header}\napp.post("/webhook/alpha", () => {})`,
    }
    const second = {
      path: "b.ts",
      source: 'declare const app: { post(path: string, handler: () => void): void }\napp.post("/webhook/beta", () => {})',
    }
    for (const files of [[first, second], [second, first]]) {
      const found = scanRealtime(files).findings.filter((finding) => finding.ruleId === "api/webhook-unverified")
      expect(found.map((finding) => finding.path).sort()).toEqual(["a.ts", "b.ts"])
    }
  })

  test("schema drift anchors evidence to the ORM model definition, not a decoy file", () => {
    const root = project({
      "schema.prisma": "model User {\n  id String @id\n  email String\n}\n",
      "migrations/001.sql": 'CREATE TABLE "User" ("id" TEXT PRIMARY KEY);\n',
      ".vscode/launch.json": '{"configurations":[{"name":"User"}]}\n',
      "docs/spike.ts": 'export const model = "User"\n',
    })
    const result = runDatabaseAudit(root)
    const drift = result.findings.filter((finding) => finding.ruleId === "db/schema-drift")
    expect(drift).toHaveLength(1)
    expect(drift[0]?.path).toBe("schema.prisma")
    expect(drift[0]?.line).toBe(1)
    expect(drift[0]?.evidence.join(" ")).toContain("email")
  })
})

describe("report sections carry coverage, evidence and attestation", () => {
  test("the api section names styles, evidence and the blocking proof", () => {
    const result = runApiAudit(fixture("api", "rest", "bad"))
    const text = renderApiSection(result).join("\n")
    expect(text).toContain("## API")
    expect(text).toContain("api:")
    expect(text).toContain("coverage:")
    expect(text).toContain("evidence:")
    expect(text).toContain("api/openapi-missing-schema")
    expect(text).toContain("blocking (clean-fixture FP=0")
  })

  test("the db section names manual controls as attestation, never as a pass", () => {
    const result = runDatabaseAudit(fixture("db", "sql", "bad"))
    const text = renderDatabaseSection(result).join("\n")
    expect(text).toContain("## Database")
    expect(text).toContain("db:")
    expect(text).toContain("attestation required")
    for (const control of ["retention", "backup-restore", "migration-plan"]) expect(text).toContain(control)
    expect(text).toContain("evidence:")
    expect(text).toContain("blocking (clean-fixture FP=0")
  })

  test("unsupported ORMs and styles appear in the rendered section", () => {
    const root = project({
      "src/data.ts": 'import { DataSource } from "typeorm"\nexport const ds = new DataSource({})\n',
      "service.wsdl": '<!-- WSDL -->\n<definitions name="SoapService"></definitions>\n',
    })
    const api = renderApiSection(runApiAudit(root)).join("\n")
    const db = renderDatabaseSection(runDatabaseAudit(root)).join("\n")
    expect(api).toContain("soap")
    expect(api).toContain("no adapter")
    expect(db).toContain("typeorm")
    expect(db).toContain("no adapter")
  })
})

describe("blocking is allowed only with zero false positives", () => {
  test("every eligible rule has a clean fixture that stays silent", () => {
    const apiBlocking = runApiAudit(fixture("api", "rest", "good")).blocking ?? []
    const dbBlocking = runDatabaseAudit(fixture("db", "sql", "good")).blocking ?? []
    const eligible = [...apiBlocking, ...dbBlocking]
    for (const ruleId of eligible) expect({ ruleId, proof: CLEAN_PROOF[ruleId] !== undefined }).toEqual({ ruleId, proof: true })
    for (const ruleId of Object.keys(CLEAN_PROOF)) {
      const proofs = CLEAN_PROOF[ruleId] ?? []
      expect({ ruleId, listed: eligible.includes(ruleId) }).toEqual({ ruleId, listed: true })
      for (const proof of proofs) {
        const result = analysisFor(proof)
        expect({ ruleId, proof, findings: result.findings.filter((finding) => finding.ruleId === ruleId).length }).toEqual({
          ruleId,
          proof,
          findings: 0,
        })
      }
    }
  })

  test("no domain rule is registered as a hard gate without the shared precision corpus", () => {
    const registry = coreRegistry()
    for (const rule of [...API_RULES, ...DATABASE_RULES]) {
      expect({ rule: rule.id, language: rule.language, registered: registry.get(rule.language, rule.id) !== undefined }).toEqual({
        rule: rule.id,
        language: rule.language,
        registered: true,
      })
      expect(registry.get(rule.language, rule.id)?.blocking).toBeUndefined()
    }
  })
})

describe("registry registration", () => {
  test("every API and database rule is in the append-only core catalog", () => {
    const registry = coreRegistry()
    for (const rule of API_RULES) expect(registry.get("any", rule.id)).toBeDefined()
    for (const rule of DATABASE_RULES) expect(registry.get(rule.language, rule.id)).toBeDefined()
  })
})

describe("SQL parser", () => {
  test("migrations are applied in order: create, alter, rename and drop", () => {
    const schema = finalSqlSchema([
      {
        path: "migrations/001.sql",
        source: "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);\n",
      },
      {
        path: "migrations/002.sql",
        source: "ALTER TABLE users ADD COLUMN org_id INTEGER;\nALTER TABLE users RENAME COLUMN email TO address;\n",
      },
      {
        path: "migrations/003.sql",
        source: "ALTER TABLE users DROP COLUMN org_id;\n",
      },
    ])
    const users = schema.tables.get("users")
    expect(users).toBeDefined()
    expect([...users!.columns.keys()].sort()).toEqual(["address", "id"])
  })

  test("maskSql keeps identifiers and blanks string bodies without moving offsets", () => {
    const source = "CREATE TABLE t (name TEXT);\nINSERT INTO t VALUES ('DROP TABLE t');\n"
    const masked = maskSql(source)
    expect(masked.length).toBe(source.length)
    expect(masked).toContain("CREATE TABLE t")
    expect(masked).not.toContain("DROP TABLE")
  })
})

describe("OpenAPI parser", () => {
  test("reads YAML and JSON specs and reports a parse failure instead of guessing", () => {
    const yaml = parseOpenApi({
      path: "openapi.yaml",
      source: 'openapi: 3.0.3\ninfo:\n  title: T\n  version: "1"\npaths: {}\n',
    })
    expect(yaml.spec?.version).toBe("3.0.3")
    const json = parseOpenApi({
      path: "openapi.json",
      source: JSON.stringify({ openapi: "3.0.3", info: { title: "T", version: "1" }, paths: {} }),
    })
    expect(json.spec?.version).toBe("3.0.3")
    expect(parseOpenApi({ path: "openapi.yaml", source: "openapi: [unclosed\n" }).failure?.reason).toBeTruthy()
  })

  test("breaking changes distinguish removal, type change and a compatible addition", () => {
    const baseline = parseOpenApi({
      path: "a/openapi.baseline.yaml",
      source: `openapi: 3.0.3
info:
  title: T
  version: "1"
paths:
  /users:
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
`,
    }).spec
    const current = parseOpenApi({
      path: "a/openapi.yaml",
      source: `openapi: 3.0.3
info:
  title: T
  version: "2"
paths:
  /users:
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: integer
`,
    }).spec
    expect(baseline && current).toBeTruthy()
    const findings = breakingChanges(current!, baseline!)
    expect(findings.map((finding) => finding.message)).toContain("response property `id` changed type")
  })

  test("two operations of the same method stay two findings", () => {
    const spec = parseOpenApi({
      path: "openapi.yaml",
      source: `openapi: 3.0.3
info:
  title: T
  version: "1"
paths:
  /a:
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
  /b:
    get:
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
`,
    }).spec!
    const findings = checkOpenApiSpec(spec).filter((finding) => finding.ruleId === "api/rest-error-shape")
    expect(findings).toHaveLength(2)
  })

  test("a same-spec comparison is clean", () => {
    const spec = parseOpenApi({
      path: "openapi.yaml",
      source: 'openapi: 3.0.3\ninfo:\n  title: T\n  version: "1"\npaths: {}\n',
    }).spec!
    expect(checkOpenApiSpec(spec, { baseline: spec })).toEqual([])
  })
})

describe("GraphQL parser", () => {
  test("reads fields, arguments and directives from SDL", () => {
    const schema = parseGraphql(
      "schema.graphql",
      `directive @auth on FIELD_DEFINITION
type Query {
  user(id: ID!): User @auth
  users(first: Int): [User!]!
}
type User { id: ID! }
`,
    )
    const query = schema.types.get("Query")
    expect(query?.fields.map((field) => field.name)).toEqual(["user", "users"])
    expect(query?.fields[0]?.directives).toContain("auth")
    expect(query?.fields[1]?.isList).toBe(true)
    expect(query?.fields[1]?.args).toEqual(["first"])
  })
})

describe("in-memory seam", () => {
  test("analyzeApiFiles and the SQL scanner work without a filesystem walk", () => {
    const api = analyzeApiFiles([
      { path: "openapi.yaml", source: 'openapi: 3.0.3\ninfo:\n  title: T\n  version: "1"\npaths: {}\n' },
    ])
    expect(api.specs.parsed).toBe(1)
    expect(api.coverage.files).toBe(1)
  })
})

describe("runtime", () => {
  test("a repository-wide domain scan stays inside the audit budget", () => {
    const started = performance.now()
    const api = runApiAudit(repositoryRoot)
    const db = runDatabaseAudit(repositoryRoot)
    const elapsed = performance.now() - started
    expect(api.coverage.files).toBeGreaterThan(0)
    expect(db.coverage.files).toBeGreaterThan(0)
    expect(elapsed).toBeLessThan(30_000)
  })
})
