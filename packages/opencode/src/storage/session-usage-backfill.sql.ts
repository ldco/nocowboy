import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

export const SessionUsageBackfillTable = sqliteTable("data_migration", {
  name: text().primaryKey(),
  time_completed: integer().notNull(),
})
