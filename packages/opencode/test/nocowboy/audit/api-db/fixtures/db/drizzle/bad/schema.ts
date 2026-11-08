import { sqliteTable, text } from "drizzle-orm/sqlite-core"

export const orgs = sqliteTable("orgs", {
  id: text("id").primaryKey(),
})

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  orgId: text("org_id").references(() => orgs.id),
})
